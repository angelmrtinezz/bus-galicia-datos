// Vigilante del BUS URBANO DE SANTIAGO de Paradiña. Va APARTE de los de Vigo e interurbanos.
//
// Lo ejecuta GitHub Actions (.github/workflows/vigilante-santiago.yml) y también, cada hora, el
// arreglador de Santiago (tarea local de Claude Code en el PC), porque GitHub se salta muchas horas.
// Si algo falla se abre la incidencia «Vigilante: Santiago va mal» (etiqueta `vigilante-santiago`).
//
// Uso:  node scripts/vigilante/revisar-santiago.mjs [carpeta-salida]
//   → <salida>/informe.json e informe.md; código de salida 1 si hay FALLOS.
//   VIGILANTE_ESPERA_S = segundos antes de repetir lo que ha fallado (90 por defecto).
//   VIGILANTE_SANTIAGO_DATOS = carpeta local con los datos (para probar antes de publicarlos).
//   VIGILANTE_SANTIAGO_SERVIDOR = otro servidor (para probar los avisos con uno falso).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const PAGES = 'https://angelmrtinezz.github.io/bus-galicia-datos/datos/santiago';
// El que usan las apps de las tiendas para Santiago (aunque naciera como servidor de pruebas).
const SERVIDOR = process.env.VIGILANTE_SANTIAGO_SERVIDOR ?? 'https://paradina-api-santiago.paradina-servidor.workers.dev';
const FUENTE = ['https://manueldeprada.com/stela-gtfs-rt/vehicle-positions.pb', 'https://manueldeprada.com/stela-gtfs-rt/trip-updates.pb'];
const REPO = 'angelmrtinezz/bus-galicia-datos';
const ROBOT = 'actualizar-santiago.yml';
const LOCAL = process.env.VIGILANTE_SANTIAGO_DATOS;

/** Días de horarios por delante de hoy. */
const DIAS_FALLO = 2;
const DIAS_AVISO = 14;
/** El dato en directo no puede ser más viejo que esto (s). */
const EDAD_MAX_S = 300;
/** Con menos viajes que estos en el horario (madrugada) no se exige ver buses. */
const MIN_PREVISTOS = 8;
/** De los viajes que tocan ahora, cuántos hay que ver en directo como poco. */
const PARTE_MIN_EN_MARCHA = 0.25;
/** De los viajes en directo, cuántos tienen que estar en los horarios publicados. */
const PARTE_MIN_CRUCE = 0.7;
/** Retraso típico (mediana) a partir del cual el directo no es creíble (s). */
const RETRASO_RARO_S = 1800;

const ESPERA_S = Number(process.env.VIGILANTE_ESPERA_S ?? 90);
const salida = process.argv[2] ?? 'vigilante-santiago-salida';

function ahoraMadrid() {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()).map((x) => [x.type, x.value]),
  );
  return { fecha: `${p.year}${p.month}${p.day}`, seg: +p.hour * 3600 + +p.minute * 60 };
}
function sumarDias(f, n) {
  const d = new Date(Date.UTC(+f.slice(0, 4), +f.slice(4, 6) - 1, +f.slice(6, 8)));
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10).replaceAll('-', '');
}
async function pedir(url, { json = true, cabeceras = {} } = {}) {
  let r;
  try {
    r = await fetch(url, { headers: { 'User-Agent': 'Paradina-vigilante/1.0', ...cabeceras }, signal: AbortSignal.timeout(20000), cache: 'no-store' });
  } catch (e) {
    throw new Error(`${url} no responde (${e.name === 'TimeoutError' ? 'más de 20 s' : e.cause?.code ?? e.message})`);
  }
  if (!r.ok) throw new Error(`${url} responde con error HTTP ${r.status}`);
  if (!json) return r.arrayBuffer();
  const t = await r.text();
  try { return JSON.parse(t); } catch { throw new Error(`${url} no devuelve JSON válido`); }
}
function asegurar(c, m) { if (!c) throw new Error(m); }

