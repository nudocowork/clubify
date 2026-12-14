import { describe, it, expect } from 'vitest';
import { AdicionalesService } from './adicionales.service';

/**
 * Editar un adicional de la biblioteca llega a los productos que lo tienen.
 * Caso real: Konys subió «Agranda tu cono XXL» de 12.000 a 16.000 y sus 19
 * productos siguieron cobrando 12.000 (2026-12-14).
 */

type Extra = { id: string; productId: string; tenantId: string; name: string; price: number; isAvailable: boolean };

function montar() {
  const adicionales = new Map<string, any>([
    ['cono', { id: 'cono', tenantId: 'konys', name: 'Agranda tu cono XXL', price: 12000, isActive: true }],
    ['papas4', { id: 'papas4', tenantId: 'extreme', name: 'Papas Enchuladas', price: 4000, isActive: true }],
  ]);
  const extras: Extra[] = [
    ...Array.from({ length: 3 }, (_, i) => ({ id: `c${i}`, productId: `p${i}`, tenantId: 'konys', name: 'Agranda tu cono XXL', price: 12000, isAvailable: true })),
    // Otro negocio con el mismo nombre y precio: no se toca.
    { id: 'otro', productId: 'x', tenantId: 'otro', name: 'Agranda tu cono XXL', price: 12000, isAvailable: true },
    // Mismo negocio, mismo nombre, precio puesto a mano: no es la copia.
    { id: 'mano', productId: 'p9', tenantId: 'konys', name: 'Agranda tu cono XXL', price: 15000, isAvailable: true },
    // Extreme House: dos adicionales del mismo nombre a distinto precio.
    { id: 'e4', productId: 'e1', tenantId: 'extreme', name: 'Papas Enchuladas', price: 4000, isAvailable: true },
    { id: 'e6', productId: 'e2', tenantId: 'extreme', name: 'Papas Enchuladas', price: 6000, isAvailable: true },
  ];
  const coincide = (e: Extra, w: any) =>
    e.tenantId === w.product.tenantId && e.name === w.name && Number(e.price) === Number(w.price);
  const prisma: any = {
    adicional: {
      findUnique: async ({ where }: any) => adicionales.get(where.id) ?? null,
      update: async ({ where, data }: any) => Object.assign(adicionales.get(where.id), data),
      delete: async ({ where }: any) => {
        const a = adicionales.get(where.id);
        adicionales.delete(where.id);
        return a;
      },
    },
    productExtra: {
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const e of extras) if (coincide(e, where)) { Object.assign(e, data); count++; }
        return { count };
      },
      deleteMany: async ({ where }: any) => {
        const antes = extras.length;
        for (let i = extras.length - 1; i >= 0; i--) if (coincide(extras[i], where)) extras.splice(i, 1);
        return { count: antes - extras.length };
      },
    },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  const svc = new AdicionalesService(prisma);
  const dueno = (tenantId: string) => ({ role: 'TENANT_OWNER', tenantId }) as any;
  return { svc, extras, dueno };
}

describe('adicionales: los cambios llegan a los productos', () => {
  it('Konys: subir el precio actualiza los productos que lo tienen', async () => {
    const m = montar();
    const r = await m.svc.update(m.dueno('konys'), 'cono', { price: 16000 });
    expect(r.productosActualizados).toBe(3);
    expect(m.extras.filter((e) => e.id.startsWith('c')).map((e) => e.price)).toEqual([16000, 16000, 16000]);
  });

  it('no toca otro negocio ni el extra con precio puesto a mano', async () => {
    const m = montar();
    await m.svc.update(m.dueno('konys'), 'cono', { price: 16000, name: 'Cono XXL' });
    expect(m.extras.find((e) => e.id === 'otro')).toMatchObject({ price: 12000, name: 'Agranda tu cono XXL' });
    expect(m.extras.find((e) => e.id === 'mano')).toMatchObject({ price: 15000, name: 'Agranda tu cono XXL' });
  });

  it('renombrar cambia el nombre en los productos', async () => {
    const m = montar();
    await m.svc.update(m.dueno('konys'), 'cono', { name: 'Cono XXL' });
    expect(m.extras.filter((e) => e.id.startsWith('c')).every((e) => e.name === 'Cono XXL')).toBe(true);
  });

  it('desactivarlo lo deja no disponible en los productos', async () => {
    const m = montar();
    await m.svc.update(m.dueno('konys'), 'cono', { isActive: false });
    expect(m.extras.filter((e) => e.id.startsWith('c')).every((e) => !e.isAvailable)).toBe(true);
  });

  it('Extreme House: dos adicionales del mismo nombre no se pisan', async () => {
    const m = montar();
    await m.svc.update(m.dueno('extreme'), 'papas4', { price: 4500 });
    expect(m.extras.find((e) => e.id === 'e4')!.price).toBe(4500);
    expect(m.extras.find((e) => e.id === 'e6')!.price).toBe(6000);
  });

  it('guardar sin cambios no toca productos', async () => {
    const m = montar();
    const r = await m.svc.update(m.dueno('konys'), 'cono', { name: 'Agranda tu cono XXL', price: 12000 });
    expect(r.productosActualizados).toBe(0);
  });

  it('borrarlo lo quita de los productos', async () => {
    const m = montar();
    const r = await m.svc.remove(m.dueno('konys'), 'cono');
    expect(r.productosActualizados).toBe(3);
    expect(m.extras.map((e) => e.id)).toEqual(['otro', 'mano', 'e4', 'e6']);
  });

  it('otro negocio no puede editarlo', async () => {
    const m = montar();
    await expect(m.svc.update(m.dueno('otro'), 'cono', { price: 1 })).rejects.toThrow();
  });
});
