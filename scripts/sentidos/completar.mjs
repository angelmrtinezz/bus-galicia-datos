// Sentidos de una línea que faltan en el GTFS del Concello aunque el bus circule.
//
// Uso: node scripts/sentidos/completar.mjs <carpeta con horarios.json y formas.json> [carpeta GTFS]
// Va entre compilar-gtfs.mjs y los desvíos: así los desvíos también se aplican a lo recuperado.
//
// 1. COMPLETAR. respaldo/*.json guarda el último horario oficial bueno de un sentido (hoy, la 5A hacia
//    Travesía de Vigo). Día a día:
//      · si el GTFS trae algún viaje de ese sentido ese día, manda el GTFS y no se toca nada;
//      · si no trae ninguno, se ponen los del respaldo, SOLO si las salidas del sentido contrario de ese
//        día son las mismas que cuando se guardó (así sabemos que el horario de la línea no ha cambiado);
//      · si son un trozo del horario laborable (Nochebuena…), se pone ese mismo trozo, con margen;
//      · si no se parecen (horario especial), no se inventa nada.
//    Cuando el Concello lo arregle, esto deja de actuar solo. Después se puede borrar el respaldo.
// 2. VIGILAR. Escribe sentidos-perdidos.txt con las líneas que se quedan sin un sentido entero un día
//    que el otro sí tiene buses. El workflow abre una incidencia con eso (llega un correo).
//
// Nunca deja la app sin horarios: si algo falla, los horarios se quedan como venían.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const RESPALDO = process.env.RESPALDO ?? 'respaldo';
/** Con el servicio recortado, se quita también lo que salga tan cerca del corte que no es seguro. */
const MARGEN_CORTE_S = 30 * 60;
/** Un sentido con menos viajes que esto no sirve para decidir que «al otro le faltan». */
const MIN_VIAJES = 8;

const linea = (s) => String(s).replace(/[.\s]+$/, '').toUpperCase();
const texto = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
const iguales = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Qué viajes del respaldo tocan un día con estas salidas del sentido contrario (null = no se sabe). */
export function viajesDelDia(r, salidas) {
  for (const [tipo, d] of Object.entries(r.dias)) if (iguales(d.salidasContrario, salidas)) return { tipo, viajes: d.viajes };
  const lab = r.dias.laborable;
  const i = lab.salidasContrario.indexOf(salidas[0]);
  if (salidas.length < MIN_VIAJES || i < 0 || !iguales(lab.salidasContrario.slice(i, i + salidas.length), salidas)) return null;
  const desde = i > 0 ? salidas[0] : -Infinity;
  const hasta = i + salidas.length < lab.salidasContrario.length ? salidas.at(-1) - MARGEN_CORTE_S : Infinity;
  return { tipo: 'laborable recortado', viajes: lab.viajes.filter((v) => v[0] >= desde && v[0] <= hasta) };
}

/** Añade a `h` y `formas` los viajes que faltan de un respaldo. Devuelve el informe. */
export function completar(h, formas, r) {
  const informe = [];
  const deLinea = h.patrones.filter((p) => linea(p.l) === linea(r.linea));
  const ida = deLinea.filter((p) => texto(p.d) === texto(r.destino));
  const vuelta = deLinea.filter((p) => texto(p.d) === texto(r.contrario));
  const idx = new Map(h.paradas.map((p, i) => [p[0], i]));
  const paradas = r.paradas.map((n) => idx.get(n));
  if (paradas.includes(undefined)) return [`${r.linea}: el GTFS ya no tiene alguna de sus paradas; no se recupera nada.`];
  // Red de seguridad: si el Concello lo arregla con otro rótulo, reconocerlo por dónde empieza y acaba.
  const cerca = (a, b) => Math.hypot((h.paradas[a][2] - h.paradas[b][2]) * 111_000, (h.paradas[a][3] - h.paradas[b][3]) * 82_000) < 500;
  const esIda = (p) => ida.includes(p) || (!vuelta.includes(p) && cerca(p.p[0], paradas[0]) && cerca(p.p.at(-1), paradas.at(-1)));
  const idas = deLinea.filter(esIda);

  const filasEn = (ps, servicios) => ps.flatMap((p) => p.v.filter((v) => servicios.includes(v[0])));
  let servicio = Math.max(-1, ...Object.values(h.fechas).flat(), ...h.patrones.flatMap((p) => p.v.map((v) => v[0]))) + 1;
  const nuevos = new Map(); // viajes elegidos → servicio
  const filas = [];
  let completos = 0;
  for (const f of Object.keys(h.fechas).sort()) {
    const servicios = h.fechas[f];
    if (filasEn(idas, servicios).length) {
      completos++;
      continue;
    }
    const salidas = filasEn(vuelta, servicios).map((v) => v[1]).sort((a, b) => a - b);
    if (!salidas.length) continue; // ese día no circula la línea
    const dia = viajesDelDia(r, salidas);
    if (!dia?.viajes.length) {
      informe.push(`${r.linea} → ${r.destino}, ${f}: falta y NO se recupera (horario especial).`);
      continue;
    }
    const clave = dia.viajes.map((v) => v[0]).join();
    let s = nuevos.get(clave);
    if (s === undefined) {
      nuevos.set(clave, (s = servicio++));
      for (const v of dia.viajes) filas.push([s, ...v]);
    }
    h.fechas[f] = [...servicios, s];
    informe.push(`${r.linea} → ${r.destino}, ${f}: recuperados ${dia.viajes.length} viajes (${dia.tipo}).`);
  }
  if (!filas.length) {
    if (completos) informe.push(`${r.linea} → ${r.destino}: el GTFS lo trae en los ${completos} días que toca; el respaldo ya no hace falta.`);
    return informe;
  }
  const igual = idas.find((p) => iguales(p.p, paradas) && !p.nb && !p.ns);
  if (igual) igual.v = [...igual.v, ...filas].sort((a, b) => a[1] - b[1]);
  else {
    h.patrones.push({ l: r.linea, d: r.destino, p: paradas, v: filas.sort((a, b) => a[1] - b[1]) });
    formas.formas.push(r.forma);
  }
  return informe;
}

