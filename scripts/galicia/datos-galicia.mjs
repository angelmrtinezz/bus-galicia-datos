// INTERURBANOS DE TODA GALICIA (Xunta), POR ZONAS. Va APARTE de scripts/interurbanos/ (área de Vigo, lo
// que usa la app publicada), que no se toca. Vigo, Coruña e interurbanos actuales no usan nada de aquí.
//
// Uso:
//   node scripts/galicia/datos-galicia.mjs <carpeta GTFS Xunta descomprimida> <carpeta salida> [zona ...]
//   (sin zonas: todas las de zonas.json)
//
// Escribe en <carpeta salida>/<zona>/:
//   horarios.json, formas.json → MISMO formato que Vigo (los hace el mismo compilador, sin tocarlo)
//   lineas.json                → nombre legible de cada línea (los códigos XG… no dicen nada)
//
// Zonas (zonas.json): cada concello (código INE al principio de zone_id) va a UNA zona.
// Un viaje entra en una zona si para en alguna parada de la zona, y entra ENTERO (con las paradas de
// fuera): así un Vigo – Santiago sale en las dos zonas con su hora de llegada a la otra ciudad.
// Además de lo de Vigo, horarios.json lleva por parada:
//   concellos[i] (nombre), enZona[i] (1 = parada de la zona, 0 = de otra zona por la que pasa un viaje)
//   idsXunta[i] (stop_id de la Xunta, para el tiempo real SIRI)
//
// Pasos (por zona):
//  1. Recorta el GTFS de la Xunta (toda Galicia, ~600 MB descomprimido) leyendo línea a línea.
//  2. Lo compila con el compilador de Vigo en una carpeta temporal.
//  3. Lo arregla: fechas desde ayer, servicios agrupados (la Xunta pone uno por día) y nombres.
//
// Compilador: el de bus-galicia-datos (variable COMPILADOR para usar otro).
// Fuente: Xunta de Galicia, «Autobuses Xunta de Galicia» en el Punto de Acceso Nacional (NAP).

import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [gtfs, salidaBase, ...zonasPedidas] = process.argv.slice(2);
if (!gtfs || !salidaBase) {
  console.error('Uso: node scripts/galicia/datos-galicia.mjs <carpeta GTFS> <carpeta salida> [zona ...]');
  process.exit(1);
}
const aqui = dirname(fileURLToPath(import.meta.url));
const compilador = process.env.COMPILADOR ?? resolve(aqui, '../../../bus-galicia-datos/scripts/compilar-gtfs.mjs');

const ZONAS = JSON.parse(readFileSync(join(aqui, 'zonas.json'), 'utf8'));
/** Nombre de cada concello (código INE). */
const CONCELLOS = new Map(Object.entries(ZONAS.concellos).map(([ine, [nombre]]) => [ine, nombre]));
/** Zona de un concello; si es nuevo (no está en zonas.json), la de centro más cercano a la parada. */
function zonaDe(ine, lat, lon) {
  const z = ZONAS.concellos[ine]?.[1];
  if (z) return z;
  let mejor = ZONAS.zonas[0].id, d = Infinity;
  for (const zz of ZONAS.zonas) {
    const dd = Math.hypot(lat - zz.centro[0], (lon - zz.centro[1]) * 0.74);
    if (dd < d) [d, mejor] = [dd, zz.id];
  }
  return mejor;
}
const todas = ZONAS.zonas.map((z) => z.id);
for (const z of zonasPedidas) if (!todas.includes(z)) { console.error('Zona desconocida: ' + z); process.exit(1); }
// Las líneas «E36…» son transporte escolar (a colegios e institutos, solo días lectivos): fuera por ahora.
const ES_ESCOLAR = (codigo) => /^E\d/.test(codigo);

