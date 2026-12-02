// SOLO CORUÑA. Escribe datos/coruna/version.json y comprueba que los horarios son válidos.
// (Como scripts/escribir-version.mjs de Vigo, que no se toca, con los números de Coruña.)
// Uso: node scripts/coruna/escribir-version.mjs <sha256 del GTFS>
import { readFileSync, statSync, writeFileSync } from 'node:fs';

const CARPETA = 'datos/coruna';
const hashGtfs = process.argv[2] ?? '';
const horarios = JSON.parse(readFileSync(`${CARPETA}/horarios.json`, 'utf8'));
const formas = JSON.parse(readFileSync(`${CARPETA}/formas.json`, 'utf8'));

const fechas = Object.keys(horarios.fechas).sort();
const hoy = new Date().toISOString().slice(0, 10).replace(/-/g, '');

// Si algo no cuadra, el robot falla y NO publica (la app sigue con los anteriores).
const errores = [];
if (horarios.paradas.length < 300) errores.push(`muy pocas paradas (${horarios.paradas.length})`);
if (horarios.patrones.length < 30) errores.push(`muy pocos recorridos (${horarios.patrones.length})`);
if (!fechas.length) errores.push('no hay fechas de servicio');
if (fechas.length && fechas[fechas.length - 1] < hoy) errores.push(`los horarios ya han caducado (hasta ${fechas.at(-1)})`);
if (formas.generado !== horarios.generado) errores.push('horarios y trazados no son de la misma compilación');
if (formas.formas.length !== horarios.patrones.length) errores.push('número de trazados distinto al de recorridos');
if (errores.length) {
  console.error('Horarios de Coruña NO válidos:\n - ' + errores.join('\n - '));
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
  fuente: 'GTFS de Tranvías · Concello da Coruña, datos abiertos (CC BY 4.0)',
};
writeFileSync(`${CARPETA}/version.json`, JSON.stringify(version, null, 2) + '\n');
console.log(`coruna/version.json: ${version.desde} → ${version.hasta} · generado ${version.generado}`);
