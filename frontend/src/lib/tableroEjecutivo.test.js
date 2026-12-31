import test from 'node:test'
import assert from 'node:assert/strict'
import { mesCorto, nombreDelMes, ventana, pct, puntos, mezcla, mezclaPorMes, nombreMedio, fmtDias } from './tableroEjecutivo.js'

test('nombres de mes', () => {
  assert.equal(mesCorto('2026-12'), 'Dic 26')
  assert.equal(mesCorto('2025-01'), 'Ene 25')
  assert.equal(nombreDelMes('2026-11'), 'noviembre')
})

test('ventana: los últimos n meses hasta el elegido', () => {
  const meses = ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12'].map((mes) => ({ mes }))
  assert.deepEqual(ventana(meses, '2026-11', 3).map((m) => m.mes), ['2026-09', '2026-10', '2026-11'])
  assert.deepEqual(ventana(meses, '2026-09', 12).map((m) => m.mes), ['2026-08', '2026-09'])
  assert.deepEqual(ventana(meses, '2027-01'), [])
})

test('porcentajes y puntos con coma, signo y raya para lo que falta', () => {
  assert.equal(pct(0.073), '7,3 %')
  assert.equal(pct(0.199, 1, { signo: true }), '+19,9 %')
  assert.equal(pct(-0.053, 1, { signo: true }), '−5,3 %')
  assert.equal(pct(-0.0001), '0,0 %') // sin "−0,0"
  assert.equal(pct(null), '—')
  assert.equal(pct(undefined), '—')
  assert.equal(puntos(0.0235), '+2,35 pp')
  assert.equal(puntos(-0.0336), '−3,36 pp')
  assert.equal(puntos(null), '—')
  assert.equal(fmtDias(8.4), '8 días')
})

test('los medios que no son de los cinco van a Otros', () => {
  assert.equal(nombreMedio('Mercado Pago'), 'Mercado Pago')
  assert.equal(nombreMedio('Diferencia de cuadre'), 'Otros')
  assert.equal(nombreMedio('Sin medio'), 'Otros')
  assert.equal(nombreMedio('Otros medios'), 'Otros')
})

const lado = [
  { medio: 'Mercado Pago', monto: 500, detalles: [{ detalle: 'MP QR', monto: 300 }, { detalle: 'MP Point', monto: 200 }] },
  { medio: 'Otros medios', monto: 60, detalles: [{ detalle: 'Cheque', monto: 60 }] },
  { medio: 'Diferencia de cuadre', monto: 40, detalles: [{ detalle: 'Total de la caja − efectivo − cobros', monto: 40 }] },
  { medio: 'Efectivo', monto: 400, detalles: [{ detalle: 'Efectivo del cajón', monto: 400 }] },
]

test('mezcla: agrupa, calcula la parte y ordena de mayor a menor', () => {
  const m = mezcla(lado)
  assert.deepEqual(m.map((g) => [g.medio, g.monto]), [['Mercado Pago', 500], ['Efectivo', 400], ['Otros', 100]])
  assert.equal(m[0].parte, 0.5)
  assert.equal(m[0].color, '#338ced')
  // en Otros se ve de qué medio vino cada línea
  assert.deepEqual(m[2].detalles.map((d) => d.detalle), ['Otros medios: Cheque', 'Diferencia de cuadre: Total de la caja − efectivo − cobros'])
  assert.deepEqual(mezcla([]), [])
  assert.deepEqual(mezcla(undefined), [])
})

test('mezcla por mes: siempre los seis medios, en el mismo orden y color', () => {
  const s = mezclaPorMes({ '2026-10': { A: lado, B: [] } }, ['2026-09', '2026-10'])
  assert.deepEqual(s.map((x) => x.medio), ['Mercado Pago', 'Tarjetas', 'Efectivo', 'Transferencia', 'Aplicaciones', 'Otros'])
  assert.deepEqual(s[0].datos, [0, 50])
  assert.deepEqual(s[2].datos, [0, 40])
  assert.deepEqual(s[5].datos, [0, 10])
})
