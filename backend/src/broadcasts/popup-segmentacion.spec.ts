import { describe, it, expect } from 'vitest';
import { BroadcastsService, rutaCasa } from './broadcasts.service';
import type { AuthUser } from '../common/decorators/current-user.decorator';

/**
 * Segmentación de popups: a qué negocios, en qué módulo y cuántas veces.
 *
 * Nació para poder probar un aviso en un negocio de prueba antes de
 * soltarlo a todos. Lo que no se puede romper: un aviso dirigido a OTRO
 * negocio no sale nunca, y un popup sin segmentar se porta como siempre.
 */

type Pieza = {
  id: string;
  createdAt: Date;
  tenantIds?: string[];
  modulo?: string | null;
  vecesMax?: number;
};

function prismaFalso(opts: {
  piezas?: Pieza[];
  ultimaLectura?: Date | null;
  pieza?: any;
  vecesTrasCerrar?: number;
}) {
  const lecturas: string[] = [];
  return {
    lecturas,
    prisma: {
      broadcast: {
        findMany: async () => opts.piezas ?? [],
        findUnique: async () => opts.pieza,
      },
      broadcastRead: {
        findMany: async () => [],
        findFirst: async () =>
          opts.ultimaLectura ? { readAt: opts.ultimaLectura } : null,
        upsert: async (a: any) => {
          lecturas.push(a.create.broadcastId);
          return {};
        },
      },
      broadcastVista: {
        upsert: async () => ({ veces: opts.vecesTrasCerrar ?? 1 }),
      },
      setting: { findUnique: async () => null },
    } as any,
  };
}

const dueño = (tenantId: string | null = 't1'): AuthUser =>
  ({ id: 'u1', role: 'TENANT_OWNER', tenantId }) as any;

describe('popups · negocios concretos', () => {
  it('un aviso dirigido a otro negocio no sale', async () => {
    const { prisma } = prismaFalso({
      piezas: [{ id: 'b1', createdAt: new Date(), tenantIds: ['t2'] }],
    });
    const r = await new BroadcastsService(prisma).getPendingLoginPopupForUser(dueño('t1'));
    expect(r).toBeNull();
  });

  it('un aviso dirigido a mi negocio sale, aunque esté en descanso entre avisos', async () => {
    const { prisma } = prismaFalso({
      piezas: [{ id: 'b1', createdAt: new Date(), tenantIds: ['t1'] }],
      ultimaLectura: new Date(), // acabo de leer otro: el descanso bloquearía
    });
    const r = await new BroadcastsService(prisma).getPendingLoginPopupForUser(dueño('t1'));
    expect(r?.id).toBe('b1');
  });

  it('sin negocio en la sesión, uno dirigido no sale', async () => {
    const { prisma } = prismaFalso({
      piezas: [{ id: 'b1', createdAt: new Date(), tenantIds: ['t1'] }],
    });
    const r = await new BroadcastsService(prisma).getPendingLoginPopupForUser(dueño(null));
    expect(r).toBeNull();
  });

  it('el dirigido pasa delante de los generales', async () => {
    const { prisma } = prismaFalso({
      piezas: [
        { id: 'general', createdAt: new Date(2026, 0, 1), tenantIds: [] },
        { id: 'prueba', createdAt: new Date(2026, 0, 2), tenantIds: ['t1'] },
      ],
    });
    const r = await new BroadcastsService(prisma).getPendingLoginPopupForUser(dueño('t1'));
    expect(r?.id).toBe('prueba');
  });
});

describe('popups · módulo', () => {
  it('el dashboard solo casa consigo mismo', () => {
    expect(rutaCasa('/app', '/app')).toBe(true);
    expect(rutaCasa('/app', '/app/')).toBe(true);
    expect(rutaCasa('/app', '/app/cards')).toBe(false);
  });

  it('un módulo casa con sus subpáginas y no con vecinos de nombre parecido', () => {
    expect(rutaCasa('/app/reservations', '/app/reservations/plano')).toBe(true);
    expect(rutaCasa('/app/menu', '/app/menu-book')).toBe(false);
  });

  it('sin módulo sale en cualquier página', () => {
    expect(rutaCasa(null, '/app/orders')).toBe(true);
    expect(rutaCasa(null, null)).toBe(true);
  });

  it('un popup de otro módulo no tapa al que sí toca en esta página', async () => {
    const { prisma } = prismaFalso({
      piezas: [
        { id: 'tarjetas', createdAt: new Date(2026, 0, 1), modulo: '/app/cards' },
        { id: 'dash', createdAt: new Date(2026, 0, 2), modulo: '/app' },
      ],
    });
    const r = await new BroadcastsService(prisma).getPendingLoginPopupForUser(dueño(), '/app');
    expect(r?.id).toBe('dash');
  });
});

describe('popups · cuántas veces', () => {
  const vivo = {
    id: 'b1',
    audience: 'TENANTS',
    isActive: true,
    startsAt: null,
    endsAt: null,
    tenantIds: [],
  };

  it('con 3 veces, el primer cierre NO lo marca leído', async () => {
    const { prisma, lecturas } = prismaFalso({
      pieza: { ...vivo, vecesMax: 3 },
      vecesTrasCerrar: 1,
    });
    const r = await new BroadcastsService(prisma).markRead('b1', dueño());
    expect(r).toMatchObject({ quedan: 2 });
    expect(lecturas).toEqual([]);
  });

  it('al llegar al tope se marca leído y deja de salir', async () => {
    const { prisma, lecturas } = prismaFalso({
      pieza: { ...vivo, vecesMax: 3 },
      vecesTrasCerrar: 3,
    });
    await new BroadcastsService(prisma).markRead('b1', dueño());
    expect(lecturas).toEqual(['b1']);
  });

  it('con 1 vez (lo de siempre) se marca leído al primer cierre', async () => {
    const { prisma, lecturas } = prismaFalso({ pieza: { ...vivo, vecesMax: 1 } });
    await new BroadcastsService(prisma).markRead('b1', dueño());
    expect(lecturas).toEqual(['b1']);
  });

  it('un negocio fuera del objetivo no deja lectura', async () => {
    const { prisma, lecturas } = prismaFalso({
      pieza: { ...vivo, vecesMax: 1, tenantIds: ['t9'] },
    });
    const r = await new BroadcastsService(prisma).markRead('b1', dueño('t1'));
    expect(r).toMatchObject({ skipped: true });
    expect(lecturas).toEqual([]);
  });
});

describe('popups · quién los administra', () => {
  const svc = () =>
    new BroadcastsService({
      broadcast: { findMany: async () => [] },
    } as any);

  it('el MARKETING de Clubify puede listar y crear (Samu)', async () => {
    const u = { id: 'm1', role: 'MARKETING', whiteLabelId: null } as any;
    await expect(svc().list(u)).resolves.toEqual([]);
  });

  it('el MARKETING de otra marca blanca no', async () => {
    const u = { id: 'm2', role: 'MARKETING', whiteLabelId: 'sellea' } as any;
    await expect(svc().list(u)).rejects.toThrow();
  });

  it('un afiliado tampoco', async () => {
    const u = { id: 'a1', role: 'AFFILIATE_VENDOR', whiteLabelId: null } as any;
    await expect(svc().list(u)).rejects.toThrow();
  });
});