// ---------- Vigilancia: sentidos que desaparecen ----------

function csv(ruta) {
  const filas = readFileSync(ruta, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean)
    .map((l) => [...l.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map((m) => (m[1] ?? m[2] ?? '').trim()));
  const cab = filas.shift();
  return filas.map((f) => Object.fromEntries(cab.map((k, i) => [k, f[i] ?? ''])));
}

/** Días (del propio GTFS) en los que una línea de dos sentidos se queda sin uno: [{ l, rotulo, fechas }]. */
export function sentidosPerdidos(gtfs, conocidas = []) {
  const nombre = new Map(csv(join(gtfs, 'routes.txt')).map((r) => [r.route_id, linea(r.route_short_name)]));
  const porServicio = new Map();
  for (const c of csv(join(gtfs, 'calendar_dates.txt'))) if (c.exception_type === '1') (porServicio.get(c.service_id) ?? porServicio.set(c.service_id, []).get(c.service_id)).push(c.date);
  const cuenta = new Map(); // línea → sentido → fecha → viajes
  const rotulos = new Map();
  const fechas = new Set();
  for (const t of csv(join(gtfs, 'trips.txt'))) {
    const l = nombre.get(t.route_id);
    const de = cuenta.get(l) ?? cuenta.set(l, { 0: {}, 1: {} }).get(l);
    if (!de[t.direction_id]) continue;
    rotulos.set(`${l}|${t.direction_id}`, texto(t.trip_headsign));
    for (const f of porServicio.get(t.service_id) ?? []) {
      fechas.add(f);
      de[t.direction_id][f] = (de[t.direction_id][f] ?? 0) + 1;
    }
  }
  const res = [];
  for (const [l, de] of cuenta) {
    const dos = Object.keys(de[0]).length && Object.keys(de[1]).length;
    if (!dos && !conocidas.includes(l)) continue; // circulares y líneas de un solo sentido
    for (const s of [0, 1]) {
      const mal = [...fechas].sort().filter((f) => !de[s][f] && (de[1 - s][f] ?? 0) >= MIN_VIAJES);
      if (mal.length) res.push({ l, rotulo: rotulos.get(`${l}|${s}`) ?? '(sin ningún viaje)', fechas: mal });
    }
  }
  return res;
}

// ---------- Programa ----------

if (process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/sentidos/completar.mjs')) {
  const [carpeta, gtfs] = process.argv.slice(2);
  const ruta = (n) => join(carpeta, n);
  const respaldos = existsSync(RESPALDO)
    ? readdirSync(RESPALDO).filter((n) => /^\w+-.*\.json$/.test(n) && n !== 'lineas-dos-sentidos.json').map((n) => JSON.parse(readFileSync(join(RESPALDO, n), 'utf8')))
    : [];
  try {
    const h = JSON.parse(readFileSync(ruta('horarios.json'), 'utf8'));
    const formas = JSON.parse(readFileSync(ruta('formas.json'), 'utf8'));
    const informe = respaldos.flatMap((r) => completar(h, formas, r));
    if (formas.formas.length !== h.patrones.length) throw new Error('trazados y recorridos no cuadran');
    writeFileSync(ruta('horarios.json'), JSON.stringify(h));
    writeFileSync(ruta('formas.json'), JSON.stringify(formas));
    console.log(informe.join('\n') || 'Sentidos: nada que completar.');
  } catch (e) {
    console.error('No se han podido completar los sentidos; se sigue con los horarios tal como vienen:', e);
  }
  let perdidos = '';
  try {
    if (gtfs) {
      const conocidas = JSON.parse(readFileSync(join(RESPALDO, 'lineas-dos-sentidos.json'), 'utf8'));
      const cubiertas = new Set(respaldos.map((r) => linea(r.linea)));
      perdidos = sentidosPerdidos(gtfs, conocidas)
        .filter((x) => !cubiertas.has(x.l))
        .map((x) => `- Línea ${x.l} → ${x.rotulo}: sin viajes el ${x.fechas.join(', ')}`)
        .join('\n');
    }
  } catch (e) {
    console.error('No se han podido vigilar los sentidos:', e);
  }
  writeFileSync(ruta('sentidos-perdidos.txt'), perdidos);
  if (perdidos) console.log(`Sentidos perdidos:\n${perdidos}`);
}
