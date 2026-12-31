// De dónde sale el IPC: el archivo que INDEC publica el mismo día del anuncio (nivel general y divisiones).
// La API de datos.gob.ar copia esos números con semanas de atraso (el 31/12/2026 todavía no tenía noviembre,
// publicado el 15/12), así que queda solo de respaldo para cuando INDEC no responde.

const URL_INDEC = 'https://www.indec.gob.ar/ftp/cuadros/economia/serie_ipc_divisiones.csv'
const URL_DATOS = 'https://apis.datos.gob.ar/series/api/series/'

// Código de INDEC ('0' = nivel general; el resto, división COICOP) → serie de datos.gob.ar.
export const SERIES_DATOS = {
  0: '148.3_INIVELNAL_DICI_M_26',
  '01': '146.3_IALIMENNAL_DICI_M_45',
  '02': '146.3_IBEBIDANAL_DICI_M_39',
  '03': '146.3_IPRENDANAL_DICI_M_35',
  11: '146.3_IRESTAUNAL_DICI_M_33',
}

// CSV de INDEC (Codigo;Descripcion;Clasificador;Periodo;Indice_IPC;v_m;v_ia;Region, con coma decimal)
// → [['2026-11-01', índice de cada código, ...]] del total nacional, ordenado, desde `desde` (YYYY-MM).
export function filasDeCsv (texto, codigos, desde) {
  const porMes = new Map()
  for (const linea of String(texto).split(/\r?\n/)) {
    const c = linea.split(';').map((x) => x.trim().replace(/^"|"$/g, ''))
    const i = codigos.indexOf(c[0])
    if (i < 0 || c[7] !== 'Nacional' || !/^\d{6}$/.test(c[3])) continue
    const mes = `${c[3].slice(0, 4)}-${c[3].slice(4)}`
    const indice = Number(c[4].replace(',', '.'))
    if (mes < desde || !(indice > 0)) continue
    if (!porMes.has(mes)) porMes.set(mes, codigos.map(() => null))
    porMes.get(mes)[i] = indice
  }
  return [...porMes.keys()].sort().map((mes) => [`${mes}-01`, ...porMes.get(mes)])
}

// Índices nacionales de `codigos` desde el mes `desde`. bajar(url) → texto (inyectable para tests).
export async function traerIpc (codigos, desde, bajar = bajarTexto) {
  let motivo
  try {
    // Si INDEC mueve el archivo contesta 200 con una página web: sin filas también es una falla.
    const filas = filasDeCsv(await bajar(URL_INDEC), codigos, desde)
    if (filas.length) return filas
    motivo = new Error('El archivo de INDEC vino sin datos')
  } catch (err) { motivo = err }
  try {
    const ids = codigos.map((c) => SERIES_DATOS[c]).join(',')
    const json = JSON.parse(await bajar(`${URL_DATOS}?ids=${ids}&start_date=${desde}-01&format=json&limit=1000`))
    return json?.data || []
  } catch (err) {
    throw new Error(`Sin IPC: INDEC (${motivo.message}) y datos.gob.ar (${err.message})`)
  }
}

async function bajarTexto (url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(5000) })
  if (!r.ok) throw new Error(`respondió ${r.status}`)
  return await r.text()
}
