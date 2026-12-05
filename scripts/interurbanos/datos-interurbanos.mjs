// SOLO INTERURBANOS (Xunta, área metropolitana de Vigo). Vigo y Coruña no usan nada de este archivo.
//
// Uso:
//   node scripts/interurbanos/datos-interurbanos.mjs <carpeta GTFS Xunta descomprimida> <carpeta salida>
//
// Escribe en <carpeta salida>:
//   horarios.json, formas.json → MISMO formato que Vigo (los hace el mismo compilador, sin tocarlo)
//   lineas.json                → nombre legible de cada línea (los códigos XG… no dicen nada)
//
// Pasos:
//  1. Recorta el GTFS de la Xunta (toda Galicia, ~600 MB descomprimido: no cabe en el compilador) a
//     los viajes que sirven en el área metropolitana de Vigo, leyendo los archivos grandes línea a línea.
//     · Área = los 14 concellos del área metropolitana (código INE al principio de zone_id).
//     · Un viaje entra si para en 2 o más paradas del área y pasa por Vigo o no sale del área.
//     · Del viaje se quedan solo las paradas del área (el destino sigue siendo el del rótulo:
//       «Pontevedra», «A Guarda»…).
//  2. Lo compila con el compilador de Vigo en una carpeta temporal.
//  3. Lo arregla: fechas desde ayer, servicios agrupados (la Xunta pone uno por día) y nombres.
//
// Compilador: el de bus-galicia-datos (variable COMPILADOR para usar otro).
// COPIA IDÉNTICA en bus-galicia/scripts/interurbanos/ y bus-galicia-datos/scripts/interurbanos/.
// Fuente: Xunta de Galicia, «Autobuses Xunta de Galicia» en el Punto de Acceso Nacional (NAP).

import { execFileSync } from 'node:child_process';
import { createReadStream, createWriteStream, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [gtfs, salida] = process.argv.slice(2);
if (!gtfs || !salida) {
  console.error('Uso: node scripts/interurbanos/datos-interurbanos.mjs <carpeta GTFS> <carpeta salida>');
  process.exit(1);
}
const aqui = dirname(fileURLToPath(import.meta.url));
const compilador = process.env.COMPILADOR ?? resolve(aqui, '../../../bus-galicia-datos/scripts/compilar-gtfs.mjs');
mkdirSync(salida, { recursive: true });

// Concellos del área metropolitana de Vigo (código INE).
const AREA = new Map([
  ['36003', 'Baiona'], ['36008', 'Cangas'], ['36019', 'Fornelos de Montes'], ['36021', 'Gondomar'],
  ['36029', 'Moaña'], ['36033', 'Mos'], ['36035', 'Nigrán'], ['36037', 'Pazos de Borbén'],
  ['36039', 'O Porriño'], ['36045', 'Redondela'], ['36048', 'Salceda de Caselas'],
  ['36049', 'Salvaterra de Miño'], ['36053', 'Soutomaior'], ['36057', 'Vigo'],
]);
const VIGO = '36057';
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
  const w = createWriteStream(join(tmp, nombre), 'utf8');
  w.write(cabecera + '\n');
  return w;
}
const cerrar = (w) => new Promise((r) => w.end(r));
const limpiar = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

const tmp = mkdtempSync(join(tmpdir(), 'interurbanos-'));
const gtfsRecortado = join(tmp, 'gtfs');
mkdirSync(gtfsRecortado);