// ---------- CSV línea a línea (los campos no llevan saltos de línea) ----------
function partir(linea) {
  const campos = [];
  let campo = '';
  let comillas = false;
  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (comillas) {
      if (c === '"') {
        if (linea[i + 1] === '"') { campo += '"'; i++; } else comillas = false;
      } else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === ',') { campos.push(campo); campo = ''; }
    else campo += c;
  }
  campos.push(campo);
  return campos;
}
/** Recorre un CSV llamando a fila(objeto, líneaOriginal). Devuelve la cabecera (línea original). */
async function recorrer(nombre, fila) {
  const rl = createInterface({ input: createReadStream(join(gtfs, nombre), 'utf8'), crlfDelay: Infinity });
  let cab = null;
  let cabTexto = '';
  for await (let l of rl) {
    if (cab === null) {
      cabTexto = l.replace(/^﻿/, '');
      cab = partir(cabTexto).map((x) => x.trim());
      continue;
    }
    if (!l.trim()) continue;
    const f = partir(l);
    const o = {};
    for (let i = 0; i < cab.length; i++) o[cab[i]] = (f[i] ?? '').trim();
    fila(o, l);
  }
  return cabTexto;
}
/** Escribe un CSV filtrado (copia literal de las líneas que pasan). */
function escritor(nombre, cabecera) {
  const w = createWriteStream(join(tmpActual, nombre), 'utf8');
  w.write(cabecera + '\n');
  return w;
}
const cerrar = (w) => new Promise((r) => w.end(r));
const limpiar = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

let tmpActual = '';

for (const zona of zonasPedidas.length ? zonasPedidas : todas) {
  const salida = join(salidaBase, zona);
  mkdirSync(salida, { recursive: true });
  console.log(`\n===== Zona ${zona} =====`);
  await hacerZona(zona, salida);
}

