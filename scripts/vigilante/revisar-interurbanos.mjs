// Vigilante de los INTERURBANOS (buses de la Xunta del área de Vigo) de Paradiña.
// Va APARTE del vigilante de Vigo (revisar.mjs), que no se toca: cada uno vigila lo suyo.
//
// Lo ejecuta GitHub Actions cada 2 horas (.github/workflows/vigilante-interurbanos.yml). Si algo
// falla, abre la incidencia «Vigilante: los interurbanos van mal» con la etiqueta
// `vigilante-interurbanos` (llega un correo) y el arreglador de interurbanos (tarea local de Claude
// Code en el PC) la recoge. Se cierra sola cuando vuelve a ir bien.
//
// Uso:  node scripts/vigilante/revisar-interurbanos.mjs [carpeta-salida]
//   → <salida>/informe.json e informe.md; código de salida 1 si hay FALLOS.
//   VIGILANTE_ESPERA_S = segundos antes de repetir lo que ha fallado (90 por defecto).
//   VIGILANTE_INTER_DATOS = carpeta local con los datos (para probar antes de publicarlos en Pages).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { LIMITES, revisarTrazados } from '../interurbanos/revisar-trazados.mjs';

const PAGES = 'https://angelmrtinezz.github.io/bus-galicia-datos/datos/interurbanos';
const SERVIDOR = process.env.VIGILANTE_SERVIDOR ?? 'https://paradina-api.paradina-servidor.workers.dev';
const REPO = 'angelmrtinezz/bus-galicia-datos';
const ROBOT = 'actualizar-interurbanos.yml';
const LOCAL = process.env.VIGILANTE_INTER_DATOS;

/** Días de horarios por delante de hoy: menos que FALLO = fallo; menos que AVISO = aviso. */
const DIAS_FALLO = 2;
const DIAS_AVISO = 6;
/** Concellos que SIEMPRE tienen buses a Vigo todos los días (también domingos y festivos). */
const CONCELLOS_CLAVE = ['Cangas', 'Moaña', 'Redondela', 'O Porriño', 'Baiona', 'Nigrán', 'Mos'];

const ESPERA_S = Number(process.env.VIGILANTE_ESPERA_S ?? 90);
const salida = process.argv[2] ?? 'vigilante-interurbanos-salida';

function ahoraMadrid() {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date()).map((x) => [x.type, x.value]),
  );
  return `${p.year}${p.month}${p.day}`;
}
function sumarDias(f, n) {
  const d = new Date(Date.UTC(+f.slice(0, 4), +f.slice(4, 6) - 1, +f.slice(6, 8)));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10).replaceAll('-', '');
}
async function pedir(url, { json = true, cabeceras = {} } = {}) {
  let r;
  try {
    r = await fetch(url, { headers: { 'User-Agent': 'Paradina-vigilante/1.0', ...cabeceras }, signal: AbortSignal.timeout(30000), cache: 'no-store' });
  } catch (e) {
    throw new Error(`${url} no responde (${e.name === 'TimeoutError' ? 'más de 30 s' : e.cause?.code ?? e.message})`);
  }
  if (!r.ok) throw new Error(`${url} responde con error HTTP ${r.status}`);
  const t = await r.text();
  if (!json) return t;
  try { return JSON.parse(t); } catch { throw new Error(`${url} no devuelve JSON válido`); }
}
function asegurar(c, m) { if (!c) throw new Error(m); }

// Los datos publicados se descargan una vez y los usan varias comprobaciones.
let cache = null;
async function datos() {
  if (cache) return cache;
  const leer = LOCAL ? async (n) => JSON.parse(readFileSync(join(LOCAL, n), 'utf8')) : (n) => pedir(`${PAGES}/${n}`);
  const version = await leer('version.json');
  const [horarios, formas, lineas] = await Promise.all([
    leer(version.archivos?.horarios?.nombre ?? 'horarios.json'),
    leer(version.archivos?.formas?.nombre ?? 'formas.json'),
    leer(version.archivos?.lineas?.nombre ?? 'lineas.json'),
  ]);
  return (cache = { version, horarios, formas, lineas });
}

