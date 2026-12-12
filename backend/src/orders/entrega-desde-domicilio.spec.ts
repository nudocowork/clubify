import { describe, it, expect, vi } from 'vitest';
import { OrdersService } from './orders.service';

/**
 * CUANDO EL DOMICILIO SE ENTREGA, EL PEDIDO TAMBIÉN.
 *
 * Antes la sincronía solo iba de pedido a domicilio: si la empresa (o ahora el
 * domiciliario desde su enlace) marcaba «Entregado», el pedido del negocio se
 * quedaba en «Listo» para siempre. `entregarDesdeElDomicilio` lo cierra por los
 * mismos efectos que `setStatus`, sin sello automático y sin volver a marcar el
 * domicilio (eso sería el bucle pedido ↔ domicilio). No necesita base.
 */

function preparar(order: Record<string, unknown>) {
  const estado = { ...order };
  const prisma = {
    order: {
      findUnique: vi.fn(async () => ({ ...estado })),
      // Escritura condicional de verdad: solo si sigue en el estado leído.
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (where.status !== estado.status) return { count: 0 };
        Object.assign(estado, data);
        return { count: 1 };
      }),
    },
    orderEvent: { create: vi.fn(async () => ({})) },
    event: { create: vi.fn(async () => ({})) },
    tenant: { findUnique: vi.fn(async () => ({ deliveryAlertsEnabled: false })) },
    card: { findMany: vi.fn(async () => [{ id: 'card-1', type: 'STAMPS' }]) },
    stamp: { create: vi.fn(async () => ({})) },
  };
  const automations = { emit: vi.fn(async () => undefined) };
  const delivery = {
    ensureForOrder: vi.fn(async () => undefined),
    notifyCompanyReadyForPickup: vi.fn(async () => undefined),
    markDelivered: vi.fn(async () => undefined),
    markCancelled: vi.fn(async () => undefined),
    alEntregarElDomicilio: vi.fn(),
  };
  const svc = new OrdersService(
    prisma as any,
    {} as any,
    {} as any,
    automations as any,
    { broadcastOrderUpsert: vi.fn() } as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    {} as any,
    delivery as any,
    { notify: vi.fn(async () => undefined) } as any,
    {} as any,
    {} as any,
  );
  // broadcast toca medio servicio; aquí no es lo que se prueba.
  (svc as any).broadcast = vi.fn(async () => undefined);
  const autoStamp = vi.spyOn(svc as any, 'autoStampOnDelivered');
  return { svc, prisma, automations, delivery, estado, autoStamp };
}

const PEDIDO = {
  id: 'o1',
  tenantId: 't1',
  customerId: 'c1',
  code: 'AB12CD',
  status: 'READY',
  total: 30000,
  fulfillment: 'DELIVERY',
  confirmedAt: new Date('2026-12-12T15:00:00Z'),
  readyAt: new Date('2026-12-12T15:20:00Z'),
};

describe('entregar el pedido desde el domicilio', () => {
  it('READY → DELIVERED con los efectos de siempre, sin sello y sin re-marcar el domicilio', async () => {
    const { svc, estado, automations, delivery, prisma, autoStamp } = preparar(PEDIDO);
    const r = await svc.entregarDesdeElDomicilio('o1', {
      actorId: null,
      etiqueta: 'Pedro (domiciliario, ABC12D)',
    });
    expect(r).toBe('entregado');
    expect(estado.status).toBe('DELIVERED');
    expect(automations.emit).toHaveBeenCalledWith(
      'ORDER_DELIVERED',
      expect.objectContaining({ orderId: 'o1', customerId: 'c1' }),
    );
    expect(autoStamp).not.toHaveBeenCalled();
    expect(delivery.markDelivered).not.toHaveBeenCalled();
    expect(prisma.orderEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorId: null,
        metadata: expect.objectContaining({ via: 'domicilio', por: 'Pedro (domiciliario, ABC12D)' }),
      }),
    });
  });

  it('si la cocina no tocó «Listo», igual se cierra y los pasos quedan con hora', async () => {
    const { svc, estado } = preparar({ ...PEDIDO, status: 'CONFIRMED', readyAt: null });
    await svc.entregarDesdeElDomicilio('o1', { actorId: null, etiqueta: 'x' });
    expect(estado.status).toBe('DELIVERED');
    expect(estado.readyAt).toBeInstanceOf(Date);
  });

  it('un pedido ya entregado o cancelado no se toca ni repite efectos', async () => {
    for (const status of ['DELIVERED', 'CANCELLED']) {
      const { svc, prisma, automations } = preparar({ ...PEDIDO, status });
      expect(await svc.entregarDesdeElDomicilio('o1', { actorId: null, etiqueta: 'x' })).toBe(
        'ya-estaba',
      );
      expect(prisma.order.updateMany).not.toHaveBeenCalled();
      expect(automations.emit).not.toHaveBeenCalled();
    }
  });

  it('el negocio que marca entregado desde su panel sigue marcando el domicilio', async () => {
    const { svc, delivery } = preparar(PEDIDO);
    (svc as any).get = vi.fn(async () => ({ ...PEDIDO }));
    (svc as any).assertTenantActive = vi.fn(async () => undefined);
    await svc.setStatus({ id: 'u1', role: 'OWNER', tenantId: 't1' } as any, 'o1', 'DELIVERED');
    expect(delivery.markDelivered).toHaveBeenCalledWith('o1');
  });

  it('al arrancar se engancha a la entrega del domicilio', () => {
    const { svc, delivery } = preparar(PEDIDO);
    svc.onModuleInit();
    expect(delivery.alEntregarElDomicilio).toHaveBeenCalledTimes(1);
  });
});
