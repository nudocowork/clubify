import { describe, expect, it } from 'vitest';
import { accesoFacturacion, esColombia } from './acceso-facturacion';

describe('acceso a Clubify Facturación (activación manual, solo Colombia)', () => {
  it('negocio colombiano con Facturación encendida entra', () => {
    expect(accesoFacturacion({ country: 'CO', activada: true })).toMatchObject({
      permitido: true,
      visible: true,
      motivo: 'activada',
    });
  });

  it('el país se compara sin importar mayúsculas ni espacios', () => {
    expect(accesoFacturacion({ country: ' co ', activada: true }).permitido).toBe(true);
  });

  it('negocio colombiano sin encender no la ve ni entra', () => {
    expect(accesoFacturacion({ country: 'CO', activada: false })).toMatchObject({
      permitido: false,
      visible: false,
      motivo: 'sin-activar',
    });
  });

  it('negocio de otro país no entra aunque el interruptor quedara encendido', () => {
    // Pasa si le cambian el país después de activarla.
    expect(accesoFacturacion({ country: 'MX', activada: true })).toMatchObject({
      permitido: false,
      visible: false,
      motivo: 'pais-no-colombia',
    });
  });

  it('sin país no entra', () => {
    expect(accesoFacturacion({ country: null, activada: true }).permitido).toBe(false);
  });

  it('nunca se le pide el país al negocio: lo confirma Master Admin al activar', () => {
    for (const c of [
      { country: 'CO', activada: true },
      { country: 'CO', activada: false },
      { country: 'MX', activada: true },
    ]) {
      expect(accesoFacturacion(c).pedirPais).toBe(false);
    }
  });

  it('esColombia', () => {
    expect(esColombia('CO')).toBe(true);
    expect(esColombia('co')).toBe(true);
    expect(esColombia('MX')).toBe(false);
    expect(esColombia(undefined)).toBe(false);
  });
});
