import { describe, expect, it } from 'vitest';
import { negocioSuspendido } from './negocio-suspendido';
import { AutomationsService } from '../../automations/automations.service';

const prismaCon = (t: { status: string } | null) => ({
  tenant: { findUnique: async () => t },
});

describe('negocio suspendido no le escribe a sus clientes (2026-12-24)', () => {
  it('SUSPENDED, inexistente o sin id → suspendido', async () => {
    expect(await negocioSuspendido(prismaCon({ status: 'SUSPENDED' }), 't')).toBe(true);
    expect(await negocioSuspendido(prismaCon(null), 't')).toBe(true);
    expect(await negocioSuspendido(prismaCon({ status: 'ACTIVE' }), null)).toBe(true);
  });

  it('ACTIVE y TRIAL envían', async () => {
    expect(await negocioSuspendido(prismaCon({ status: 'ACTIVE' }), 't')).toBe(false);
    expect(await negocioSuspendido(prismaCon({ status: 'TRIAL' }), 't')).toBe(false);
  });

  it('la automatización de un negocio suspendido no envía push (El Arrayán)', async () => {
    const s = Object.create(AutomationsService.prototype) as any;
    let creadas = 0;
    s.prisma = {
      tenant: { findUnique: async () => ({ status: 'SUSPENDED' }) },
      notification: { create: async () => { creadas++; return { id: 'n' }; } },
    };
    s.logger = { warn: () => undefined, log: () => undefined };
    const r = await s.executeAction(
      { type: 'SEND_PUSH', title: 'Feliz cumpleaños', body: 'Ven' },
      { tenantId: 't', customerId: 'c' },
      'regla',
    );
    expect(r).toEqual({ estado: 'skipped', motivo: 'negocio_suspendido' });
    expect(creadas).toBe(0);
  });
});
