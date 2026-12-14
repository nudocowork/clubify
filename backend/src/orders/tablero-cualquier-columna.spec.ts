import { describe, it, expect, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import { OrdersService } from './orders.service';
import { horasDelCambio, primeraVezEn, transicionPermitida } from './transiciones-del-tablero';
import type { AuthUser } from '../common/decorators/current-user.decorator';

/**
 * El tablero deja mover un pedido a cualquier columna (Javier, 2026-12-14),
 * pero lo que el cliente recibe sale una sola vez por paso: devolver un pedido
 * y volverlo a avanzar no le escribe dos veces ni le da dos sellos.
 */

const DUENO: AuthUser = { id: 'u1', email: 'dueno@negocio.co', role: 'TENANT_OWNER' as any, tenantId: 't1' };

function montar(inicial: Record<string, any> = {}) {
  const fila: Record<string, any> = {
    id: 'o1',
    tenantId: 't1',
    customerId: 'c1',
    code: 'ABC123',
    status: 'PENDING',
    fulfillment: 'DELIVERY',
    total: 25000,
    locationId: null,
    confirmedAt: null,
    readyAt: null,
    deliveredAt: null,
    ...inicial,
  };
  const prisma = {
    fila,
    order: {
      findUnique: vi.fn(async () => ({ ...fila, customer: {}, events: [], location: null, delivery: null })),
      updateMany: vi.fn(async ({ where, data }: any) => {
        if (where.id !== fila.id || (where.status && where.status !== fila.status)) return { count: 0 };
        Object.assign(fila, data);
        return { count: 1 };
      }),
    },
    tenant: { findUnique: vi.fn(async () => ({ status: 'ACTIVE', deliveryAlertsEnabled: false })) },
    orderEvent: { create: vi.fn(async () => ({})) },
    event: { create: vi.fn(async () => ({})) },
    card: { findMany: vi.fn(async () => []) },
    stamp: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
  };
  const automations = { emit: vi.fn(async () => undefined) };
  const customerOrderSms = { notify: vi.fn(async () => undefined) };
  const delivery = {
    ensureForOrder: vi.fn(async () => undefined),
    notifyCompanyReadyForPickup: vi.fn(async () => undefined),
    markDelivered: vi.fn(async () => undefined),
    markCancelled: vi.fn(async () => undefined),
  };
  const svc = new OrdersService(
    prisma as any, null as any, null as any, automations as any,
    { broadcastOrderUpsert: vi.fn() } as any, { send: vi.fn(async () => undefined) } as any,
    { pushPassUpdate: vi.fn(async () => undefined) } as any, null as any, null as any, null as any,
    delivery as any, customerOrderSms as any, null as any, null as any,
  );
  const stampSpy = vi.spyOn(svc as any, 'autoStampOnDelivered').mockResolvedValue(undefined);
  return { svc, prisma, automations, customerOrderSms, delivery, stampSpy };
}

describe('mover un pedido a cualquier columna', () => {
  it('saltar de Nuevo a Entregado se puede y deja las horas de los pasos saltados', async () => {
    const m = montar();
    await m.svc.setStatus(DUENO, 'o1', 'DELIVERED');
    expect(m.prisma.fila.status).toBe('DELIVERED');
    expect(m.prisma.fila.confirmedAt).toBeInstanceOf(Date);
    expect(m.prisma.fila.readyAt).toBeInstanceOf(Date);
    expect(m.prisma.fila.deliveredAt).toBeInstanceOf(Date);
    // Es la primera entrega: sus efectos salen.
    expect(m.stampSpy).toHaveBeenCalledTimes(1);
    expect(m.delivery.markDelivered).toHaveBeenCalledTimes(1);
    expect(m.customerOrderSms.notify).toHaveBeenCalledTimes(1);
  });

  it('devolver de Listo a Confirmado se puede y no le escribe nada al cliente', async () => {
    const antes = new Date('2026-12-14T15:00:00Z');
    const m = montar({ status: 'READY', confirmedAt: antes, readyAt: antes });
    await m.svc.setStatus(DUENO, 'o1', 'CONFIRMED');
    expect(m.prisma.fila.status).toBe('CONFIRMED');
    expect(m.prisma.fila.confirmedAt).toBe(antes);
    expect(m.automations.emit).not.toHaveBeenCalled();
    expect(m.customerOrderSms.notify).not.toHaveBeenCalled();
    expect(m.prisma.event.create).not.toHaveBeenCalled();
    expect(m.prisma.orderEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ metadata: { from: 'READY', to: 'CONFIRMED', repetido: true } }) }),
    );
  });

  it('devolverlo y volverlo a avanzar no repite el «listo» ni avisa otra vez al domicilio', async () => {
    const m = montar();
    await m.svc.setStatus(DUENO, 'o1', 'CONFIRMED');
    await m.svc.setStatus(DUENO, 'o1', 'READY');
    await m.svc.setStatus(DUENO, 'o1', 'CONFIRMED');
    await m.svc.setStatus(DUENO, 'o1', 'READY');
    expect(m.customerOrderSms.notify).toHaveBeenCalledTimes(2); // un confirmado y un listo
    expect(m.delivery.ensureForOrder).toHaveBeenCalledTimes(1);
  });

  it('sacar un pedido de Entregados y volver a entregarlo no da un segundo sello', async () => {
    const m = montar();
    await m.svc.setStatus(DUENO, 'o1', 'DELIVERED');
    await m.svc.setStatus(DUENO, 'o1', 'READY');
    await m.svc.setStatus(DUENO, 'o1', 'DELIVERED');
    expect(m.prisma.fila.status).toBe('DELIVERED');
    expect(m.stampSpy).toHaveBeenCalledTimes(1);
    expect(m.delivery.markDelivered).toHaveBeenCalledTimes(1);
    const entregas = m.automations.emit.mock.calls.filter((c: any[]) => c[0] === 'ORDER_DELIVERED');
    expect(entregas).toHaveLength(1);
  });

  it('un pedido cancelado no se mueve a ninguna columna', async () => {
    const m = montar({ status: 'CANCELLED' });
    await expect(m.svc.setStatus(DUENO, 'o1', 'PENDING')).rejects.toThrow(BadRequestException);
    expect(m.prisma.fila.status).toBe('CANCELLED');
  });

  it('un pedido entregado no se cancela', async () => {
    const m = montar({ status: 'DELIVERED', deliveredAt: new Date() });
    await expect(m.svc.setStatus(DUENO, 'o1', 'CANCELLED')).rejects.toThrow(BadRequestException);
  });
});

