import { describe, expect, it } from 'vitest';
import { accesoFacturacion, PILOTO_FACTURACION } from './acceso-facturacion';

const NUDO = PILOTO_FACTURACION.tenantId;
const OTRO_CO = 'negocio-colombiano';
const OTRO_MX = 'negocio-mexicano';
const SIN_PAIS = 'negocio-sin-pais';

describe('acceso a Clubify Facturación', () => {
  describe('durante el piloto (lanzamiento apagado)', () => {
    const piloto = { lanzamientoOficial: false };

    it('Nudo Session entra', () => {
      const a = accesoFacturacion({ ...piloto, tenantId: NUDO, country: 'CO', paisConfirmado: true });
      expect(a).toMatchObject({ permitido: true, visible: true, motivo: 'piloto' });
    });

    it('Nudo Session entra aunque no haya confirmado el país en el panel (se valida su país registrado)', () => {
      expect(accesoFacturacion({ ...piloto, tenantId: NUDO, country: 'CO', paisConfirmado: false }).permitido).toBe(true);
    });

    it('Nudo Session NO entra si su país registrado deja de ser Colombia', () => {
      const a = accesoFacturacion({ ...piloto, tenantId: NUDO, country: 'MX', paisConfirmado: true });
      expect(a).toMatchObject({ permitido: false, visible: false });
    });

    it('otro negocio colombiano no la ve ni entra', () => {
      const a = accesoFacturacion({ ...piloto, tenantId: OTRO_CO, country: 'CO', paisConfirmado: true });
      expect(a).toMatchObject({ permitido: false, visible: false, pedirPais: false, motivo: 'fuera-del-piloto' });
    });

    it('un negocio de otro país no la ve ni entra', () => {
      const a = accesoFacturacion({ ...piloto, tenantId: OTRO_MX, country: 'MX', paisConfirmado: true });
      expect(a).toMatchObject({ permitido: false, visible: false });
    });

    it('un negocio sin país confirmado no la ve ni se le pide el país todavía', () => {
      const a = accesoFacturacion({ ...piloto, tenantId: SIN_PAIS, country: 'CO', paisConfirmado: false });
      expect(a).toMatchObject({ permitido: false, visible: false, pedirPais: false });
    });
  });

  describe('lanzamiento oficial simulado', () => {
    const lanzado = { lanzamientoOficial: true };

    it('un negocio colombiano confirmado entra', () => {
      const a = accesoFacturacion({ ...lanzado, tenantId: OTRO_CO, country: 'co', paisConfirmado: true });
      expect(a).toMatchObject({ permitido: true, visible: true, motivo: 'lanzamiento' });
    });

    it('un negocio de otro país sigue solo con Fidelización', () => {
      const a = accesoFacturacion({ ...lanzado, tenantId: OTRO_MX, country: 'MX', paisConfirmado: true });
      expect(a).toMatchObject({ permitido: false, visible: false, motivo: 'pais-no-colombia' });
    });

    it('sin país confirmado no entra: ve la opción y se le pide confirmar el país', () => {
      // Tenant.country es «CO» por defecto: no prueba nada hasta que lo confirme.
      const a = accesoFacturacion({ ...lanzado, tenantId: SIN_PAIS, country: 'CO', paisConfirmado: false });
      expect(a).toMatchObject({ permitido: false, visible: true, pedirPais: true, motivo: 'pais-sin-confirmar' });
    });

    it('Nudo Session sigue entrando', () => {
      expect(accesoFacturacion({ ...lanzado, tenantId: NUDO, country: 'CO', paisConfirmado: false }).permitido).toBe(true);
    });

    it('de los cuatro casos, solo entran los colombianos', () => {
      const casos = [
        { tenantId: NUDO, country: 'CO', paisConfirmado: true },
        { tenantId: OTRO_CO, country: 'CO', paisConfirmado: true },
        { tenantId: OTRO_MX, country: 'MX', paisConfirmado: true },
        { tenantId: SIN_PAIS, country: 'CO', paisConfirmado: false },
      ];
      const entran = casos.filter((c) => accesoFacturacion({ ...c, ...lanzado }).permitido).map((c) => c.tenantId);
      expect(entran).toEqual([NUDO, OTRO_CO]);
    });
  });
});
