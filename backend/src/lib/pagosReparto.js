// vw_pagos con el REPARTO de gestión (hotfix 07/12/2026).
//
// En gestión una factura puede repartirse entre varios rubros (tabla pago_rubcats:
// 70% Quesos, 30% Lácteos). El pago guarda solo el rubro PRINCIPAL en id_rubcat, y
// vw_pagos lee ese: Analytics contaba la factura entera en el rubro principal.
// LORETO nov-26: Lácteos 711.720 en el informe contra 611.344 en gestión, y el CMV
// total 40.001 abajo (la parte de CMV de facturas con principal en otro rubro).
//
// Esta subconsulta devuelve las mismas columnas que vw_pagos, pero una fila por
// pago y rubro, con `importe` e `importe_neto` multiplicados por su porcentaje y
// `rubro`/`categoria` del reparto; los pagos sin reparto quedan igual (factor 1).
// Es lo mismo que la vista `pagos_reparto` de gestión, así los dos suman igual.
// Suma `id_rubcat` (el del reparto) y `clasificacion_pyl` (la de ese rubcat).
//
// Ojo: un pago repartido sale en varias filas. Para CONTAR pagos, COUNT(DISTINCT id).
export function pagosConReparto(DS, CDC) {
  return `(SELECT v.* REPLACE (
                    v.importe * COALESCE(pr.porcentaje / 100, 1) AS importe,
                    v.importe_neto * COALESCE(pr.porcentaje / 100, 1) AS importe_neto,
                    COALESCE(rc.rubro, v.rubro) AS rubro,
                    COALESCE(rc.categoria, v.categoria) AS categoria),
                  COALESCE(pr.id_rubcat, rp.id_rubcat) AS id_rubcat,
                  r.clasificacion_pyl
             FROM ${DS}.vw_pagos v
             LEFT JOIN ${CDC}.raw_pagos rp ON rp.id = v.id
             LEFT JOIN ${CDC}.public_pago_rubcats pr ON pr.id_pago = v.id
             LEFT JOIN ${CDC}.dim_rubcat rc ON rc.id = pr.id_rubcat
             LEFT JOIN ${CDC}.public_rubcat r ON r.id = COALESCE(pr.id_rubcat, rp.id_rubcat))`
}
