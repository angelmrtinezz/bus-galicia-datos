// Días enteros que el GTFS del Concello trae mal: se ponen los de respaldo/dias/*.json.
//
// Uso: node scripts/especiales/dias.mjs <carpeta con horarios.json y formas.json>
// Va después de nocturnos.mjs y antes de completar sentidos y desvíos.
//
// El GTFS del 28-12-2026 traía el 1 de enero con los buses de laborable y de festivo a la vez (2.172
// viajes desde las 5:00, cuando el servicio empieza a las 10:00) y los sábados casi vacíos (23 viajes).
// Cada respaldo dice cuándo actúa:
//  · fecha + primeraSalidaMin: ese día, si el GTFS pone algún bus antes de esa hora;
//  · diaSemana + minViajes: ese día de la semana (0 = domingo), si el GTFS trae menos viajes.
// Si el Concello lo corrige, manda el GTFS. Si algo falla no se escribe nada.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const iguales = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const diaSemana = (f) => new Date(`${f.slice(0, 4)}-${f.slice(4, 6)}-${f.slice(6, 8)}T12:00:00Z`).getUTCDay();

export function ponerDias(h, formas, respaldos) {
  const informe = [];
  let siguiente = Math.max(-1, ...Object.values(h.fechas).flat(), ...h.patrones.flatMap((p) => p.v.map((v) => v[0]))) + 1;
  const idx = new Map(h.paradas.map((p, i) => [p[0], i]));
  // Los de una fecha concreta mandan sobre los de día de la semana.
  const orden = [...respaldos].sort((a, b) => (b.fecha ? 1 : 0) - (a.fecha ? 1 : 0));
  const hechos = new Set();
  for (const r of orden) {
    const malos = Object.keys(h.fechas).filter((f) => {
      if (hechos.has(f) || (r.fecha ? f !== r.fecha : diaSemana(f) !== r.diaSemana)) return false;
      const s = new Set(h.fechas[f]);
      let n = 0;
      let primera = Infinity;
      for (const p of h.patrones) for (const v of p.v) if (s.has(v[0])) { n++; primera = Math.min(primera, v[1]); }
      return r.fecha ? n === 0 || primera < r.primeraSalidaMin : n < r.minViajes;
    });
    if (!malos.length) continue;
    const listas = r.patrones.map((t) => t.paradas.map((n) => idx.get(n)));
    if (listas.flat().includes(undefined)) throw new Error(`${r.nombre}: falta alguna parada del respaldo`);
    const s = siguiente++;
    r.patrones.forEach((t, k) => {
      const filas = t.viajes.map((v) => [s, ...v]);
      const extra = { ...(t.nb ? { nb: t.nb } : {}), ...(t.ns ? { ns: t.ns } : {}) };
      const igual = h.patrones.find((p) => p.l === t.l && p.d === t.d && iguales(p.p, listas[k]) && JSON.stringify([p.nb, p.ns]) === JSON.stringify([extra.nb, extra.ns]));
      if (igual) igual.v = [...igual.v, ...filas].sort((a, b) => a[1] - b[1]);
      else {
        h.patrones.push({ l: t.l, d: t.d, ...extra, p: listas[k], v: filas });
        formas.formas.push(t.forma);
      }
    });
    for (const f of malos) {
      h.fechas[f] = [s];
      hechos.add(f);
      informe.push(`${f}: el GTFS lo trae mal; puesto el respaldo «${r.nombre}» (${r.patrones.reduce((n, t) => n + t.viajes.length, 0)} viajes).`);
    }
  }
  // Fuera los viajes que ya no usa ningún día.
  const usados = new Set(Object.values(h.fechas).flat());
  for (const p of h.patrones) p.v = p.v.filter((v) => usados.has(v[0]));
  const quedan = h.patrones.map((p) => p.v.length > 0);
  h.patrones = h.patrones.filter((_, i) => quedan[i]);
  formas.formas = formas.formas.filter((_, i) => quedan[i]);
  if (h.patrones.length !== formas.formas.length) throw new Error('trazados y recorridos no cuadran');
  return informe;
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/especiales/dias.mjs')) {
  const carpeta = process.argv[2];
  const leer = (n) => JSON.parse(readFileSync(join(carpeta, n), 'utf8'));
  const [h, formas] = [leer('horarios.json'), leer('formas.json')];
  const DIR = 'respaldo/dias';
  const respaldos = existsSync(DIR) ? readdirSync(DIR).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(readFileSync(join(DIR, n), 'utf8'))) : [];
  const informe = ponerDias(h, formas, respaldos);
  if (informe.length) {
    writeFileSync(join(carpeta, 'horarios.json'), JSON.stringify(h));
    writeFileSync(join(carpeta, 'formas.json'), JSON.stringify(formas));
  }
  console.log(informe.join('\n') || 'Ningún día que sustituir.');
}
