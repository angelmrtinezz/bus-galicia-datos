// Nocturnos especiales de Nochebuena y Nochevieja (C1, N1 y N4).
//
// Uso: node scripts/especiales/nocturnos.mjs <carpeta con horarios.json y formas.json>
// Va justo después de compilar-gtfs.mjs.
//
// El GTFS del Concello pone el servicio de la noche del 24 al 25 (y del 31 al 1) a las 00:30-07:30 del
// MISMO día 24 (o 31), o sea, una noche antes de cuando circula. Aquí:
//  · si hay tabla oficial en respaldo/noches/<fecha>.json, se pone esa (sacada del PDF de Vitrasa);
//  · si no, los mismos viajes del GTFS se pasan a la noche buena (+24 h).
// Si el Concello lo corrige (horas 24:30-31:30), no hay nada que mover y manda el GTFS, salvo que haya
// tabla oficial. Si algo falla no se escribe nada: los horarios se quedan como venían.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DIA = 86400;
const LINEAS = new Set(['C1', 'N1', 'N4']);
const iguales = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export function corregirNocturnos(h, formas, tablas = {}) {
  const informe = [];
  const porServicio = new Map(); // servicio → [línea, salida]
  for (const p of h.patrones) for (const v of p.v) (porServicio.get(v[0]) ?? porServicio.set(v[0], []).get(v[0])).push([p.l, v[1]]);
  let siguiente = Math.max(-1, ...Object.values(h.fechas).flat(), ...porServicio.keys()) + 1;
  // Servicio solo de nocturnos, con la primera salida de madrugada (los normales de la C1 duran todo el día).
  const nocturno = (desfase) => (s) => {
    const vs = porServicio.get(s) ?? [];
    const horas = vs.map((v) => v[1] - desfase);
    return vs.length > 0 && vs.every((v) => LINEAS.has(v[0])) && Math.min(...horas) >= 0 && Math.min(...horas) < 4 * 3600 && Math.max(...horas) < 9 * 3600;
  };
  for (const f of Object.keys(h.fechas).filter((x) => /(1224|1231)$/.test(x)).sort()) {
    const mal = h.fechas[f].filter(nocturno(0));
    const tabla = tablas[f];
    if (tabla) {
      const idx = new Map(h.paradas.map((p, i) => [p[0], i]));
      const listas = tabla.patrones.map((t) => t.paradas.map((n) => idx.get(n)));
      if (listas.flat().includes(undefined)) throw new Error(`${f}: falta alguna parada de la tabla oficial`);
      const s = siguiente++;
      tabla.patrones.forEach((t, k) => {
        const filas = t.viajes.map((v) => [s, ...v]);
        const igual = h.patrones.find((p) => p.l === t.l && p.d === t.d && iguales(p.p, listas[k]) && !p.nb && !p.ns);
        if (igual) igual.v = [...igual.v, ...filas].sort((a, b) => a[1] - b[1]);
        else {
          h.patrones.push({ l: t.l, d: t.d, p: listas[k], v: filas });
          formas.formas.push(t.forma);
        }
      });
      h.fechas[f] = [...h.fechas[f].filter((x) => !mal.includes(x) && !nocturno(DIA)(x)), s];
      informe.push(`${f}: nocturnos puestos con la tabla oficial (${tabla.patrones.reduce((n, t) => n + t.viajes.length, 0)} viajes).`);
    } else if (mal.length) {
      const nuevos = new Map(mal.map((s) => [s, siguiente++]));
      for (const p of h.patrones) {
        const filas = p.v.filter((v) => nuevos.has(v[0])).map((v) => [nuevos.get(v[0]), v[1] + DIA, ...v.slice(2)]);
        if (filas.length) p.v = [...p.v, ...filas].sort((a, b) => a[1] - b[1]);
      }
      h.fechas[f] = h.fechas[f].map((s) => nuevos.get(s) ?? s);
      informe.push(`${f}: ${mal.length} servicios nocturnos pasados a la noche siguiente.`);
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

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/especiales/nocturnos.mjs')) {
  const carpeta = process.argv[2];
  const leer = (n) => JSON.parse(readFileSync(join(carpeta, n), 'utf8'));
  const [h, formas] = [leer('horarios.json'), leer('formas.json')];
  const tablas = {};
  for (const f of Object.keys(h.fechas)) {
    const ruta = `respaldo/noches/${f}.json`;
    if (existsSync(ruta)) tablas[f] = JSON.parse(readFileSync(ruta, 'utf8'));
  }
  const informe = corregirNocturnos(h, formas, tablas);
  if (informe.length) {
    writeFileSync(join(carpeta, 'horarios.json'), JSON.stringify(h));
    writeFileSync(join(carpeta, 'formas.json'), JSON.stringify(formas));
  }
  console.log(informe.join('\n') || 'Sin nocturnos especiales que corregir.');
}
