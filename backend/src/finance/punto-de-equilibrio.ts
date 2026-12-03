/**
 * PUNTO DE EQUILIBRIO de un mes: cuántas ventas tienen que entrar para que la
 * utilidad quede en $0 (ni ganancia ni pérdida).
 *
 * Método confirmado por Sara (2026-12-03, Opción A — margen de contribución):
 *
 *   - Costos FIJOS del mes = egresos + gastos operativos + nómina. (La nómina,
 *     si el mes aún no la tiene generada, se toma del último mes que sí la
 *     tenga, para que el punto no salga más bajo de lo real.)
 *   - Costos VARIABLES = un % FIJO de cada venta: fee de pasarela + impuesto
 *     (27,6 %: Hotmart 8,6 % + IVA 19 %) y comisiones (10 %). No se usa promedio.
 *   - En el equilibrio la utilidad es 0, así que el socio (10 % de la utilidad)
 *     también es 0: no entra en la cuenta.
 *
 * Margen de contribución = 1 − (fee+impuesto) − comisiones. De cada peso de
 * venta, eso es lo que queda para cubrir los costos fijos. Entonces:
 *
 *   ventas de equilibrio = costos fijos ÷ margen de contribución.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface EquilibrioEntrada {
  costosFijosUsd: number;
  /** % fijo de fee de pasarela + impuesto sobre cada venta (p. ej. 27.6). */
  feeImpuestoPct: number;
  /** % fijo de comisiones sobre cada venta (p. ej. 10). */
  comisionesPct: number;
}

export interface EquilibrioResultado {
  /** Fracción de cada venta que queda tras fee+impuesto y comisiones (0..1). */
  margenContribucion: number;
  /** Ventas (bruto) que dejan la utilidad en 0. null si es inalcanzable. */
  ventasEquilibrioUsd: number | null;
}

export function calcularEquilibrio(e: EquilibrioEntrada): EquilibrioResultado {
  const variablePct = (e.feeImpuestoPct + e.comisionesPct) / 100;
  const margen = 1 - variablePct;
  // Si los costos variables se comen el 100 % o más de la venta, ninguna
  // cantidad de ventas cubre los fijos: no hay punto de equilibrio.
  if (margen <= 0) {
    return { margenContribucion: round2(margen), ventasEquilibrioUsd: null };
  }
  const fijos = Math.max(e.costosFijosUsd, 0);
  return {
    margenContribucion: Math.round(margen * 10000) / 10000,
    ventasEquilibrioUsd: round2(fijos / margen),
  };
}
