import { describe, it, expect, vi } from 'vitest';
import { AutomationsService } from './automations.service';
import { BIENVENIDA_CADUCA_MS } from './bienvenida-en-espera';

/**
 * Bienvenidas que «se activan pero no llegan» (2026-12-07). Medido en 14 días:
 * 666 entregadas, 180 caducadas. Las caducadas eran casi todas de clientes que
 * nunca agregaron la tarjeta, pero dos defectos nuestros sumaban:
 *  - el cron traía las 100 pendientes MÁS VIEJAS y luego miraba cuáles estaban
 *    listas: las de quien nunca instala tapaban a las listas (máx. 30 h tarde);
 *  - a las 48 h caducaba, y quien agregaba la tarjeta al tercer día no recibía
 *    nada justo cuando la estrenaba.
 */
function montar(listas: string[]) {
  const empujes: string[] = [];
  const prisma: any = {
    $queryRaw: vi.fn(async () => listas.map((id) => ({ id }))),
    notification: {
      findMany: vi.fn(async () =>
        listas.map((id) => ({
          id,
          tenantId: 't1',
          customerId: `c-${id}`,
          title: 'Bienvenido',
          body: 'Tu tarjeta está activa',
          stats: { pendiente: 'bienvenida', ruleId: 'r1' },
        })),
      ),
      updateMany: vi.fn(async () => ({ count: 1 })),
      update: vi.fn(async () => ({})),
      create: vi.fn(async (a: any) => ({ id: 'n-nueva', ...a.data })),
    },
    pass: {
      findMany: vi.fn(async () => [
        { id: 'p1', walletPlatform: 'APPLE', walletInstalledAt: new Date(), _count: { walletDevices: 1 } },
      ]),
      update: vi.fn(async () => ({})),
    },
    tenant: { findUnique: vi.fn(async () => ({ brandName: 'Sugar Kiss', name: 'sugar' })) },
  };
  const wallet = {
    pushPassUpdate: vi.fn(async (id: string) => {
      empujes.push(id);
      return { sent: 1 };
    }),
  };
  const svc = new AutomationsService(
    prisma,
    {} as any,
    wallet as any,
    {} as any,
    { inscribirPorEvento: async () => {}, diasDeInactividadExtra: async () => [] } as any,
  );
  return { svc, prisma, empujes, wallet };
}

describe('entrega de bienvenidas en espera', () => {
  it('sin ninguna lista en la base, no recorre pendientes una por una', async () => {
    const m = montar([]);
    await m.svc.entregarBienvenidasEnEspera();
    expect(m.prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(m.prisma.notification.findMany).not.toHaveBeenCalled();
    expect(m.prisma.pass.findMany).not.toHaveBeenCalled();
  });

  it('entrega las que la base marca listas', async () => {
    const m = montar(['n1', 'n2']);
    await m.svc.entregarBienvenidasEnEspera();
    expect(m.empujes).toHaveLength(2);
    expect(m.prisma.notification.updateMany).toHaveBeenCalledTimes(2);
  });

  it('la bienvenida aguanta una semana sin instalar, no 48 h', () => {
    expect(BIENVENIDA_CADUCA_MS).toBe(7 * 24 * 60 * 60 * 1000);
  });
});

describe('push de automatización con título vacío', () => {
  it('se firma con el nombre del negocio', async () => {
    const m = montar([]);
    m.prisma.pass.findMany = vi.fn(async () => [{ id: 'p1' }]);
    await (m.svc as any).executeAction(
      { type: 'SEND_PUSH', title: '   ', body: 'Feliz cumpleaños' },
      { tenantId: 't1', customerId: 'c1' },
      'r1',
    );
    expect(m.prisma.notification.create.mock.calls[0][0].data.title).toBe('Sugar Kiss');
    expect(m.wallet.pushPassUpdate).toHaveBeenCalledWith('p1', {
      message: { header: 'Sugar Kiss', body: 'Feliz cumpleaños' },
    });
  });
});
