import { describe, expect, it, vi } from 'vitest';
import { ExpenseService } from './expense.service';

/**
 * Javier (2026-12-03): los costos operativos se editan mientras el mes NO esté
 * cerrado. Un mes cerrado (hay FinancialClose) se bloquea; al reabrirlo (se
 * borra el cierre) vuelve a editarse. El candado vive en el servicio.
 */
function servicio(cerrado: boolean) {
  const svc = Object.create(ExpenseService.prototype) as any;
  svc.prisma = {
    recurringExpense: { findUnique: vi.fn(async () => ({ id: 'g1' })) },
    financialClose: { findFirst: vi.fn(async () => (cerrado ? { id: 'close' } : null)) },
    setting: { upsert: vi.fn(async () => ({})) },
  };
  return svc;
}

describe('gastos operativos · candado por cierre del mes', () => {
  it('con el mes ABIERTO deja dar de baja un gasto', async () => {
    const svc = servicio(false);
    const r = await svc.darDeBajaDesde('g1', '2026-11');
    expect(r.ok).toBe(true);
    expect(svc.prisma.setting.upsert).toHaveBeenCalledOnce();
  });

  it('con el mes CERRADO no deja dar de baja', async () => {
    const svc = servicio(true);
    await expect(svc.darDeBajaDesde('g1', '2026-11')).rejects.toThrow(/cerrado/);
    expect(svc.prisma.setting.upsert).not.toHaveBeenCalled();
  });

  it('un mes pasado pero ABIERTO también se puede dar de baja (ya no se exige el mes en curso)', async () => {
    const svc = servicio(false);
    const r = await svc.darDeBajaDesde('g1', '2026-06');
    expect(r.ok).toBe(true);
  });
});
