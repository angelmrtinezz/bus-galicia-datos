// SOLO INTERURBANOS. Revisa que los trazados del mapa están bien dibujados.
//
// Lo usan:
//  · el robot (actualizar-interurbanos.yml), ANTES de publicar: si falla, no publica y la app sigue
//    con los datos buenos que tiene;
//  · el vigilante de interurbanos (scripts/vigilante/revisar-interurbanos.mjs), sobre lo publicado.
//
// Uso: node scripts/interurbanos/revisar-trazados.mjs <carpeta con horarios.json y formas.json>
//      → código de salida 1 si hay fallos.
//
// Qué se mira (por cada recorrido y cada par de paradas seguidas):
//  · recorridos sin trazado;
//  · paradas que no caen en su trazado (-1: la app une ese trozo en línea recta);
//  · saltos rectos largos (> 2 km sin ningún punto en medio: «cruzar la ría en recta»);
//  · vueltas sin sentido entre dos paradas (el trazado mide más de 4 veces la distancia + 3 km).
// Con los datos buenos del 08-12-2026 todo esto da 0 (salvo 1 salto recto de una escolar).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Límites: por encima, FALLO. No bajarlos ni subirlos para que algo «pase». */
export const LIMITES = {
  sinTrazado: 0, // recorridos sin trazado
  paradasFuera: 3, // paradas a más de 500 m de su trazado
  saltosRectos: 3, // tramos de más de 2 km en recta
  vueltas: 3, // vueltas sin sentido
};

const R = 6371000;
const rad = Math.PI / 180;
const dist = (a, b) => R * Math.hypot((b[0] - a[0]) * rad, (b[1] - a[1]) * rad * Math.cos(a[0] * rad));

/** Devuelve { cuenta: {…}, ejemplos: [texto], ok }. */
export function revisarTrazados(h, f, lineas = {}) {
  const cuenta = { sinTrazado: 0, paradasFuera: 0, saltosRectos: 0, vueltas: 0 };
  const ejemplos = [];
  const nota = (tipo, p, texto) => {
    cuenta[tipo]++;
    if (ejemplos.length < 15) ejemplos.push(`${lineas[p.l]?.nombre ?? p.l} (${p.l}) → ${p.d}: ${texto}`);
  };
  if (!f || f.generado !== h.generado || f.formas.length !== h.patrones.length) {
    return { cuenta, ejemplos: ['horarios y trazados no son de la misma compilación'], ok: false };
  }
  const P = (s) => [h.paradas[s][2], h.paradas[s][3]];
  const nombre = (s) => h.paradas[s][1];
  h.patrones.forEach((p, n) => {
    const fo = f.formas[n];
    if (!fo || !fo.c?.length || fo.i?.length !== p.p.length) return nota('sinTrazado', p, 'sin trazado');
    const c = [];
    let la = 0, lo = 0;
    for (let k = 0; k < fo.c.length; k += 2) {
      la += fo.c[k];
      lo += fo.c[k + 1];
      c.push([la / 1e5, lo / 1e5]);
    }
    fo.i.forEach((x, j) => { if (x < 0 || x >= c.length) nota('paradasFuera', p, `la parada ${nombre(p.p[j])} no cae en el trazado`); });
    for (let k = 0; k + 1 < p.p.length; k++) {
      const ia = fo.i[k], ib = fo.i[k + 1];
      if (ia < 0 || ib < 0 || ib < ia) continue;
      const d = dist(P(p.p[k]), P(p.p[k + 1]));
      let largo = 0, mayor = 0;
      for (let q = ia; q < ib; q++) {
        const s = dist(c[q], c[q + 1]);
        largo += s;
        if (s > mayor) mayor = s;
      }
      if (mayor > 2000 && ib - ia <= 2) nota('saltosRectos', p, `en recta ${(mayor / 1000).toFixed(1)} km entre ${nombre(p.p[k])} y ${nombre(p.p[k + 1])}`);
      if (largo > 4 * d + 3000) nota('vueltas', p, `vuelta de ${(largo / 1000).toFixed(1)} km entre ${nombre(p.p[k])} y ${nombre(p.p[k + 1])} (están a ${(d / 1000).toFixed(1)} km)`);
    }
  });
  const ok = Object.keys(LIMITES).every((k) => cuenta[k] <= LIMITES[k]);
  return { cuenta, ejemplos, ok };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const carpeta = process.argv[2] ?? 'datos/interurbanos';
  const leer = (n) => JSON.parse(readFileSync(join(carpeta, n), 'utf8'));
  let lineas = {};
  try { lineas = leer('lineas.json'); } catch {}
  const r = revisarTrazados(leer('horarios.json'), leer('formas.json'), lineas);
  console.log(`Trazados de interurbanos: ${r.ok ? 'BIEN' : 'MAL'} · ` + Object.entries(r.cuenta).map(([k, v]) => `${k} ${v} (máx. ${LIMITES[k]})`).join(' · '));
  for (const e of r.ejemplos) console.log('  · ' + e);
  if (!r.ok) {
    console.error('Los trazados de interurbanos NO están bien: no se publica.');
    process.exit(1);
  }
}
