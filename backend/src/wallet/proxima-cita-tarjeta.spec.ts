import { describe, expect, it, vi } from 'vitest';
import { proximaCitaDeLaTarjeta, textosDeProximaCita } from './pase-en-espera';

/**
 * Quien ya tiene tarjeta ve su cita EN la tarjeta (NUDO SESSION, 2026-12-07:
 * agendaba con tarjeta, le llegaba el aviso y en la tarjeta no veía nada).
 */
const AHORA = new Date('2026-12-07T14:00:00Z'); // 9:00 en Bogotá
const CITA = {
  status: 'confirmed',
  startAt: new Date('2026-12-07T16:15:00Z'), // 11:15 en Bogotá
  providerId: 'p1',
  service: { name: 'Barba y corte' },
};

function prisma(cita: any) {
  return {
    appointment: { findFirst: vi.fn(async () => cita) },
    serviceProvider: { findUnique: vi.fn(async () => ({ name: 'Andrés' })) },
  };
}
const pase = (extra: any = {}) => ({
  tenantId: 't1',
  customerId: 'c1',
  card: { type: 'STAMPS', clubPlanId: null, convenioId: null },
  tenant: { serviceReservationsEnabled: true, timezone: 'America/Bogota' },
  ...extra,
});

describe('proximaCitaDeLaTarjeta', () => {
  it('pinta la cita pendiente con hora del negocio, servicio y profesional', async () => {
    const r = await proximaCitaDeLaTarjeta(prisma(CITA), pase(), AHORA);
    expect(r?.cuando).toMatch(/7/);
    expect(r?.cuando).toMatch(/11:15/);
    expect(r?.detalle).toBe('Barba y corte · con Andrés');
  });

  it('sin cita pendiente, nada', async () => {
    expect(await proximaCitaDeLaTarjeta(prisma(null), pase(), AHORA)).toBeNull();
  });

  it('una cita completada no sale', async () => {
    const r = await proximaCitaDeLaTarjeta(prisma({ ...CITA, status: 'completed' }), pase(), AHORA);
    expect(r).toBeNull();
  });

  it('sin citas encendidas ni siquiera consulta', async () => {
    const p = prisma(CITA);
    const r = await proximaCitaDeLaTarjeta(
      p,
      pase({ tenant: { serviceReservationsEnabled: false, timezone: 'America/Bogota' } }),
      AHORA,
    );
    expect(r).toBeNull();
    expect(p.appointment.findFirst).not.toHaveBeenCalled();
  });

  it('club, alianza y cupón no la enseñan', async () => {
    for (const card of [
      { type: 'STAMPS', clubPlanId: 'x', convenioId: null },
      { type: 'STAMPS', clubPlanId: null, convenioId: 'x' },
      { type: 'COUPON', clubPlanId: null, convenioId: null },
    ]) {
      expect(await proximaCitaDeLaTarjeta(prisma(CITA), pase({ card }), AHORA)).toBeNull();
    }
  });

  it('sin profesional, solo el servicio', () => {
    const t = textosDeProximaCita({
      startAt: CITA.startAt,
      timezone: 'America/Bogota',
      servicio: 'Corte',
      profesional: null,
    });
    expect(t.detalle).toBe('Corte');
  });
});
