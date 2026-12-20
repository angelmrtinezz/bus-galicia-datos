// INTERURBANOS DE GALICIA. Revisa los trazados del mapa de una zona con el MISMO control que los
// interurbanos del área de Vigo (scripts/interurbanos/revisar-trazados.mjs, que no se toca), pero con
// límites en PROPORCIÓN al tamaño de la zona.
//
// Por qué: en el área de Vigo casi todo da 0, pero en el resto de Galicia hay carreteras rectas de
// verdad (la Terra Chá, la Limia, la Costa da Morte) que, simplificadas, quedan como un tramo recto de
// 2-5 km y el control de Vigo las cuenta como «salto recto». Y algún viaje de la Xunta sin trazado
// (la app une sus paradas en recta). Esto sirve para parar el robot si algo se rompe DE VERDAD
// (muchos recorridos mal de golpe), no por unos pocos casos así.
//
// Con los datos del 04-12-2026, lo peor por zona: saltos rectos 2,1 % (Lugo), vueltas 0,45 % (Ourense),
// sin trazado 0,28 % (A Coruña). Los límites dejan margen sobre eso.
//
// Uso: node scripts/galicia/revisar-trazados.mjs <carpeta de la zona>  → código 1 si hay fallos.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { revisarTrazados } from '../interurbanos/revisar-trazados.mjs';

/** Máximo, en tanto por uno de los recorridos de la zona. */
const PROPORCION = { sinTrazado: 0.01, paradasFuera: 0.01, saltosRectos: 0.04, vueltas: 0.01 };

const carpeta = process.argv[2];
if (!carpeta) {
  console.error('Uso: node scripts/galicia/revisar-trazados.mjs <carpeta de la zona>');
  process.exit(1);
}
const leer = (n) => JSON.parse(readFileSync(join(carpeta, n), 'utf8'));
const h = leer('horarios.json');
let lineas = {};
try {
  lineas = leer('lineas.json');
} catch {}
const r = revisarTrazados(h, leer('formas.json'), lineas);
const n = h.patrones.length;
const maximos = Object.fromEntries(Object.entries(PROPORCION).map(([k, p]) => [k, Math.max(3, Math.floor(n * p))]));
const misma = r.ejemplos[0] === 'horarios y trazados no son de la misma compilación';
const ok = !misma && Object.keys(maximos).every((k) => r.cuenta[k] <= maximos[k]);
console.log(
  `Trazados de ${carpeta}: ${ok ? 'BIEN' : 'MAL'} · ${n} recorridos · ` +
    Object.entries(r.cuenta).map(([k, v]) => `${k} ${v} (máx. ${maximos[k]})`).join(' · '),
);
if (!ok) {
  for (const e of r.ejemplos) console.log('  · ' + e);
  console.error('Los trazados de esta zona NO están bien: no se publica.');
  process.exit(1);
}
