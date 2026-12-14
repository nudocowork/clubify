import { describe, it, expect } from 'vitest';
import { TenantsService } from './tenants.service';

/**
 * El alta manual de negocios («Nuevo negocio» en el panel) guarda el país.
 *
 * EL FALLO (2026-12-14): el formulario no preguntaba el país y todo negocio
 * creado a mano nacía con el «CO» por defecto de la columna, sin confirmar.
 * Clubify Facturación es solo para Colombia (`facturacion/acceso-facturacion.ts`),
 * así que un negocio de México creado a mano pasaba por colombiano. Ahora se
 * guarda como en /activar: `Tenant.country` + la fila de `PaisConfirmado`.
 */

function montar() {
  const creados: any[] = [];
  const confirmados: any[] = [];
  const prisma: any = {
    user: { findUnique: async () => null },
    tenant: {
      findUnique: async () => null, // slug libre
      create: async ({ data }: any) => {
        creados.push(data);
        return { id: 't1', status: 'TRIAL', whiteLabelId: 'wl-clubify', users: [], plan: null, ...data };
      },
    },
    whiteLabel: { findFirst: async () => ({ id: 'wl-clubify' }), findUnique: async () => null },
    paisConfirmado: {
      create: async ({ data }: any) => {
        confirmados.push(data);
        return data;
      },
    },
  };
  const deps: any[] = [
    prisma,
    { hashPassword: async () => 'hash' }, // auth
    {}, // jwt
    { log: () => undefined }, // audit
    {}, // referrals
    {}, // queue
    {}, // growBusiness
    {}, // recalc
    { emitBusinessActivated: async () => undefined, crearClienteEnOnboarding: async () => undefined },
    {}, // incomeRecord
  ];
  const svc = new (TenantsService as any)(...deps) as TenantsService;
  return { svc, creados, confirmados };
}

const base = { brandName: 'Café Nuevo', email: 'duena@cafe.co', ownerFullName: 'Dueña', planId: 'plan' };

describe('TenantsService.create: el país del negocio', () => {
  it('Colombia queda en el negocio y confirmado por el admin', async () => {
    const { svc, creados, confirmados } = montar();
    await svc.create({ ...base, country: 'co' });
    expect(creados[0].country).toBe('CO');
    expect(confirmados).toEqual([{ tenantId: 't1', country: 'CO', origen: 'admin' }]);
  });

  it('otro país no queda como Colombia', async () => {
    const { svc, creados, confirmados } = montar();
    await svc.create({ ...base, country: 'MX' });
    expect(creados[0].country).toBe('MX');
    expect(confirmados[0].country).toBe('MX');
  });

  it('sin país válido no se inventa ni se confirma nada', async () => {
    const { svc, creados, confirmados } = montar();
    await svc.create({ ...base, country: 'Colombia' });
    expect('country' in creados[0]).toBe(false);
    expect(confirmados).toEqual([]);
  });

  it('si la confirmación falla, el negocio se crea igual', async () => {
    const { svc } = montar();
    (svc as any).prisma.paisConfirmado.create = async () => {
      throw new Error('relation "PaisConfirmado" does not exist');
    };
    const r = await svc.create({ ...base, country: 'CO' });
    expect(r.tenant.id).toBe('t1');
  });
});
