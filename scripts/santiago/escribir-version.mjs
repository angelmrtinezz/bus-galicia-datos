// SOLO SANTIAGO. Escribe datos/santiago/version.json y comprueba que los horarios son válidos.
// (Como scripts/escribir-version.mjs de Vigo, que no se toca, con los números de Santiago.)
// Uso: node scripts/santiago/escribir-version.mjs <sha256 del GTFS>
import { readFileSync, statSync, writeFileSync } from 'node:fs';

const CARPETA = 'datos/santiago';
const hashGtfs = process.argv[2] ?? '';
const horarios = JSON.parse(readFileSync(`${CARPETA}/horarios.json`, 'utf8'));
const formas = JSON.parse(readFileSync(`${CARPETA}/formas.json`, 'utf8'));

const fechas = Object.keys(horarios.fechas).sort();
const hoy = new Date().toISOString().slice(0, 10).replace(/-/g, '');

// Si algo no cuadra, el robot falla y NO publica (la app sigue con los anteriores).
const errores = [];
if (Object.keys(horarios.viajes ?? {}).length < 1000) errores.push('faltan los viajes para el tiempo real');
if (horarios.paradas.length < 300) errores.push(`muy pocas paradas (${horarios.paradas.length})`);
if (horarios.patrones.length < 30) errores.push(`muy pocos recorridos (${horarios.patrones.length})`);
// La app solo conoce los colores de estos nombres (L1…, C1…, 1A…). Si la fuente los cambia, no se publica.
const raras = [...new Set(horarios.patrones.map((p) => p.l.replace('\u200B', '')))].filter((l) => !/^([LC]\d+|\d+A)$/.test(l));
if (raras.length) errores.push(`líneas con un nombre desconocido: ${raras.join(', ')}`);
if (!fechas.length) errores.push('no hay fechas de servicio');
if (fechas.length && fechas[fechas.length - 1] < hoy) errores.push(`los horarios ya han caducado (hasta ${fechas.at(-1)})`);
if (formas.generado !== horarios.generado) errores.push('horarios y trazados no son de la misma compilación');
if (formas.formas.length !== horarios.patrones.length) errores.push('número de trazados distinto al de recorridos');
if (errores.length) {
  console.error('Horarios de Santiago NO válidos:\n - ' + errores.join('\n - '));
  process.exit(1);
}

const version = {
  formato: 1,
  generado: horarios.generado,
  hashGtfs,
  desvios: 0,
  desde: fechas[0],
  hasta: fechas[fechas.length - 1],
  reservaDesde: horarios.reserva?.[0] ?? null,
  archivos: {
    horarios: { nombre: 'horarios.json', bytes: statSync(`${CARPETA}/horarios.json`).size },
    formas: { nombre: 'formas.json', bytes: statSync(`${CARPETA}/formas.json`).size },
  },
  fuente: 'Concello de Santiago de Compostela, STELA (CC BY-SA 4.0) · GTFS de buses-compostela.github.io, adaptado',
};
writeFileSync(`${CARPETA}/version.json`, JSON.stringify(version, null, 2) + '\n');
console.log(`santiago/version.json: ${version.desde} → ${version.hasta} · generado ${version.generado}`);
