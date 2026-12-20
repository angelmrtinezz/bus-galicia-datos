// INTERURBANOS DE GALICIA. Comprueba cada zona y escribe:
//   <carpeta>/<zona>/version.json  (como el de interurbanos, por zona)
//   <carpeta>/zonas.json           (índice para la app: zonas, centro, concellos y versión de cada una)
// Si alguna zona no es válida, sale con error y el robot NO publica nada (la app sigue con lo que tiene).
//
// Uso: node scripts/galicia/escribir-version.mjs <carpeta, p. ej. datos/galicia> <sha256 del GTFS>
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [carpeta = 'datos/galicia', hashGtfs = ''] = process.argv.slice(2);
const aqui = dirname(fileURLToPath(import.meta.url));
const ZONAS = JSON.parse(readFileSync(join(aqui, 'zonas.json'), 'utf8'));
const hoy = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' }).replace(/-/g, '');

const errores = [];
const indice = [];
for (const z of ZONAS.zonas) {
  const dir = join(carpeta, z.id);
  const leer = (n) => JSON.parse(readFileSync(join(dir, n), 'utf8'));
  let horarios, formas, lineas;
  try {
    [horarios, formas, lineas] = [leer('horarios.json'), leer('formas.json'), leer('lineas.json')];
  } catch (e) {
    errores.push(`${z.id}: faltan archivos (${e.message})`);
    continue;
  }
  const fechas = Object.keys(horarios.fechas).sort();
  const propias = horarios.enZona?.filter((x) => x === 1).length ?? 0;
  // Mínimos pensados para la zona más pequeña (A Mariña); con datos buenos todas pasan de largo.
  if (propias < 150) errores.push(`${z.id}: muy pocas paradas de la zona (${propias})`);
  if (horarios.patrones.length < 40) errores.push(`${z.id}: muy pocos recorridos (${horarios.patrones.length})`);
  if (Object.keys(lineas).length < 15) errores.push(`${z.id}: muy pocas líneas (${Object.keys(lineas).length})`);
  if (!fechas.length) errores.push(`${z.id}: no hay fechas de servicio`);
  else if (fechas.at(-1) < hoy) errores.push(`${z.id}: los horarios ya han caducado (hasta ${fechas.at(-1)})`);
  if (formas.generado !== horarios.generado) errores.push(`${z.id}: horarios y trazados no son de la misma compilación`);
  if (formas.formas.length !== horarios.patrones.length) errores.push(`${z.id}: número de trazados distinto al de recorridos`);
  if (horarios.idsXunta?.length !== horarios.paradas.length) errores.push(`${z.id}: faltan los ids de la Xunta`);
  if (!fechas.length) continue;

  const tam = (n) => statSync(join(dir, n)).size;
  const version = {
    formato: 1,
    zona: z.id,
    generado: horarios.generado,
    hashGtfs,
    desde: fechas[0],
    hasta: fechas.at(-1),
    reservaDesde: horarios.reserva?.[0] ?? null,
    archivos: {
      horarios: { nombre: 'horarios.json', bytes: tam('horarios.json') },
      formas: { nombre: 'formas.json', bytes: tam('formas.json') },
      lineas: { nombre: 'lineas.json', bytes: tam('lineas.json') },
    },
    fuente: 'Autobuses Xunta de Galicia (Transporte Público de Galicia) · Punto de Acceso Nacional (NAP)',
  };
  writeFileSync(join(dir, 'version.json'), JSON.stringify(version, null, 2) + '\n');
  indice.push({
    id: z.id,
    nombre: z.nombre,
    centro: z.centro,
    generado: version.generado,
    hasta: version.hasta,
    paradas: propias,
    lineas: Object.keys(lineas).length,
    bytes: version.archivos.horarios.bytes + version.archivos.formas.bytes + version.archivos.lineas.bytes,
  });
}
if (errores.length) {
  console.error('Interurbanos de Galicia NO válidos:\n - ' + errores.join('\n - '));
  process.exit(1);
}
writeFileSync(
  join(carpeta, 'zonas.json'),
  JSON.stringify({
    formato: 1,
    generado: new Date().toISOString(),
    hashGtfs,
    zonas: indice,
    concellos: ZONAS.concellos,
    fuente: 'Autobuses Xunta de Galicia (Transporte Público de Galicia) · Punto de Acceso Nacional (NAP)',
  }) + '\n',
);
for (const z of indice) console.log(`${z.id}: ${z.paradas} paradas · ${z.lineas} líneas · hasta ${z.hasta} · ${(z.bytes / 1e6).toFixed(2)} MB`);
