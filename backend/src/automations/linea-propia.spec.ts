import { describe, expect, it } from 'vitest';
import { AutomationsService } from './automations.service';

/**
 * CANDADO (Javier, 2026-12-24): una automatización solo escribe al cliente por
 * la línea PROPIA del negocio. Antes caía a la subcuenta de la marca, que en
 * Clubify es la línea de Clubify, y Extreme House y PRIMOR mandaban por ahí
 * «sigue sumando sellos» y cumpleaños a sus clientes.
 */
function servicio(tenant: Record<string, unknown> | null) {
  const s = Object.create(AutomationsService.prototype) as AutomationsService;
  (s as any).prisma = {
    tenant: {
      findUnique: async (args: any) => {
        // Si alguien vuelve a pedir la marca, es que volvió el respaldo.
        expect(args.select.whiteLabel).toBeUndefined();
        return tenant;
      },
    },
  };
  return s;
}

describe('línea de envío de las automatizaciones', () => {
  it('sin conexión propia NO hay línea, aunque la marca tenga subcuenta', async () => {
    const s = servicio({
      growBusinessLocationId: null,
      growBusinessApiKey: null,
      growBusinessSwitchNumber: null,
      whiteLabel: { growBusinessLocationId: 'ANHzFDaLU8zKeA3nFCBk', growBusinessApiKey: 'x' },
    });
    expect(await s.tieneLineaSms('t1')).toBe(false);
  });

  it('con conexión propia sí hay línea', async () => {
    const s = servicio({
      growBusinessLocationId: 'propia',
      growBusinessApiKey: 'k',
      growBusinessSwitchNumber: null,
    });
    expect(await s.tieneLineaSms('t1')).toBe(true);
  });

  it('negocio que no existe: no hay línea', async () => {
    expect(await servicio(null).tieneLineaSms('t1')).toBe(false);
  });
});
