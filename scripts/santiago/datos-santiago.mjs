// SOLO SANTIAGO. Prepara los datos del bus urbano de Santiago (STELA) con el MISMO compilador que
// Vigo (sin tocarlo) y después los adapta para que convivan con los de Vigo dentro de la app.
//
// Uso:  node scripts/santiago/datos-santiago.mjs <carpeta GTFS> <carpeta salida>
//
// Fuente: Concello de Santiago de Compostela, STELA (CC BY-SA 4.0), GTFS de
// https://buses-compostela.github.io/gtfs.zip (compilación no oficial hasta que el Concello publique la suya).
//
// Escribe:
//   horarios.json, formas.json  → mismo formato que Vigo. horarios.json lleva además `viajes`:
//                                 trip_id del GTFS → [patrón, fila] (para cruzarlo con el tiempo real)
//   paradas.json, lineas.json   → paradas y colores para dentro de la app
//
// Cambios sobre lo compilado (ver src/santiago/ids.ts, tienen que ir a la par):
//   · nº de parada + 1.000.000 (la 641 de Santiago no es la 641 de Vigo)
//   · nombre de línea + un carácter invisible (la C1 de Santiago no es la C1 de Vigo)

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASE_PARADA = 1_000_000;
const MARCA_LINEA = '\u200B';

const [gtfs, salida] = process.argv.slice(2);
if (!gtfs || !salida) {
  console.error('Uso: node scripts/santiago/datos-santiago.mjs <carpeta GTFS> <carpeta salida>');
  process.exit(1);
}
const aqui = dirname(fileURLToPath(import.meta.url));
const compilador = process.env.COMPILADOR ?? resolve(aqui, '../compilar-gtfs.mjs');
mkdirSync(salida, { recursive: true });

const tmp = mkdtempSync(join(tmpdir(), 'santiago-'));
let h, formas;
try {
  execFileSync(process.execPath, [compilador, gtfs, join(tmp, 'horarios.json')], { stdio: ['ignore', 'ignore', 'inherit'] });
  h = JSON.parse(readFileSync(join(tmp, 'horarios.json'), 'utf8'));
  formas = JSON.parse(readFileSync(join(tmp, 'formas.json'), 'utf8'));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

function leerCsv(nombre) {
  const texto = readFileSync(join(gtfs, nombre), 'utf8').replace(/^\uFEFF/, '');
  const filas = texto.split(/\r?\n/).filter(Boolean).map((l) => {
    const campos = [];
    for (const m of l.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)) campos.push((m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2] ?? '').trim());
    return campos;
  });
  const cab = filas.shift();
  return filas.map((f) => Object.fromEntries(cab.map((k, i) => [k, f[i] ?? ''])));
}
const limpiar = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const segundos = (x) => x.split(':').map(Number).reduce((a, b) => a * 60 + b, 0);

// ---------- Viajes: trip_id → [patrón, fila] ----------
const stops = leerCsv('stops.txt');
const idx = new Map(stops.map((s, i) => [s.stop_id, i])); // mismo orden que el compilador
const rutas = leerCsv('routes.txt');
const linea = new Map(rutas.map((r) => [r.route_id, limpiar(r.route_short_name)]));
const tiempos = new Map();
for (const st of leerCsv('stop_times.txt')) {
  (tiempos.get(st.trip_id) ?? tiempos.set(st.trip_id, []).get(st.trip_id)).push([Number(st.stop_sequence), idx.get(st.stop_id), segundos(st.departure_time || st.arrival_time)]);
}
const patronDe = new Map(h.patrones.map((p, i) => [`${p.l}|${p.d}|${p.p.join(',')}`, i]));
const viajes = {};
let sin = 0;
for (const t of leerCsv('trips.txt')) {
  const ts = (tiempos.get(t.trip_id) ?? []).sort((a, b) => a[0] - b[0]);
  if (ts.length < 2) continue;
  if (ts.some((x, i) => x[0] !== i + 1)) throw new Error(`${t.trip_id}: las paradas no van numeradas 1, 2, 3…`);
  const p = patronDe.get(`${linea.get(t.route_id)}|${limpiar(t.trip_headsign)}|${ts.map((x) => x[1]).join(',')}`);
  const horas = ts.map((x) => x[2]);
  // Vale cualquier fila con las mismas horas (el día lo pone el tiempo real).
  const fila = p === undefined ? -1 : h.patrones[p].v.findIndex((v) => {
    let hora = v[1];
    return hora === horas[0] && v.slice(2).every((d, i) => (hora += d) === horas[i + 1]);
  });
  if (fila < 0) sin++;
  else viajes[t.trip_id] = [p, fila];
}
if (sin) throw new Error(`${sin} viajes del GTFS sin su sitio en los horarios compilados`);

