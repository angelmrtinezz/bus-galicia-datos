// Pruebas de completar.mjs sin red:  node scripts/sentidos/probar.mjs <carpeta compilada SIN completar>
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { completar } from './completar.mjs';

const carpeta = process.argv[2];
const leer = (n) => JSON.parse(readFileSync(join(carpeta, n), 'utf8'));
const r = JSON.parse(readFileSync('respaldo/5A-travesia-de-vigo.json', 'utf8'));
const viajes = (h, f, d = r.destino) => h.patrones.filter((p) => p.l === r.linea && p.d === d).reduce((n, p) => n + p.v.filter((v) => h.fechas[f].includes(v[0])).length, 0);
const base = leer('horarios.json');
const falta = Object.keys(base.fechas).filter((f) => !viajes(base, f) && viajes(base, f, r.contrario));
assert(falta.length, 'este GTFS ya no tiene el fallo: nada que probar');

// 1. Recupera los días que faltan y no toca ninguna otra línea.
const h = leer('horarios.json'), fo = leer('formas.json');
completar(h, fo, r);
const otras = (x) => JSON.stringify(x.patrones.filter((p) => p.l !== r.linea));
assert.equal(otras(h), otras(base));
assert.equal(fo.formas.length, h.patrones.length);
assert(falta.some((f) => viajes(h, f) >= 20));
for (const f of Object.keys(base.fechas)) if (!falta.includes(f)) assert.deepEqual(h.fechas[f], base.fechas[f]);

// 2. Con el GTFS ya arreglado (lo de antes hace de GTFS bueno): no toca NADA.
const antes = JSON.stringify(h);
const arreglado = structuredClone(h);
const especiales = falta.filter((f) => !viajes(h, f));
for (const f of especiales) delete arreglado.fechas[f];
const a1 = JSON.stringify(arreglado);
const inf = completar(arreglado, structuredClone(fo), r);
assert.equal(JSON.stringify(arreglado), a1);
assert.match(inf.join(), /ya no hace falta/);
assert.equal(antes, JSON.stringify(h));

// 3. Arreglado con OTRO rótulo: lo reconoce por las paradas y tampoco duplica.
const rotulo = structuredClone(JSON.parse(a1));
for (const p of rotulo.patrones) if (p.l === r.linea && p.d === r.destino) p.d = 'TRAVESÍA DE VIGO';
const a2 = JSON.stringify(rotulo);
completar(rotulo, structuredClone(fo), r);
assert.equal(JSON.stringify(rotulo), a2);

// 4. Arreglado solo un día: ese día manda el GTFS; los demás se siguen recuperando.
const dia = falta.find((f) => viajes(h, f) >= 20);
const medio = leer('horarios.json');
const p0 = medio.patrones.find((p) => p.l === r.linea && p.d === r.destino);
p0.v.push([999, ...r.dias.laborable.viajes[0]]);
medio.fechas[dia] = [...medio.fechas[dia], 999];
completar(medio, leer('formas.json'), r);
assert.equal(viajes(medio, dia), 1);

// 5. Si cambia el horario del sentido contrario, el respaldo ya no vale: no se usa.
const cambio = leer('horarios.json');
for (const p of cambio.patrones) if (p.l === r.linea && p.d === r.contrario) for (const v of p.v) v[1] += 300;
completar(cambio, leer('formas.json'), r);
for (const f of falta) assert.equal(viajes(cambio, f), 0);

console.log('Sentidos: las 5 pruebas pasan.');