// Se descarga una vez y lo usan varias comprobaciones.
let cacheDatos = null;
async function datos() {
  if (cacheDatos) return cacheDatos;
  const leer = LOCAL ? async (n) => JSON.parse(readFileSync(join(LOCAL, n), 'utf8')) : (n) => pedir(`${PAGES}/${n}`);
  const version = await leer('version.json');
  const [horarios, formas] = await Promise.all([
    leer(version.archivos?.horarios?.nombre ?? 'horarios.json'),
    leer(version.archivos?.formas?.nombre ?? 'formas.json'),
  ]);
  return (cacheDatos = { version, horarios, formas });
}
let cacheVivo = null;
async function vivo() {
  return (cacheVivo ??= await pedir(`${SERVIDOR}/v1/santiago/buses`));
}
/** Para saber de quién es la culpa: ¿responde la fuente de fuera? */
async function estadoFuente() {
  const r = await Promise.allSettled(FUENTE.map((u) => pedir(u, { json: false })));
  const mal = r.filter((x) => x.status === 'rejected');
  return mal.length
    ? `CAUSA DE FUERA: la fuente del directo de Santiago está fallando (${mal.map((x) => x.reason.message).join('; ')})`
    : 'la fuente de fuera sí responde: mirar nuestro servidor o si la fuente se ha quedado parada';
}

/** Viajes que, según el horario, están en marcha ahora mismo (los de ayer que pasan de medianoche también). */
function previstosAhora(h) {
  const { fecha, seg } = ahoraMadrid();
  let n = 0;
  for (const [dia, t] of [[fecha, seg], [sumarDias(fecha, -1), seg + 86400]]) {
    const grupos = new Set(h.fechas?.[dia] ?? []);
    for (const p of h.patrones) for (const v of p.v) {
      if (!grupos.has(v[0]) || v[1] > t) continue;
      let fin = v[1];
      for (let i = 2; i < v.length; i++) fin += v[i];
      if (fin >= t) n++;
    }
  }
  return n;
}