// ---------- Números de parada y nombres de línea ----------
for (const p of h.paradas) p[0] += BASE_PARADA;
// La fuente escribe las líneas unas veces «L1» y otras «1» (lo cambió el 23-12-2026). En la app son
// SIEMPRE «L1»: de ese nombre dependen los colores y el orden.
const nombreLinea = (l) => (/^\d+$/.test(l) ? `L${l}` : l);
// Rótulos escritos de dos formas («OS Tilos» / «Os Tilos»): si no, saldrían como dos sentidos distintos.
const DESTINOS = {
  'OS Tilos': 'Os Tilos', 'Rocha vella': 'Rocha Vella', 'hospital Provincial': 'Hospital Provincial',
  'Hórreo ( Estación Intermodal )': 'Hórreo (Estación Intermodal)', 'C. Vilares': 'Camiño dos Vilares',
};
for (const p of h.patrones) {
  p.l = nombreLinea(p.l) + MARCA_LINEA;
  p.d = DESTINOS[p.d] ?? p.d;
}
// Los nombres de línea vienen cortados a 50 letras («… - Hórreo ( Estación»): se quita el trozo roto.
const NOMBRES = {
  L2: 'Aeroporto - Palacio Congresos - Hórreo',
  '5A': 'Sta. Cristina de Fecha - Lamascal - Vrins - Pardaces',
  L10: 'Sigüeiro - Calle Edison - Calle Senra - Puerto de Conxo',
};
h.nombresLineas = Object.fromEntries(
  Object.entries(h.nombresLineas).map(([l, n]) => [nombreLinea(l) + MARCA_LINEA, NOMBRES[nombreLinea(l)] ?? n.replace(/\s*-\s*$/, '')]),
);
h.viajes = viajes;

writeFileSync(join(salida, 'horarios.json'), JSON.stringify(h));
writeFileSync(join(salida, 'formas.json'), JSON.stringify(formas));

// ---------- Paradas y colores para dentro de la app ----------
const lineasDeParada = new Map();
for (const p of h.patrones) for (const i of p.p) (lineasDeParada.get(i) ?? lineasDeParada.set(i, new Set()).get(i)).add(p.l);
const clave = (l) => (/^L/.test(l) ? 0 : /^C/.test(l) ? 100 : 200) + (parseInt(l.replace(/\D/g, '')) || 0);
const orden = (a, b) => clave(a) - clave(b);
const paradas = h.paradas
  .map(([id, nombre, lat, lon], i) => ({ id, nombre, lat, lon, lineas: [...(lineasDeParada.get(i) ?? [])].sort(orden) }))
  .filter((p) => p.lineas.length)
  .sort((a, b) => a.id - b.id);
writeFileSync(join(salida, 'paradas.json'), JSON.stringify(paradas));
writeFileSync(join(salida, 'lineas.json'), JSON.stringify(Object.fromEntries(rutas.map((r) => [nombreLinea(limpiar(r.route_short_name)) + MARCA_LINEA, `#${r.route_color}`])), null, 1));

const fechas = Object.keys(h.fechas).sort();
console.log(
  `Santiago: ${paradas.length} paradas con bus · ${rutas.length} líneas · ${h.patrones.length} recorridos · ` +
    `${Object.keys(viajes).length} viajes · ${formas.formas.filter(Boolean).length} trazados · ${fechas[0]}–${fechas.at(-1)}`,
);