try {
  // ---------- 1) Recortar ----------
  // Paradas del área y su concello.
  const concelloDe = new Map(); // stop_id → código INE (solo las del área)
  const cabStops = await recorrer('stops.txt', (s) => {
    const ine = (s.zone_id || '').split('-')[0];
    if (AREA.has(ine)) concelloDe.set(s.stop_id, ine);
  });

  // Paradas de cada viaje en el área (y cuántas tiene en total).
  const enArea = new Map(); // trip_id → [[seq, línea original], ...]
  const total = new Map(); // trip_id → nº de paradas
  const tocaVigo = new Set();
  const extremos = new Map(); // trip_id → [primera secuencia, última secuencia] de TODO el viaje
  const cabST = await recorrer('stop_times.txt', (st, linea) => {
    total.set(st.trip_id, (total.get(st.trip_id) ?? 0) + 1);
    const sq = Number(st.stop_sequence);
    const e = extremos.get(st.trip_id);
    if (!e) extremos.set(st.trip_id, [sq, sq]);
    else { if (sq < e[0]) e[0] = sq; if (sq > e[1]) e[1] = sq; }
    const ine = concelloDe.get(st.stop_id);
    if (!ine) return;
    if (ine === VIGO) tocaVigo.add(st.trip_id);
    let l = enArea.get(st.trip_id);
    if (!l) enArea.set(st.trip_id, (l = []));
    l.push([Number(st.stop_sequence), linea, st.stop_id]);
  });
  const viajes = new Set();
  for (const [trip, l] of enArea) {
    if (l.length < 2) continue;
    if (tocaVigo.has(trip) || l.length === total.get(trip)) viajes.add(trip);
  }

  // Líneas escolares: fuera (ver ES_ESCOLAR).
  const codigoDeRuta = new Map();
  await recorrer('routes.txt', (r) => codigoDeRuta.set(r.route_id, limpiar(r.route_short_name)));
  // Viaje recortado por el principio / por el final (empieza o acaba fuera del área).
  const recorte = new Map(); // trip_id → [recortadoAlPrincipio, recortadoAlFinal]
  for (const trip of viajes) {
    const l = enArea.get(trip).sort((a, b) => a[0] - b[0]);
    const [ini, fin] = extremos.get(trip);
    recorte.set(trip, [l[0][0] > ini, l[l.length - 1][0] < fin]);
  }
  const rutaDeViaje = new Map();

  // Viajes → rutas, servicios y trazados que hacen falta.
  const rutas = new Set();
  const servicios = new Set();
  const trazados = new Set();
  const wTrips = escritor('gtfs/trips.txt', await (async () => {
    const lineas = [];
    const cab = await recorrer('trips.txt', (t, l) => {
      if (!viajes.has(t.trip_id)) return;
      if (ES_ESCOLAR(codigoDeRuta.get(t.route_id) ?? '')) { viajes.delete(t.trip_id); return; }
      rutaDeViaje.set(t.trip_id, codigoDeRuta.get(t.route_id));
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
  for (const trip of viajes) for (const [, , s] of enArea.get(trip)) paradasUsadas.add(s);
  {
    const w = escritor('gtfs/stops.txt', cabStops);
    await recorrer('stops.txt', (s, l) => { if (paradasUsadas.has(s.stop_id)) w.write(l + '\n'); });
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
    await recorrer('shapes.txt', (s, l) => { if (trazados.has(s.shape_id)) w.write(l + '\n'); });
    await cerrar(w);
  }
  console.log(
    `Interurbanos: ${viajes.size} viajes · ${rutas.size} rutas · ${paradasUsadas.size} paradas · ` +
      `${servicios.size} servicios · ${trazados.size} trazados (de ${total.size} viajes de toda Galicia)`,
  );

  // ---------- 2) Compilar con el programa de Vigo ----------
  execFileSync(process.execPath, ['--max-old-space-size=4096', compilador, gtfsRecortado, join(tmp, 'horarios.json')], { stdio: 'inherit' });
  var h = JSON.parse(readFileSync(join(tmp, 'horarios.json'), 'utf8'));
  var formas = JSON.parse(readFileSync(join(tmp, 'formas.json'), 'utf8'));

  // Concello de cada parada (para buscar «Baiona», «Cangas»…).
  const ineDeNumero = new Map();
  await recorrer('stops.txt', (s) => {
    if (!paradasUsadas.has(s.stop_id)) return;
    const numero = Number((s.stop_code || '').replace(/\D/g, '')) || Number(s.stop_id);
    ineDeNumero.set(numero, concelloDe.get(s.stop_id));
  });
  h.concellos = h.paradas.map((p) => AREA.get(ineDeNumero.get(p[0])) ?? null);
  var nombresRutaFinal = nombresRuta;
  // Por línea: concello de salida y de llegada más habituales, y si el viaje sigue fuera del área.
  var extremosLinea = new Map(); // código → { 'origen|destino': veces }
  for (const trip of viajes) {
    const l = enArea.get(trip);
    const [rIni, rFin] = recorte.get(trip);
    const a = rIni ? '*' : AREA.get(concelloDe.get(l[0][2]));
    const b = rFin ? '*' : AREA.get(concelloDe.get(l[l.length - 1][2]));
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
function legible(s) {
  // «PO:Nigrán: Chandebrito» → «Chandebrito»
  let t = limpiar(s).replace(/^[A-Z]{2}:[^:]*:\s*/, '');
  for (const [re, por] of ABREVIATURAS) t = t.replace(re, por);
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
  `Interurbanos: horarios ${(tamAntes / 1e6).toFixed(2)} → ${(jsonH.length / 1e6).toFixed(2)} MB · ` +
    `${diasDe.size} servicios → ${grupoDeClave.size} grupos · ${fechas.length} fechas (${fechas[0]}–${fechas.at(-1)}) · ` +
    `${quitados} viajes solo de fechas pasadas quitados · ${Object.keys(lineas).length} líneas`,
);