const COMPROBACIONES = [
  {
    id: 'datos-publicados',
    nombre: 'Horarios de Santiago publicados y al día',
    nivel: 'fallo',
    async revisar() {
      const hoy = ahoraMadrid().fecha;
      const { version, horarios: h, formas } = await datos();
      asegurar(h.generado === version.generado, 'version.json y horarios.json no son de la misma compilación (la app los descartaría)');
      asegurar(formas.generado === h.generado, 'horarios.json y formas.json no son de la misma compilación (la app no dibujaría los recorridos)');
      asegurar(version.hasta >= sumarDias(hoy, DIAS_FALLO), `los horarios se acaban el ${version.hasta}`);
      asegurar(h.fechas?.[hoy]?.length, `los horarios no traen el día de hoy (${hoy})`);
      asegurar(h.paradas?.length > 500, `solo trae ${h.paradas?.length ?? 0} paradas (normal: ~760)`);
      asegurar(h.patrones?.length > 45, `solo trae ${h.patrones?.length ?? 0} recorridos (normal: ~75)`);
      const grupos = new Set(h.fechas[hoy]);
      const hoyHay = h.patrones.reduce((a, p) => a + p.v.filter((v) => grupos.has(v[0])).length, 0);
      asegurar(hoyHay > 100, `hoy solo hay ${hoyHay} viajes en el horario`);
      return `del ${version.desde} al ${version.hasta}, ${h.paradas.length} paradas, ${hoyHay} viajes hoy`;
    },
  },
  {
    id: 'datos-caducan',
    nombre: 'Margen de horarios de Santiago',
    nivel: 'aviso',
    async revisar() {
      const { version } = await datos();
      const hoy = ahoraMadrid().fecha;
      asegurar(version.hasta >= sumarDias(hoy, DIAS_AVISO), `los horarios solo llegan hasta el ${version.hasta}`);
      asegurar(!version.reservaDesde || version.reservaDesde > hoy, `desde el ${version.reservaDesde} se usan días de reserva`);
      return `llegan hasta el ${version.hasta}`;
    },
  },
  {
    id: 'directo',
    nombre: 'Buses de Santiago en directo',
    nivel: 'fallo',
    async revisar() {
      let d;
      try {
        d = await vivo();
        asegurar(Array.isArray(d.viajes) && d.actualizado, 'el servidor responde, pero sin datos de buses');
        const edad = Math.round((Date.now() - d.actualizado) / 1000);
        asegurar(edad < EDAD_MAX_S, `el dato en directo se ha quedado parado hace ${Math.round(edad / 60)} min`);
        return `dato de hace ${Math.max(0, edad)} s, ${d.viajes.length} viajes`;
      } catch (e) {
        throw new Error(`${e.message}. ${await estadoFuente()}`);
      }
    },
  },
  {
    id: 'buses-en-marcha',
    nombre: 'Se ven los buses que tocan a esta hora',
    nivel: 'fallo',
    async revisar() {
      const { horarios } = await datos();
      const tocan = previstosAhora(horarios);
      const conGps = (await vivo()).viajes.filter((v) => v.la && v.lo).length;
      if (tocan < MIN_PREVISTOS) return `a esta hora casi no hay servicio (${tocan} viajes en el horario, ${conGps} buses a la vista)`;
      asegurar(conGps >= tocan * PARTE_MIN_EN_MARCHA, `según el horario hay ${tocan} viajes en marcha y solo se ven ${conGps} buses en el mapa`);
      return `${conGps} buses a la vista de ${tocan} viajes que tocan ahora`;
    },
  },
  {
    id: 'cruce',
    nombre: 'El directo encaja con los horarios publicados',
    nivel: 'fallo',
    async revisar() {
      const { horarios } = await datos();
      const { viajes } = await vivo();
      if (viajes.length < 5) return `solo ${viajes.length} viajes en directo: no hay bastantes para comprobarlo`;
      const bien = viajes.filter((v) => horarios.viajes?.[v.t]).length;
      asegurar(bien >= viajes.length * PARTE_MIN_CRUCE, `solo ${bien} de ${viajes.length} viajes en directo están en los horarios: la app no enseñaría los minutos del resto (¿horarios nuevos sin publicar? relanzar el robot)`);
      return `${bien} de ${viajes.length} viajes encajan`;
    },
  },
  {
    id: 'retrasos',
    nombre: 'Los retrasos de Santiago son creíbles',
    nivel: 'aviso',
    async revisar() {
      const r = (await vivo()).viajes.filter((v) => v.la && v.d.length > 1).map((v) => Math.abs(v.d[1])).sort((a, b) => a - b);
      if (r.length < 5) return 'pocos buses para comprobarlo';
      const m = r[Math.floor(r.length / 2)];
      asegurar(m < RETRASO_RARO_S, `el retraso típico es de ${Math.round(m / 60)} min: los minutos no serían de fiar`);
      return `retraso típico de ${Math.round(m / 60)} min`;
    },
  },
  {
    id: 'interruptor',
    nombre: 'Santiago encendido en el servidor',
    nivel: 'fallo',
    async revisar() {
      asegurar((await pedir(`${SERVIDOR}/v1/config`)).santiago === true, 'el servidor tiene Santiago APAGADO');
      return 'encendido';
    },
  },
  {
    id: 'robot-santiago',
    nombre: 'Robot de horarios de Santiago (GitHub Actions)',
    nivel: 'fallo',
    async revisar() {
      const token = process.env.GITHUB_TOKEN;
      const d = await pedir(`https://api.github.com/repos/${REPO}/actions/workflows/${ROBOT}/runs?status=completed&per_page=3`, {
        cabeceras: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      const ejec = d.workflow_runs ?? [];
      asegurar(ejec.length > 0, 'el robot de Santiago no ha terminado ninguna ejecución');
      const horas = (Date.now() - new Date(ejec[0].updated_at).getTime()) / 3600000;
      asegurar(horas < 40, `el robot de Santiago no termina desde hace ${Math.round(horas)} h (debería una vez al día)`);
      const mal = ejec.slice(0, 2).filter((e) => e.conclusion !== 'success');
      asegurar(mal.length < 2, `las 2 últimas ejecuciones del robot de Santiago han fallado (${ejec[0].html_url})`);
      return mal.length ? `una de las 2 últimas falló (${ejec[0].html_url})` : `última ejecución bien hace ${Math.round(horas)} h`;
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
  cacheDatos = cacheVivo = null;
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
    ? `**Santiago: ${fallos.length} ${fallos.length === 1 ? 'cosa falla' : 'cosas fallan'}** y afecta${fallos.length === 1 ? '' : 'n'} a la gente que usa la app.`
    : avisos.length ? 'Santiago: todo lo importante funciona, pero hay algo que conviene mirar.' : 'Santiago: todo funciona.',
  '',
  ...informe.comprobaciones.map((c) => `- ${icono(c)} **${c.nombre}**: ${c.detalle}`),
  '',
  `_Revisado: ${new Date().toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })} (hora de Madrid)${LOCAL ? ` · datos de ${LOCAL}` : ''}${process.env.VIGILANTE_SANTIAGO_SERVIDOR ? ' · PRUEBA con otro servidor' : ''}._`,
].join('\n');
mkdirSync(salida, { recursive: true });
writeFileSync(join(salida, 'informe.json'), JSON.stringify(informe, null, 2));
writeFileSync(join(salida, 'informe.md'), md + '\n');
console.log(md);
process.exitCode = fallos.length ? 1 : 0;