describe('reglas puras del tablero', () => {
  it('entre las cuatro columnas, cualquier movimiento', () => {
    const cols = ['PENDING', 'CONFIRMED', 'READY', 'DELIVERED'] as const;
    for (const a of cols) for (const b of cols) expect(transicionPermitida(a, b)).toBe(a !== b);
  });

  it('cancelar: desde todo menos entregado; desde cancelado, nada', () => {
    expect(transicionPermitida('PENDING', 'CANCELLED')).toBe(true);
    expect(transicionPermitida('READY', 'CANCELLED')).toBe(true);
    expect(transicionPermitida('DELIVERED', 'CANCELLED')).toBe(false);
    expect(transicionPermitida('CANCELLED', 'CONFIRMED')).toBe(false);
  });

  it('las horas no se pisan y devolver no borra ninguna', () => {
    const t0 = new Date('2026-12-14T10:00:00Z');
    const ahora = new Date('2026-12-14T11:00:00Z');
    expect(horasDelCambio({ status: 'READY', confirmedAt: t0, readyAt: t0 }, 'DELIVERED', ahora)).toEqual({ deliveredAt: ahora });
    expect(horasDelCambio({ status: 'DELIVERED', confirmedAt: t0, readyAt: t0, deliveredAt: t0 }, 'PENDING', ahora)).toEqual({});
    expect(primeraVezEn({ status: 'PENDING', confirmedAt: t0 }, 'CONFIRMED')).toBe(false);
    expect(primeraVezEn({ status: 'PENDING' }, 'READY')).toBe(true);
  });
});