async function hacerZona(ZONA, salida) {
const tmp = mkdtempSync(join(tmpdir(), 'galicia-'));
tmpActual = tmp;
const gtfsRecortado = join(tmp, 'gtfs');
mkdirSync(gtfsRecortado);

try {
  // ---------- 1) Recortar ----------
  // Concello (código INE) de TODAS las paradas y cuáles son de esta zona.
  const concelloDe = new Map(); // stop_id → código INE
  const deLaZona = new Set(); // stop_id de las paradas de esta zona
  const cabStops = await recorrer('stops.txt', (s) => {
    const ine = (s.zone_id || '').split('-')[0];
    concelloDe.set(s.stop_id, ine);
    if (zonaDe(ine, Number(s.stop_lat), Number(s.stop_lon)) === ZONA) deLaZona.add(s.stop_id);
  });

  // Primera pasada: qué viajes paran en la zona (sin guardar nada más, para no llenar la memoria).
  const tocaZona = new Set();
  await recorrer('stop_times.txt', (st) => { if (deLaZona.has(st.stop_id)) tocaZona.add(st.trip_id); });
  // Segunda pasada: TODAS las paradas de esos viajes (entran enteros, ver arriba).
  const enArea = new Map(); // trip_id → [[seq, línea original, stop_id], ...]
  const cabST = await recorrer('stop_times.txt', (st, linea) => {
    if (!tocaZona.has(st.trip_id)) return;
    let l = enArea.get(st.trip_id);
    if (!l) enArea.set(st.trip_id, (l = []));
    l.push([Number(st.stop_sequence), linea, st.stop_id]);
  });
  const viajes = new Set();
  for (const [trip, l] of enArea) if (l.length >= 2) viajes.add(trip);

  // Líneas escolares: fuera (ver ES_ESCOLAR).
  const codigoDeRuta = new Map();
  await recorrer('routes.txt', (r) => codigoDeRuta.set(r.route_id, limpiar(r.route_short_name)));
  // Los viajes van enteros: nunca se recortan (se deja la estructura para nombrar las líneas igual).
  const recorte = new Map(); // trip_id → [recortadoAlPrincipio, recortadoAlFinal]
  for (const trip of viajes) {
    enArea.get(trip).sort((a, b) => a[0] - b[0]);
    recorte.set(trip, [false, false]);
  }
  const rutaDeViaje = new Map();
  const shapeDeViaje = new Map(); // trip_id → shape_id (para los trazados del mapa, ver «Trazados»)

  // Viajes → rutas, servicios y trazados que hacen falta.
  const rutas = new Set();
  const servicios = new Set();
  const trazados = new Set();
  const puntosShape = new Map(); // shape_id → [[secuencia, lat, lon], ...]
  const wTrips = escritor('gtfs/trips.txt', await (async () => {
    const lineas = [];
    const cab = await recorrer('trips.txt', (t, l) => {
      if (!viajes.has(t.trip_id)) return;
      if (ES_ESCOLAR(codigoDeRuta.get(t.route_id) ?? '')) { viajes.delete(t.trip_id); return; }
      rutaDeViaje.set(t.trip_id, codigoDeRuta.get(t.route_id));
      if (t.shape_id) shapeDeViaje.set(t.trip_id, t.shape_id);
      rutas.add(t.route_id);
      servicios.add(t.service_id);
      if (t.shape_id) trazados.add(t.shape_id);
      lineas.push(l);
    });
    writeFileSync(join(gtfsRecortado, 'trips.body'), lineas.join('\n') + '\n');
    return cab;
  })());
  wTrips.write(readFileSync(join(gtfsRecortado, 'trips.body'), 'utf8'));
  await cerrar(wTrips);
  rmSync(join(gtfsRecortado, 'trips.body'));

  // stop_times: solo las paradas del área, en orden.
  {
    const w = escritor('gtfs/stop_times.txt', cabST);
    for (const trip of viajes) {
      for (const [, l] of enArea.get(trip).sort((a, b) => a[0] - b[0])) w.write(l + '\n');
    }
    await cerrar(w);
  }
  // stops: las del área que usa algún viaje.
  const paradasUsadas = new Set();
  const ordenParadas = []; // stop_id de cada parada, en el orden de horarios.json
  for (const trip of viajes) for (const [, , s] of enArea.get(trip)) paradasUsadas.add(s);
  {
    const w = escritor('gtfs/stops.txt', cabStops);
    await recorrer('stops.txt', (s, l) => {
      if (!paradasUsadas.has(s.stop_id)) return;
      w.write(l + '\n');
      ordenParadas.push(s.stop_id); // el compilador numera las paradas en este mismo orden
    });
    await cerrar(w);
  }
  // routes, calendar, agency, shapes.
  const nombresRuta = new Map(); // route_short_name → { long_name: veces }
  {
    const w = escritor('gtfs/routes.txt', await recorrer('routes.txt', () => {}));
    await recorrer('routes.txt', (r, l) => {
      if (!rutas.has(r.route_id)) return;
      w.write(l + '\n');
      const corto = limpiar(r.route_short_name);
      const largos = nombresRuta.get(corto) ?? nombresRuta.set(corto, {}).get(corto);
      const largo = limpiar(r.route_long_name);
      largos[largo] = (largos[largo] ?? 0) + 1;
    });
    await cerrar(w);
  }
  {
    const w = escritor('gtfs/calendar.txt', await recorrer('calendar.txt', () => {}));
    await recorrer('calendar.txt', (c, l) => { if (servicios.has(c.service_id)) w.write(l + '\n'); });
    await cerrar(w);
  }
  writeFileSync(join(gtfsRecortado, 'agency.txt'), readFileSync(join(gtfs, 'agency.txt')));
  // El compilador espera calendar_dates.txt; la Xunta no lo trae.
  const cd = join(gtfs, 'calendar_dates.txt');
  writeFileSync(join(gtfsRecortado, 'calendar_dates.txt'), existsSync(cd) ? readFileSync(cd) : 'service_id,date,exception_type\n');
  {
    const w = escritor('gtfs/shapes.txt', await recorrer('shapes.txt', () => {}));
    await recorrer('shapes.txt', (s, l) => {
      if (!trazados.has(s.shape_id)) return;
      w.write(l + '\n');
      let lista = puntosShape.get(s.shape_id);
      if (!lista) puntosShape.set(s.shape_id, (lista = []));
      lista.push([Number(s.shape_pt_sequence), Number(s.shape_pt_lat), Number(s.shape_pt_lon)]);
    });
    await cerrar(w);
  }
  console.log(
    `Zona ${ZONA}: ${viajes.size} viajes · ${rutas.size} rutas · ${paradasUsadas.size} paradas · ` +
      `${servicios.size} servicios · ${trazados.size} trazados (${deLaZona.size} paradas de la zona en el GTFS)`,
  );

  // ---------- 2) Compilar con el programa de Vigo ----------
  execFileSync(process.execPath, ['--max-old-space-size=4096', compilador, gtfsRecortado, join(tmp, 'horarios.json')], { stdio: 'inherit' });
  var h = JSON.parse(readFileSync(join(tmp, 'horarios.json'), 'utf8'));
  // El formas.json del compilador NO se usa: los trazados se hacen aquí (ver «Trazados», abajo).
  var formas = trazadosInterurbanos(h, ordenParadas, viajes, enArea, rutaDeViaje, shapeDeViaje, puntosShape);

  // Por parada: concello, si es de la zona y su id de la Xunta. El compilador deja las paradas en el
  // orden de stops.txt (ordenParadas); se comprueba por si algún día cambia.
  if (ordenParadas.length !== h.paradas.length) throw new Error(`paradas: ${ordenParadas.length} ≠ ${h.paradas.length}`);
  h.concellos = ordenParadas.map((s) => CONCELLOS.get(concelloDe.get(s)) ?? null);
  h.enZona = ordenParadas.map((s) => (deLaZona.has(s) ? 1 : 0));
  h.idsXunta = ordenParadas.slice();
  var nombresRutaFinal = nombresRuta;
  // Por línea: concello de salida y de llegada más habituales, y si el viaje sigue fuera del área.
  var extremosLinea = new Map(); // código → { 'origen|destino': veces }
  for (const trip of viajes) {
    const l = enArea.get(trip);
    const [rIni, rFin] = recorte.get(trip);
    const a = rIni ? '*' : CONCELLOS.get(concelloDe.get(l[0][2]));
    const b = rFin ? '*' : CONCELLOS.get(concelloDe.get(l[l.length - 1][2]));
    const c = rutaDeViaje.get(trip);
    const m = extremosLinea.get(c) ?? extremosLinea.set(c, {}).get(c);
    m[`${a}|${b}`] = (m[`${a}|${b}`] ?? 0) + 1;
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
const tamAntes = JSON.stringify(h).length;

// ---------- 3) Arreglos ----------
// Nombres de parada y destinos más legibles.
const ABREVIATURAS = [
  [/\bE\.\s?I\.?(?=$|[\s,)-])/g, 'Estación Intermodal'],
  [/\bE\.\s?A\.?(?=$|[\s,)-])/g, 'Estación de Autobuses'],
];
const SIGLAS = new Set(['III', 'VII', 'VIII', 'XII', 'XIII', 'XIV', 'XVI', 'XXI', 'CEIP', 'EOI', 'CPR', 'IGVS', 'EEI', 'CIS', 'BBVA', 'ITV', 'DGT', 'PAI', 'SAS', 'HM', 'ETEA', 'CIFP', 'CPI', 'IES', 'USC', 'CHUS', 'CHUAC', 'CHUO', 'HULA', 'SERGAS', 'IFEVI', 'PSA', 'CEIDA', 'ETSE', 'UNED', 'ONCE', 'RENFE', 'ADIF', 'AVE', 'PAC', 'CHOP', 'CUVI', 'EXPOURENSE', 'IFEMA', 'GADIS', 'FROIZ', 'ALCAMPO', 'CARREFOUR', 'EROSKI']);
function legible(s) {
  // «PO:Nigrán: Chandebrito» → «Chandebrito»
  let t = limpiar(s).replace(/^[A-Z]{2}:[^:]*:\s*/, '');
  for (const [re, por] of ABREVIATURAS) t = t.replace(re, por);
  // Palabras sueltas en mayúsculas dentro de un nombre normal («SANTIAGO Estación Intermodal»,
  // «LUGO Estación de Autobuses») → «Santiago», «Lugo». Las siglas conocidas se quedan.
  if (t !== t.toUpperCase()) {
    t = t.replace(/\p{Lu}{3,}/gu, (w) => (SIGLAS.has(w) ? w : w[0] + w.slice(1).toLowerCase()));
  }
  // TODO EN MAYÚSCULAS → Tipo Título (algunas paradas de la Xunta vienen así).
  if (t === t.toUpperCase() && /[A-ZÁÉÍÓÚÑ]{4,}/.test(t)) {
    t = t.toLowerCase().replace(/(^|[\s(/-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase())
      .replace(/\b(De|Da|Do|Das|Dos|E|A|O|Os|As|La|El|Del|Y)\b/g, (m, pos) => (pos === 0 ? m : m.toLowerCase()));
  }
  return t;
}
for (const p of h.paradas) p[1] = legible(p[1]);
for (const p of h.patrones) p.d = legible(p.d) || legible(h.paradas[p.p[p.p.length - 1]][1]);

// Fechas desde ayer y servicios agrupados (la Xunta pone un service_id por día).
const ayer = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' }).replace(/-/g, '');
const fechas = Object.keys(h.fechas).filter((f) => f >= ayer).sort();
const diasDe = new Map();
for (const f of fechas) for (const s of h.fechas[f]) (diasDe.get(s) ?? diasDe.set(s, []).get(s)).push(f);
const grupoDeClave = new Map();
const grupoDe = new Map();
for (const [s, dias] of diasDe) {
  const clave = dias.join(',');
  if (!grupoDeClave.has(clave)) grupoDeClave.set(clave, grupoDeClave.size);
  grupoDe.set(s, grupoDeClave.get(clave));
}
h.fechas = Object.fromEntries(fechas.map((f) => [f, [...new Set(h.fechas[f].map((s) => grupoDe.get(s)))].sort((a, b) => a - b)]));
h.reserva = (h.reserva ?? []).filter((f) => f >= ayer);
let quitados = 0;
for (const p of h.patrones) {
  const n = p.v.length;
  p.v = p.v.filter((v) => grupoDe.has(v[0])).map((v) => [grupoDe.get(v[0]), ...v.slice(1)]);
  quitados += n - p.v.length;
}
// Los patrones se dejan todos (aunque se queden sin viajes): formas.json va por su posición.

// Las paradas a pie de la Xunta no hacen falta (no hay planificador con interurbanos todavía): fuera.
h.transbordos = h.paradas.map(() => []);

// Nombre legible de cada línea: «Cangas – Vigo» (concellos de los extremos) + el recorrido oficial.
// Si los viajes siguen fuera del área («Santiago – Vigo»), ese extremo sale del nombre oficial.
const lineas = {};
const enUso = new Set(h.patrones.map((p) => p.l));
for (const [codigo, largos] of nombresRutaFinal) {
  if (!enUso.has(codigo)) continue;
  const largo = Object.entries(largos).sort((a, b) => b[1] - a[1])[0][0];
  // Se parte por guiones, salvo los de las carreteras («N-550», «AP-9»).
  const tramos = largo.split(/\s*-\s*(?!\d)/).map(legible).filter(Boolean);
  // El sentido más habitual, con los dos sentidos juntos (A→B y B→A cuentan igual).
  const votos = {};
  for (const [k, n] of Object.entries(extremosLinea.get(codigo) ?? {})) {
    const [a, b] = k.split('|');
    const clave = [a, b].sort().join('|');
    votos[clave] = (votos[clave] ?? 0) + n;
  }
  const mejor = Object.entries(votos).sort((x, y) => y[1] - x[1])[0]?.[0]?.split('|') ?? [];
  // Orden: como el nombre oficial (si el primer tramo es del concello B, se da la vuelta).
  let [a, b] = mejor;
  // Un extremo fuera del área («*») toma el nombre oficial del extremo que NO es el concello conocido
  // («Ourense – … – Vigo» con Vigo conocido → Ourense).
  const casa = (x, tramo) => !!x && !!tramo && (tramo.includes(x) || x.includes(tramo));
  const [primero, ultimo] = [tramos[0], tramos[tramos.length - 1]];
  const deFuera = (otro) => (casa(otro, primero) ? ultimo : casa(otro, ultimo) ? primero : null);
  if (a === '*' && b === '*') [a, b] = [primero, ultimo];
  else if (a === '*') a = deFuera(b) ?? primero;
  else if (b === '*') b = deFuera(a) ?? ultimo;
  const empiezaPor = (x) => casa(x, tramos[0]);
  if (!empiezaPor(a) && empiezaPor(b)) [a, b] = [b, a];
  const corto = (x) => String(x ?? '').replace(/\s+Estación (de Autobuses|Intermodal)$/, '').trim();
  const [t0, tN] = [corto(tramos[0]), corto(tramos[tramos.length - 1])];
  let nombre;
  if (a && b && a !== b) nombre = `${corto(a)} – ${corto(b)}`;
  else if (tramos.length > 1 && t0 !== tN) nombre = `${t0} – ${tN}`;
  else nombre = `${corto(a) || t0 || codigo} (circular)`;
  lineas[codigo] = { nombre, recorrido: tramos.join(' – ') };
}
h.nombresLineas = Object.fromEntries(Object.entries(lineas).map(([c, l]) => [c, l.nombre]));

const jsonH = JSON.stringify(h);
writeFileSync(join(salida, 'horarios.json'), jsonH);
writeFileSync(join(salida, 'formas.json'), JSON.stringify(formas));
writeFileSync(join(salida, 'lineas.json'), JSON.stringify(lineas));
console.log(
  `Zona ${ZONA}: horarios ${(tamAntes / 1e6).toFixed(2)} → ${(jsonH.length / 1e6).toFixed(2)} MB · ` +
    `${diasDe.size} servicios → ${grupoDeClave.size} grupos · ${fechas.length} fechas (${fechas[0]}–${fechas.at(-1)}) · ` +
    `${quitados} viajes solo de fechas pasadas quitados · ${Object.keys(lineas).length} líneas`,
);

}

// ---------- Trazados (formas.json) ----------
// Mismo formato que el de Vigo: por patrón, { c: puntos en incrementos de 1e-5 grados, i: posición de
// cada parada en esos puntos (-1 = no encaja) }. Se hace aquí y no con el compilador porque los
// trazados de la Xunta son muy distintos de los de Vitrasa:
//  · Tienen puntos cada pocos metros y los viajes son largos: el compilador busca cada parada en los
//    600 puntos siguientes a la anterior y en tramos largos (Rande, autovías) no llegaba → el mapa
//    unía las paradas en línea recta (Cangas – Vigo, Ponteareas…).
//  · Los viajes se recortan al área, pero el trazado es el del viaje entero (desde Santiago, Ourense…).
// Aquí cada parada se coloca en el trazado con un ajuste de todo el recorrido a la vez (programación
// dinámica): las paradas van en orden, cada una en la pasada del bus que mejor le encaja, sin límite
// de distancia. Si el trazado del viaje no pasa por sus paradas, se prueba con los demás de la línea.
function trazadosInterurbanos(h, ordenParadas, viajes, enArea, rutaDeViaje, shapeDeViaje, puntosShape) {
  const COS = Math.cos((42.2 * Math.PI) / 180);
  const M = 111320; // metros por grado de latitud
  const CERCA = 150; // m: la parada «está» en el trazado
  const LEJOS = 500; // m: más lejos, ese tramo se une en línea recta (-1)

  // Trazados en metros (x, y), ordenados por secuencia.
  const trazado = new Map();
  for (const [id, lista] of puntosShape) {
    lista.sort((a, b) => a[0] - b[0]);
    const n = lista.length;
    const x = new Float64Array(n), y = new Float64Array(n), acum = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      x[k] = lista[k][2] * M * COS;
      y[k] = lista[k][1] * M;
      if (k) acum[k] = acum[k - 1] + Math.hypot(x[k] - x[k - 1], y[k] - y[k - 1]);
    }
    trazado.set(id, { lista, x, y, acum, n });
  }

  // Trazados candidatos de cada patrón: los de sus viajes y, de reserva, todos los de su línea.
  const idxDeStop = new Map(ordenParadas.map((s, i) => [s, i]));
  const porClave = new Map(); // 'línea|paradas' → Map(shape_id → viajes)
  const porLinea = new Map(); // línea → Set(shape_id)
  for (const trip of viajes) {
    const sh = shapeDeViaje.get(trip);
    if (!sh || !trazado.has(sh)) continue;
    const codigo = rutaDeViaje.get(trip);
    const clave = `${codigo}|${enArea.get(trip).map((e) => idxDeStop.get(e[2])).join(',')}`;
    const m = porClave.get(clave) ?? porClave.set(clave, new Map()).get(clave);
    m.set(sh, (m.get(sh) ?? 0) + 1);
    (porLinea.get(codigo) ?? porLinea.set(codigo, new Set()).get(codigo)).add(sh);
  }

  /** Coloca las paradas (x, y en metros) en el trazado t. Devuelve posiciones y distancias. */
  function ajustar(t, ps) {
    // Candidatos por parada: el punto más cercano de cada «pasada» del bus a menos de CERCA m
    // (y siempre el más cercano de todos, por si ninguna pasada llega).
    const cands = ps.map(([px, py]) => {
      const lista = [];
      let mejorK = 0, mejorD = Infinity, enPasada = false, pasK = 0, pasD = Infinity;
      for (let k = 0; k < t.n; k++) {
        const d = Math.hypot(t.x[k] - px, t.y[k] - py);
        if (d < mejorD) { mejorD = d; mejorK = k; }
        if (d <= CERCA) {
          if (!enPasada || d < pasD) { pasK = k; pasD = d; }
          enPasada = true;
        } else if (enPasada) {
          lista.push([pasK, pasD]);
          enPasada = false; pasD = Infinity;
        }
      }
      if (enPasada) lista.push([pasK, pasD]);
      if (!lista.some((c) => c[0] === mejorK)) lista.push([mejorK, mejorD]);
      return lista.sort((a, b) => a[0] - b[0]);
    });
    // Programación dinámica: mínimo de la suma de distancias con las posiciones en orden.
    // Un poco de coste por metro recorrido desempata a favor del recorrido más corto (no dar una vuelta
    // de más cuando el bus pasa dos veces por el mismo sitio).
    const POR_METRO = 0.002;
    const coste = [], previo = [];
    coste.push(cands[0].map((c) => c[1]));
    previo.push(cands[0].map(() => -1));
    for (let j = 1; j < ps.length; j++) {
      const cj = [], pj = [];
      for (const [k, d] of cands[j]) {
        let mejor = Infinity, arg = -1;
        cands[j - 1].forEach(([k0], a) => {
          if (k0 > k || coste[j - 1][a] === Infinity) return;
          const v = coste[j - 1][a] + POR_METRO * (t.acum[k] - t.acum[k0]);
          if (v < mejor) { mejor = v; arg = a; }
        });
        cj.push(mejor + d);
        pj.push(arg);
      }
      coste.push(cj);
      previo.push(pj);
    }
    const ult = ps.length - 1;
    let a = coste[ult].indexOf(Math.min(...coste[ult]));
    if (a < 0 || coste[ult][a] === Infinity) return null;
    const pos = new Array(ps.length), dist = new Array(ps.length);
    for (let j = ult; j >= 0; j--) {
      [pos[j], dist[j]] = cands[j][a];
      a = previo[j][a];
    }
    const cerca = dist.filter((d) => d <= CERCA).length;
    return { pos, dist, cerca, suma: dist.reduce((s, d) => s + Math.min(d, 2000), 0) };
  }

  // Puntos sueltos: [x, y, lat, lon].
  const punto = (t, k) => [t.x[k], t.y[k], t.lista[k][1], t.lista[k][2]];
  const dPts = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const largo = (pts) => pts.reduce((s, q, k) => (k ? s + dPts(pts[k - 1], q) : 0), 0);
  // Entre dos paradas seguidas el trazado da una vuelta que no tiene sentido (la Xunta tiene trazados
  // así: al salir de la Estación Intermodal de Vigo dan una vuelta de ~20 km por Teis y Lavadores).
  const esRodeo = (pts) => pts.length > 1 && largo(pts) > 3 * dPts(pts[0], pts.at(-1)) + 2000;

  /** Quita las vueltas: si el trazado vuelve a pasar a menos de 40 m de donde ya pasó, se corta ahí. */
  function quitarBucles(pts) {
    const acum = [0];
    for (let k = 1; k < pts.length; k++) acum.push(acum[k - 1] + dPts(pts[k - 1], pts[k]));
    const res = [];
    for (let i = 0; i < pts.length; i++) {
      res.push(pts[i]);
      for (let j = pts.length - 1; j > i + 1 && acum[j] - acum[i] > 1500; j--) {
        if (dPts(pts[i], pts[j]) < 40) { i = j - 1; break; }
      }
    }
    return res;
  }

  /** El camino más corto entre dos puntos que tenga algún otro trazado (null si ninguno lo hace bien). */
  function prestar(a, b, radio) {
    const maximo = 2 * dPts(a, b) + 1500;
    let mejor = null, mejorL = Infinity;
    for (const t of trazado.values()) {
      let k1 = -1;
      for (let k = 0; k < t.n; k++) {
        if (Math.hypot(t.x[k] - a[0], t.y[k] - a[1]) < radio) k1 = k;
        else if (k1 >= 0 && Math.hypot(t.x[k] - b[0], t.y[k] - b[1]) < radio) {
          const L = t.acum[k] - t.acum[k1];
          if (L < mejorL && L <= maximo) [mejor, mejorL] = [[t, k1, k], L];
          k1 = -1;
        }
      }
    }
    if (!mejor) return null;
    const [t, k1, k2] = mejor;
    const pts = [a];
    for (let k = k1; k <= k2; k++) pts.push(punto(t, k));
    pts.push(b);
    return pts;
  }

  function simplificar(pts) {
    // Douglas-Peucker (~8 m); se quedan siempre el primero y el último.
    if (pts.length <= 2) return pts;
    const conservar = new Uint8Array(pts.length);
    conservar[0] = conservar[pts.length - 1] = 1;
    const pila = [[0, pts.length - 1]];
    while (pila.length) {
      const [i, j] = pila.pop();
      const [ax, ay] = pts[i], [bx, by] = pts[j];
      const dx = bx - ax, dy = by - ay;
      const l2 = dx * dx + dy * dy;
      let max = 0, idx = -1;
      for (let k = i + 1; k < j; k++) {
        const u = l2 ? Math.max(0, Math.min(1, ((pts[k][0] - ax) * dx + (pts[k][1] - ay) * dy) / l2)) : 0;
        const d = Math.hypot(pts[k][0] - (ax + u * dx), pts[k][1] - (ay + u * dy));
        if (d > max) { max = d; idx = k; }
      }
      if (max > 8 && idx > 0) {
        conservar[idx] = 1;
        pila.push([i, idx], [idx, j]);
      }
    }
    return pts.filter((_, k) => conservar[k]);
  }

  let cambiados = 0, rectas = 0, paradasLejos = 0, bucles = 0, prestados = 0, sinArreglo = 0;
  const formas = h.patrones.map((p) => {
    const ps = p.p.map((s) => [h.paradas[s][3] * M * COS, h.paradas[s][2] * M]);
    const propios = [...(porClave.get(`${p.l}|${p.p.join(',')}`) ?? new Map())].sort((a, b) => b[1] - a[1]).map((e) => e[0]);
    let mejor = null, mejorId = null;
    const probar = (id) => {
      const r = ajustar(trazado.get(id), ps);
      if (r && (!mejor || r.cerca > mejor.cerca || (r.cerca === mejor.cerca && r.suma < mejor.suma - 1))) [mejor, mejorId] = [r, id];
    };
    for (const id of propios) probar(id);
    // Si el suyo no pasa por todas sus paradas, se prueba con los demás trazados de la línea.
    if (!mejor || mejor.cerca < ps.length) {
      const antes = mejorId;
      for (const id of porLinea.get(p.l) ?? []) if (!propios.includes(id)) probar(id);
      if (antes !== null && mejorId !== antes) cambiados++;
    }
    if (!mejor) return null;
    const t = trazado.get(mejorId);
    const { pos, dist } = mejor;
    const puntos = [punto(t, pos[0])];
    const indices = [0];
    for (let j = 1; j < pos.length; j++) {
      let tramo = [];
      for (let k = pos[j - 1]; k <= pos[j]; k++) tramo.push(punto(t, k));
      if (esRodeo(tramo)) {
        const sinBucles = quitarBucles(tramo);
        if (!esRodeo(sinBucles)) { tramo = sinBucles; bucles++; }
        else {
          const otro = prestar(tramo[0], tramo.at(-1), 40) ?? prestar(tramo[0], tramo.at(-1), 100);
          if (otro) { tramo = otro; prestados++; }
          // Ni así: si las paradas están cerca (< 1 km), en recta, mejor que una vuelta falsa de 20 km.
          // Más lejos se deja el trazado de la Xunta (alguna escolar da vueltas de verdad).
          else if (dPts(tramo[0], tramo.at(-1)) < 1000) { tramo = [tramo[0], tramo.at(-1)]; sinArreglo++; }
        }
      }
      if (tramo.length > 1) puntos.push(...simplificar(tramo).slice(1));
      indices.push(puntos.length - 1);
    }
    const c = [];
    let pLat = 0, pLon = 0;
    for (const [, , lat, lon] of puntos) {
      const iLat = Math.round(lat * 1e5), iLon = Math.round(lon * 1e5);
      c.push(iLat - pLat, iLon - pLon);
      pLat = iLat;
      pLon = iLon;
    }
    const i = indices.map((ix, j) => (dist[j] > LEJOS ? -1 : ix));
    paradasLejos += dist.filter((d) => d > CERCA).length;
    rectas += i.filter((x) => x < 0).length;
    return { c, i };
  });
  console.log(
    `Trazados: ${formas.filter(Boolean).length}/${formas.length} patrones · ${cambiados} con el trazado de otro viaje ` +
      `de la línea · ${paradasLejos} paradas a más de ${CERCA} m del trazado · ${rectas} a más de ${LEJOS} m (en recta) · ` +
      `vueltas falsas: ${bucles} quitadas, ${prestados} con el camino de otra línea, ${sinArreglo} en recta`,
  );
  return { generado: h.generado, formas };
}
