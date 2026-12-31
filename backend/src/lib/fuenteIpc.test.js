import { test } from 'node:test'
import assert from 'node:assert/strict'
import { filasDeCsv, traerIpc } from './fuenteIpc.js'
import { variacionesIpc } from './reporteVentas.js'

// Renglones reales del archivo de INDEC publicado el 15/12/2026.
const CSV = `Codigo;Descripcion;Clasificador;Periodo;Indice_IPC;v_m_IPC;v_i_a_IPC;Region
0;NIVEL GENERAL;Nivel general y divisiones COICOP;201612;100;NA;NA;GBA
0;NIVEL GENERAL;Nivel general y divisiones COICOP;202610;12785,9321;2,2;33,1;Nacional
11;Restaurantes y hoteles;Nivel general y divisiones COICOP;202611;15849,4184;1,7;32,6;Nacional
0;NIVEL GENERAL;Nivel general y divisiones COICOP;202611;12980,678;1,5;31,9;Nacional
0;NIVEL GENERAL;Nivel general y divisiones COICOP;202611;99999;9,9;99,9;GBA
`.replace(/\n/g, '\r\n')
const json = JSON.stringify({ data: [['2026-10-01', 12785.9321]] })

test('lee el total nacional de los códigos pedidos, ordenado y desde el mes pedido', () => {
  assert.deepEqual(filasDeCsv(CSV, ['0', '11'], '2026-10'),
    [['2026-10-01', 12785.9321, null], ['2026-11-01', 12980.678, 15849.4184]])
  assert.deepEqual(filasDeCsv(CSV, ['0'], '2026-11'), [['2026-11-01', 12980.678]])
})
test('noviembre 2026 da el 1,5% que publicó INDEC', () => {
  assert.equal(variacionesIpc(filasDeCsv(CSV, ['0'], '2026-10'))['2026-11'], 1.5231)
})
test('con INDEC respondiendo no consulta datos.gob.ar', async () => {
  const urls = []
  const filas = await traerIpc(['0'], '2026-10', async (u) => { urls.push(u); return CSV })
  assert.equal(filas.at(-1)[0], '2026-11-01')
  assert.equal(urls.length, 1)
})
test('INDEC caído o contestando una página web: usa datos.gob.ar', async () => {
  for (const indec of [() => { throw new Error('caído') }, () => '<!DOCTYPE html><html></html>']) {
    const filas = await traerIpc(['0'], '2026-09', async (u) => (u.includes('indec.gob.ar') ? indec() : json))
    assert.deepEqual(filas, [['2026-10-01', 12785.9321]])
  }
})
test('sin ninguna de las dos fuentes avisa el error', async () => {
  await assert.rejects(traerIpc(['0'], '2026-09', async () => { throw new Error('caído') }), /Sin IPC/)
})
