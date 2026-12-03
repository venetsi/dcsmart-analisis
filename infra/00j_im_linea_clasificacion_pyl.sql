-- Informe Mensual → P&L (03/12/2026): cada línea agregada a mano en el P&L del informe lleva la
-- Clasificación P&L que eligió quien la cargó (CMV, Labor, Gastos Operativos…). La pantalla P&L de
-- Analytics suma esas líneas en su clasificación. NULL = todavía sin clasificar (no entra al P&L).
-- Las correcciones de líneas de gestión (corrige no nulo) no la usan: el P&L ya tiene el dato de gestión.
-- Aplicar en dcsmart_analytics_dev y dcsmart_analytics ANTES del backend nuevo.
ALTER TABLE im_linea ADD COLUMN IF NOT EXISTS clasificacion_pyl text;

-- Lo que lee el P&L: líneas a mano de un mes.
CREATE INDEX IF NOT EXISTS im_linea_pyl_mes_idx ON im_linea (mes) WHERE hoja = 'pyl' AND corrige IS NULL;
