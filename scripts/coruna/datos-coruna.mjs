// SOLO CORUÑA. Prepara los datos de A Coruña con el MISMO compilador que Vigo (sin tocarlo)
// y después los arregla para Coruña. Vigo no usa nada de este archivo.
//
// Uso:
//   node scripts/coruna/datos-coruna.mjs <carpeta GTFS> <carpeta salida> [catalogo-itranvias.json]
//
// Escribe en <carpeta salida>:
//   horarios.json, formas.json  → mismo formato que Vigo (la app y el robot los leen igual)
//   paradas.json, lineas.json   → solo si se da el catálogo de iTranvías (son los que van DENTRO de la app)
//   coruna-destinos.ts          → (con catálogo) «línea|última parada» → destino legible, para el tiempo real
//                                 (lo usa src/api/coruna-formato.ts; copiarlo a src/api/ si cambia)
//
// Compilador: el de bus-galicia-datos (variable COMPILADOR para usar otro).
// COPIA IDÉNTICA en bus-galicia/scripts/coruna/ y bus-galicia-datos/scripts/coruna/: mantenerlas iguales.
// Fuente: Concello da Coruña / Tranvías, datos abiertos (CC BY 4.0) e iTranvías (colores de línea).
//
// Arreglos sobre lo compilado (el formato no cambia):
//  1. Nombres de parada largos (stop_desc: «Av. da Mariña, Teatro Rosalía» en vez de «Av.Mariña,T.Rosalía»),
//     iguales que los de iTranvías, para que casen con el tiempo real.
//  2. Destinos legibles («Pab.Iglesias» → «Pablo Iglesias»).
//  3. Tranvías pone un service_id a cada viaje y trae todo el año: se quitan las fechas pasadas y se
//     juntan los servicios que circulan los mismos días (2,7 MB → 0,8 MB, mismos viajes).

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [gtfs, salida, rutaCatalogo] = process.argv.slice(2);
if (!gtfs || !salida) {
  console.error('Uso: node scripts/coruna/datos-coruna.mjs <carpeta GTFS> <carpeta salida> [catalogo.json]');
  process.exit(1);
}
const aqui = dirname(fileURLToPath(import.meta.url));
const compilador = process.env.COMPILADOR ?? resolve(aqui, '../../../bus-galicia-datos/scripts/compilar-gtfs.mjs');
mkdirSync(salida, { recursive: true });

// ---------- 1) Compilar con el programa de Vigo, en una carpeta temporal ----------
const tmp = mkdtempSync(join(tmpdir(), 'coruna-'));
try {
  execFileSync(process.execPath, [compilador, gtfs, join(tmp, 'horarios.json')], { stdio: 'inherit' });
  var h = JSON.parse(readFileSync(join(tmp, 'horarios.json'), 'utf8'));
  var formas = JSON.parse(readFileSync(join(tmp, 'formas.json'), 'utf8'));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
const tamAntes = JSON.stringify(h).length;

// ---------- CSV (con comillas) ----------
function leerCsv(nombre) {
  const texto = readFileSync(join(gtfs, nombre), 'utf8').replace(/^﻿/, '');
  const filas = [];
  let campo = '';
  let fila = [];
  let comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c === '"') {
        if (texto[i + 1] === '"') {
          campo += '"';
          i++;
        } else comillas = false;
      } else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === ',') {
      fila.push(campo);
      campo = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      fila.push(campo);
      filas.push(fila);
      fila = [];
      campo = '';
    } else campo += c;
  }
  if (campo || fila.length) {
    fila.push(campo);
    filas.push(fila);
  }
  const cab = filas.shift().map((x) => x.trim());
  return filas.filter((f) => f.length > 1).map((f) => Object.fromEntries(cab.map((k, i) => [k, (f[i] ?? '').trim()])));
}
const limpiar = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// ---------- 2) Nombres largos de parada ----------
const stops = leerCsv('stops.txt');
const nombreLargo = new Map(stops.map((s) => [Number(s.stop_id), limpiar(s.stop_desc) || limpiar(s.stop_name)]));
for (const p of h.paradas) p[1] = nombreLargo.get(p[0]) ?? p[1];

// ---------- 2b) Sentido de cada recorrido (direction_id del GTFS) ----------
// Es el mismo «sentido» (0/1) que da iTranvías con la posición GPS de cada bus (comprobado con buses
// reales: 24 de 25). La app lo usa para saber qué buses del GPS van por cada recorrido.
// h.sentidos[i] = sentido del patrón i (null si no se sabe). La app de Vigo no lo tiene ni lo usa.
{
  const rutas = new Map(leerCsv('routes.txt').map((r) => [r.route_id, limpiar(r.route_short_name)]));
  const viaje = new Map(leerCsv('trips.txt').map((t) => [t.trip_id, t]));
  const paradasDeViaje = new Map();
  for (const st of leerCsv('stop_times.txt')) {
    (paradasDeViaje.get(st.trip_id) ?? paradasDeViaje.set(st.trip_id, []).get(st.trip_id)).push([Number(st.stop_sequence), Number(st.stop_id)]);
  }
  const votos = new Map(); // «línea|paradas» → { '0': n, '1': n }
  for (const [tripId, lista] of paradasDeViaje) {
    const t = viaje.get(tripId);
    if (!t || t.direction_id === '') continue;
    lista.sort((a, b) => a[0] - b[0]);
    const clave = `${rutas.get(t.route_id)}|${lista.map((x) => x[1]).join(',')}`;
    const v = votos.get(clave) ?? votos.set(clave, {}).get(clave);
    v[t.direction_id] = (v[t.direction_id] ?? 0) + 1;
  }
  h.sentidos = h.patrones.map((p) => {
    const v = votos.get(`${p.l}|${p.p.map((i) => h.paradas[i][0]).join(',')}`);
    if (!v) return null;
    return Number(Object.entries(v).sort((a, b) => b[1] - a[1])[0][0]);
  });
  const sin = h.sentidos.filter((s) => s === null).length;
  console.log(`Coruña: sentido conocido en ${h.sentidos.length - sin} de ${h.sentidos.length} recorridos`);
}

