import { describe, expect, it } from 'vitest';
import { calcularEquilibrio } from './punto-de-equilibrio';

describe('punto de equilibrio (margen de contribución)', () => {
  it('ventas = costos fijos ÷ (1 − fee/imp − comisiones)', () => {
    // 1000 de fijos, 27,6% fee+imp, 10% comisiones → margen 0,624.
    const r = calcularEquilibrio({ costosFijosUsd: 1000, feeImpuestoPct: 27.6, comisionesPct: 10 });
    expect(r.margenContribucion).toBe(0.624);
    expect(r.ventasEquilibrioUsd).toBe(1602.56); // 1000 / 0,624
  });

  it('sin costos fijos, el equilibrio es 0', () => {
    expect(calcularEquilibrio({ costosFijosUsd: 0, feeImpuestoPct: 27.6, comisionesPct: 10 }).ventasEquilibrioUsd).toBe(0);
  });

  it('fijos negativos cuentan como 0', () => {
    expect(calcularEquilibrio({ costosFijosUsd: -500, feeImpuestoPct: 27.6, comisionesPct: 10 }).ventasEquilibrioUsd).toBe(0);
  });

  it('si los costos variables llegan al 100% o más, no hay punto de equilibrio', () => {
    expect(calcularEquilibrio({ costosFijosUsd: 1000, feeImpuestoPct: 90, comisionesPct: 10 }).ventasEquilibrioUsd).toBeNull();
    expect(calcularEquilibrio({ costosFijosUsd: 1000, feeImpuestoPct: 80, comisionesPct: 25 }).ventasEquilibrioUsd).toBeNull();
  });
});