const COMPROBACIONES = [
  {
    id: 'datos-publicados',
    nombre: 'Horarios de interurbanos publicados y al día',
    nivel: 'fallo',
    async revisar() {
      const hoy = ahoraMadrid();
      const { version, horarios, formas, lineas } = await datos();
      asegurar(horarios.generado === version.generado, 'version.json y horarios.json no son de la misma compilación (la app los descartaría)');
      asegurar(formas.generado === horarios.generado, 'horarios.json y formas.json no son de la misma compilación (la app no dibujaría las rutas)');
      asegurar(version.hasta >= sumarDias(hoy, DIAS_FALLO), `los horarios se acaban el ${version.hasta}: en nada no saldrán buses (hace falta al menos hasta el ${sumarDias(hoy, DIAS_FALLO)})`);
      asegurar(horarios.fechas?.[hoy], `horarios.json no tiene el día de hoy (${hoy})`);
      asegurar((horarios.paradas?.length ?? 0) > 800, `solo trae ${horarios.paradas?.length ?? 0} paradas (normal: ~1.500)`);
      asegurar((horarios.patrones?.length ?? 0) > 150, `solo trae ${horarios.patrones?.length ?? 0} recorridos (normal: ~460)`);
      asegurar(Object.keys(lineas).length > 80, `solo trae ${Object.keys(lineas).length} líneas (normal: ~250)`);
      return `del ${version.desde} al ${version.hasta}, ${horarios.paradas.length} paradas, ${Object.keys(lineas).length} líneas`;
    },
  },
  {
    id: 'datos-caducan',
    nombre: 'Margen de horarios de interurbanos',
    nivel: 'aviso',
    async revisar() {
      const { version } = await datos();
      const hoy = ahoraMadrid();
      asegurar(version.hasta >= sumarDias(hoy, DIAS_AVISO), `los horarios solo llegan hasta el ${version.hasta}: el robot no está renovando`);
      asegurar(!version.reservaDesde || version.reservaDesde > hoy, `desde el ${version.reservaDesde} se usan días de reserva (copia de la semana anterior): la Xunta no ha renovado su GTFS`);
      return `llegan hasta el ${version.hasta}`;
    },
  },
  {
    id: 'trazados',
    nombre: 'Rutas de interurbanos bien dibujadas en el mapa',
    nivel: 'fallo',
    async revisar() {
      const { horarios, formas, lineas } = await datos();
      const r = revisarTrazados(horarios, formas, lineas);
      const resumen = `${r.cuenta.paradasFuera} paradas fuera de su ruta, ${r.cuenta.saltosRectos} tramos en recta, ${r.cuenta.vueltas} vueltas sin sentido, ${r.cuenta.sinTrazado} recorridos sin trazado`;
      asegurar(r.ok, `${resumen} (límites: ${Object.entries(LIMITES).map(([k, v]) => `${k} ${v}`).join(', ')}). Ejemplos: ${r.ejemplos.slice(0, 5).join(' | ')}`);
      return resumen;
    },
  },
  {
    id: 'buses-hoy',
    nombre: 'Hay buses hoy en los concellos principales',
    nivel: 'fallo',
    async revisar() {
      const { horarios: h } = await datos();
      const grupos = new Set(h.fechas?.[ahoraMadrid()] ?? []);
      const viajes = new Map(CONCELLOS_CLAVE.map((c) => [c, 0]));
      for (const p of h.patrones) {
        const n = p.v.filter((v) => grupos.has(v[0])).length;
        if (!n) continue;
        const concellos = new Set(p.p.map((s) => h.concellos?.[s]));
        if (!concellos.has('Vigo')) continue;
        for (const c of concellos) if (viajes.has(c)) viajes.set(c, viajes.get(c) + n);
      }
      const sin = [...viajes].filter(([, n]) => n === 0).map(([c]) => c);
      asegurar(!sin.length, `hoy no sale ningún bus entre Vigo y ${sin.join(', ')} (siempre debería haber)`);
      return [...viajes].map(([c, n]) => `${c} ${n}`).join(', ') + ' viajes hoy con Vigo';
    },
  },
  {
    id: 'robot-interurbanos',
    nombre: 'Robot de horarios de interurbanos (GitHub Actions)',
    nivel: 'fallo',
    async revisar() {
      const token = process.env.GITHUB_TOKEN;
      const d = await pedir(`https://api.github.com/repos/${REPO}/actions/workflows/${ROBOT}/runs?status=completed&per_page=3`, {
        cabeceras: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      const ejec = d.workflow_runs ?? [];
      asegurar(ejec.length > 0, 'el robot de interurbanos no ha terminado ninguna ejecución');
      const horas = (Date.now() - new Date(ejec[0].updated_at).getTime()) / 3600000;
      asegurar(horas < 30, `el robot de interurbanos no termina desde hace ${Math.round(horas)} h (debería una vez al día)`);
      const mal = ejec.slice(0, 2).filter((e) => e.conclusion !== 'success');
      asegurar(mal.length < 2, `las 2 últimas ejecuciones del robot de interurbanos han fallado (${ejec[0].html_url}): no se renuevan los horarios`);
      return mal.length ? `la última falló (${ejec[0].html_url}), la anterior fue bien` : `última ejecución bien hace ${Math.round(horas)} h`;
    },
  },
  {
    id: 'interruptor',
    nombre: 'Interurbanos encendidos en el servidor',
    nivel: 'aviso',
    async revisar() {
      const c = await pedir(`${SERVIDOR}/v1/config`);
      asegurar(c.interurbanos === true, 'el servidor tiene los interurbanos APAGADOS (normal solo antes del lanzamiento)');
      return 'encendidos';
    },
  },
];

async function pasar(c) {
  try { return { ok: true, detalle: await c.revisar() }; } catch (e) { return { ok: false, detalle: e.message }; }
}
const resultados = new Map();
for (const c of COMPROBACIONES) resultados.set(c.id, await pasar(c));
const fallaron = COMPROBACIONES.filter((c) => !resultados.get(c.id).ok);
if (fallaron.length && ESPERA_S > 0) {
  console.log(`${fallaron.length} comprobaciones fallaron; se repiten en ${ESPERA_S} s por si era un tropiezo…`);
  await new Promise((r) => setTimeout(r, ESPERA_S * 1000));
  cache = null;
  for (const c of fallaron) {
    const otra = await pasar(c);
    resultados.set(c.id, otra.ok ? { ...otra, detalle: `${otra.detalle} (falló a la primera: ${resultados.get(c.id).detalle})` } : otra);
  }
}
const informe = {
  revisado: new Date().toISOString(),
  comprobaciones: COMPROBACIONES.map((c) => ({ id: c.id, nombre: c.nombre, nivel: c.nivel, ...resultados.get(c.id) })),
};
const fallos = informe.comprobaciones.filter((c) => !c.ok && c.nivel === 'fallo');
const avisos = informe.comprobaciones.filter((c) => !c.ok && c.nivel === 'aviso');
informe.estado = fallos.length ? 'fallo' : avisos.length ? 'aviso' : 'ok';
const icono = (c) => (c.ok ? '✅' : c.nivel === 'fallo' ? '❌' : '⚠️');
const md = [
  fallos.length
    ? `**Interurbanos: ${fallos.length} ${fallos.length === 1 ? 'cosa falla' : 'cosas fallan'}** y afecta${fallos.length === 1 ? '' : 'n'} a la gente que usa la app.`
    : avisos.length ? 'Interurbanos: todo lo importante funciona, pero hay algo que conviene mirar.' : 'Interurbanos: todo funciona.',
  '',
  ...informe.comprobaciones.map((c) => `- ${icono(c)} **${c.nombre}**: ${c.detalle}`),
  '',
  `_Revisado: ${new Date().toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })} (hora de Madrid)${LOCAL ? ` · datos de ${LOCAL}` : ''}._`,
].join('\n');
mkdirSync(salida, { recursive: true });
writeFileSync(join(salida, 'informe.json'), JSON.stringify(informe, null, 2));
writeFileSync(join(salida, 'informe.md'), md + '\n');
console.log(md);
process.exit(fallos.length ? 1 : 0);
