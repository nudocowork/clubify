import { describe, expect, it, vi } from 'vitest';
import { CustomersService } from './customers.service';

function armar(tenantId = 't1') {
  const cliente = {
    id: 'c1',
    tenantId,
    fullName: 'Melissa Prueba',
    phone: '+573001112233',
    email: 'm@x.co',
    createdAt: new Date('2026-11-01T10:00:00Z'),
    totalOrdersCount: 2,
    passes: [
      {
        id: 'p1',
        status: 'ACTIVE',
        stampsCount: 7,
        pointsBalance: '0',
        visitsCount: 7,
        issuedAt: new Date('2026-11-01T10:00:00Z'),
        card: { name: 'Tarjeta de sellos' },
      },
    ],
    stamps: [],
  };
  const orden: string[] = [];
  const tx = {
    auditLog: { create: vi.fn(async () => orden.push('audit')) },
    cart: { updateMany: vi.fn(async () => ({})) },
    message: { updateMany: vi.fn(async () => ({})) },
    order: { deleteMany: vi.fn(async () => ({})) },
    customer: { delete: vi.fn(async () => orden.push('delete')) },
  };
  const prisma = {
    customer: { findUnique: vi.fn(async () => cliente) },
    order: { findMany: vi.fn(async () => []) },
    $transaction: vi.fn(async (fn: any) => fn(tx)),
  };
  const svc = new CustomersService(prisma as any, {} as any, {} as any);
  return { svc, tx, orden };
}

describe('eliminar cliente deja constancia', () => {
  it('registra quién la borró, su contacto y los sellos de cada tarjeta, antes de borrar', async () => {
    const { svc, tx, orden } = armar();
    await svc.remove({ id: 'u1', role: 'TENANT_OWNER', tenantId: 't1' } as any, 'c1');

    expect(orden).toEqual(['audit', 'delete']);
    const data = (tx.auditLog.create.mock.calls[0] as any)[0].data;
    expect(data).toMatchObject({
      actorId: 'u1',
      tenantId: 't1',
      action: 'customer.deleted',
      resource: 'customer:c1',
    });
    expect(data.metadata).toMatchObject({
      fullName: 'Melissa Prueba',
      phone: '+573001112233',
      email: 'm@x.co',
      pases: [{ tarjeta: 'Tarjeta de sellos', sellos: 7, estado: 'ACTIVE' }],
    });
    expect(data.metadata.suplantadoPor).toBeUndefined();
  });

  it('si un admin entró como el negocio, queda quién fue de verdad', async () => {
    const { svc, tx } = armar();
    await svc.remove(
      { id: 'u1', role: 'TENANT_OWNER', tenantId: 't1', impersonatedBy: 'admin9' } as any,
      'c1',
    );
    expect((tx.auditLog.create.mock.calls[0] as any)[0].data.metadata.suplantadoPor).toBe('admin9');
  });

  it('si no se puede escribir la constancia, no se borra', async () => {
    const { svc, tx } = armar();
    tx.auditLog.create.mockRejectedValueOnce(new Error('db'));
    await expect(
      svc.remove({ id: 'u1', role: 'TENANT_OWNER', tenantId: 't1' } as any, 'c1'),
    ).rejects.toThrow('db');
    expect(tx.customer.delete).not.toHaveBeenCalled();
  });

  it('otro negocio no puede borrarla (ni deja constancia)', async () => {
    const { svc, tx } = armar('otro');
    await expect(
      svc.remove({ id: 'u1', role: 'TENANT_OWNER', tenantId: 't1' } as any, 'c1'),
    ).rejects.toThrow();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});