// ---------- 3) Destinos legibles ----------
// Rótulo del GTFS → nombre normal. Lo que no esté aquí se deja como viene.
const DESTINOS = {
  'A. Lago': 'Abente y Lago', 'A.Lago': 'Abente y Lago', 'Abente Lago': 'Abente y Lago',
  'Pab.Iglesias': 'Pablo Iglesias', 'P.Iglesias': 'Pablo Iglesias',
  'Las Lagoa': 'As Lagoas', Marineda: 'Marineda', Materno: 'CHUAC-Materno', Rosales: 'Os Rosales',
  'C.Escolar': 'Cidade Escolar', 'Hércules': 'Av. de Hércules', Pasaxe: 'A Pasaxe', Castros: 'Os Castros',
  'P.Pontevedra': 'Praza de Pontevedra', 'P.Ponteved': 'Praza de Pontevedra', Pontevedra: 'Praza de Pontevedra',
  'P.Ponte': 'Praza de Pontevedra', 'J. Vega': 'Juana de Vega', 'Urb.Mesoiro': 'Novo Mesoiro',
  'Urb.Breogán': 'Breogán', 'Franc.Sánchez': 'Francisco Sánchez', Vallesur: 'Valle Sur', Jubias: 'As Xubias',
  Durmideira: 'Durmideiras', 'S.P.Visma': 'San Pedro de Visma', Visma: 'San Pedro de Visma',
  'B.Flores': 'Barrio das Flores', 'E.Coruña': 'Espacio Coruña', 'S.Andres': 'San Andrés',
  'P.Picasso': 'Pablo Picasso', UDC: 'Campus UDC',
};
for (const p of h.patrones) {
  if (p.d === 'Servicio Nocturno') p.d = h.paradas[p.p[p.p.length - 1]][1]; // búho: hacia su última parada
  else p.d = DESTINOS[p.d] ?? p.d;
}

// ---------- 4) Fechas desde ayer y servicios agrupados ----------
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

// Destino legible de cada recorrido según su línea y su última parada (para el tiempo real).
// Solo con el catálogo (modo «datos para dentro de la app»); el robot no lo necesita.
const destinos = {};
for (const p of h.patrones) destinos[`${p.l}|${h.paradas[p.p[p.p.length - 1]][0]}`] ??= p.d;
if (rutaCatalogo) writeFileSync(
  join(salida, 'coruna-destinos.ts'),
  '// GENERADO por scripts/coruna/datos-coruna.mjs: «línea|última parada» → destino legible (el de los horarios).\n' +
    `export const DESTINOS_CORUNA: Record<string, string> = ${JSON.stringify(destinos, null, 1)};\n`,
);

const jsonH = JSON.stringify(h);
writeFileSync(join(salida, 'horarios.json'), jsonH);
writeFileSync(join(salida, 'formas.json'), JSON.stringify(formas));
console.log(
  `Coruña: horarios ${(tamAntes / 1e6).toFixed(2)} → ${(jsonH.length / 1e6).toFixed(2)} MB · ` +
    `${diasDe.size} servicios → ${grupoDeClave.size} grupos · ${fechas.length} fechas (${fechas[0]}–${fechas.at(-1)}) · ` +
    `${quitados} viajes solo de fechas pasadas quitados`,
);

// ---------- 5) Paradas y colores para dentro de la app ----------
if (rutaCatalogo) {
  const cat = JSON.parse(readFileSync(rutaCatalogo, 'utf8')).iTranvias.actualizacion;
  const lineasDeParada = new Map();
  for (const p of h.patrones) {
    if (!p.v.length) continue;
    for (const i of p.p) {
      const id = h.paradas[i][0];
      (lineasDeParada.get(id) ?? lineasDeParada.set(id, new Set()).get(id)).add(p.l);
    }
  }
  const orden = (a, b) => (parseInt(a) || 999) - (parseInt(b) || 999) || a.localeCompare(b);
  const paradas = h.paradas
    .map(([id, nombre, lat, lon]) => ({ id, nombre, lat, lon, lineas: [...(lineasDeParada.get(id) ?? [])].sort(orden) }))
    // Las que hoy no tienen ningún bus no se enseñan (siguen en horarios.json).
    .filter((p) => p.lineas.length)
    .sort((a, b) => a.id - b.id);
  writeFileSync(join(salida, 'paradas.json'), JSON.stringify(paradas));
  const colores = {};
  for (const l of cat.lineas) if (!(l.lin_comer in colores)) colores[l.lin_comer] = `#${String(l.color).toUpperCase()}`;
  writeFileSync(join(salida, 'lineas.json'), JSON.stringify(colores, null, 1));
  console.log(`Coruña: paradas.json ${paradas.length} paradas · lineas.json ${Object.keys(colores).length} colores`);
}
