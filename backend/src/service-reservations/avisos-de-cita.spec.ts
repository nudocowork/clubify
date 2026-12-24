import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ServiceReservationsService } from './service-reservations.service';

/**
 * Regla del producto (Javier, 2026-12-05): de las citas NUNCA sale un SMS al
 * cliente final. El SMS va SOLO al negocio, con los datos de la cita, y al
 * cliente se le avisa por push únicamente si tiene la tarjeta instalada.
 *
 * Además cierra una pasarela: antes el reagendado por token (ruta pública)
 * reenviaba SMS sin tope al número que hubiera escrito cualquiera.
 */

const CLIENTE_TEL = '+573001112233';
const NEGOCIO_RESERVAS = '+573009998877';

function montar(over: { tenant?: any; pases?: number } = {}) {
  const tenant = {
    brandName: 'PRIMOR BARBER SHOP',
    timezone: 'America/Bogota',
    whatsappReservationsPhone: NEGOCIO_RESERVAS,
    whatsappPhone: '+573005550000',
    phone: '+576070000000',
    growBusinessLocationId: 'loc_1',
    growBusinessApiKey: 'key_1',
    growBusinessSwitchNumber: null,
    whiteLabel: null,
    ...over.tenant,
  };
  const prisma: any = {
    tenant: { findUnique: vi.fn().mockResolvedValue(tenant) },
    service: { findUnique: vi.fn().mockResolvedValue({ name: 'Corte + Barba' }) },
    serviceProvider: { findUnique: vi.fn().mockResolvedValue({ name: 'Julián', genero: null }) },
    pass: { count: vi.fn().mockResolvedValue(over.pases ?? 0) },
    // Puesto en el día y «¿cliente nuevo?» del aviso al negocio.
    appointment: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
  };
  const grow: any = { sendSmsWithCreds: vi.fn().mockResolvedValue({ ok: true }) };
  const notifs: any = { enviarAClienteInterno: vi.fn().mockResolvedValue({}) };
  // Wallet, Google y Automations son de la Fase 2: estos avisos no los usan.
  const svc = new ServiceReservationsService(
    prisma,
    grow,
    notifs,
    {} as any,
    {} as any,
    {} as any,
  ) as any;
  return { svc, prisma, grow, notifs };
}

const cita = {
  tenantId: 't1',
  serviceId: 's1',
  providerId: 'p1',
  startAt: new Date('2026-12-12T20:30:00.000Z'),
  customerId: 'c1',
  customerName: 'Andrés Pérez',
  customerPhone: CLIENTE_TEL,
  customerEmail: 'andres@correo.com',
};

describe('avisos de cita — el SMS va al negocio, nunca al cliente', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('avisa al número receptor de reservas del negocio, con los datos del cliente', async () => {
    const { svc, grow } = montar();
    await svc.avisarAlNegocio(cita, 'nueva');
    expect(grow.sendSmsWithCreds).toHaveBeenCalledTimes(1);
    const [, destino, cuerpo, ctx] = grow.sendSmsWithCreds.mock.calls[0];
    expect(destino).toBe(NEGOCIO_RESERVAS);
    expect(cuerpo).toContain('📋 AGENDA PRIMOR BARBER SHOP');
    expect(cuerpo).toContain('Corte + Barba');
    expect(cuerpo).toContain('Andrés Pérez');
    expect(cuerpo).toContain(CLIENTE_TEL);
    expect(cuerpo).toContain('Julián');
    // El destino lo configuró el negocio: no entra en el tope de "sin verificar".
    expect(ctx.destinatarioSinVerificar).toBeFalsy();
  });

  it('cae al WhatsApp general y luego al teléfono si no hay número de reservas', async () => {
    const a = montar({ tenant: { whatsappReservationsPhone: null } });
    await a.svc.avisarAlNegocio(cita, 'nueva');
    expect(a.grow.sendSmsWithCreds.mock.calls[0][1]).toBe('+573005550000');

    const b = montar({ tenant: { whatsappReservationsPhone: null, whatsappPhone: null } });
    await b.svc.avisarAlNegocio(cita, 'nueva');
    expect(b.grow.sendSmsWithCreds.mock.calls[0][1]).toBe('+576070000000');
  });

  it('sin ningún número del negocio no manda nada (y tampoco cae al cliente)', async () => {
    const { svc, grow } = montar({
      tenant: { whatsappReservationsPhone: null, whatsappPhone: null, phone: null },
    });
    await svc.avisarAlNegocio(cita, 'nueva');
    expect(grow.sendSmsWithCreds).not.toHaveBeenCalled();
  });

  it('el aviso de reagendado dice "Cita reagendada"', async () => {
    const { svc, grow } = montar();
    await svc.avisarAlNegocio(cita, 'reagendada');
    expect(grow.sendSmsWithCreds.mock.calls[0][2]).toContain('Cita reagendada');
  });

  it('cliente SIN tarjeta: ni push ni SMS', async () => {
    const { svc, grow, notifs } = montar({ pases: 0 });
    await svc.avisarAlCliente(cita, 'confirm');
    expect(notifs.enviarAClienteInterno).not.toHaveBeenCalled();
    expect(grow.sendSmsWithCreds).not.toHaveBeenCalled();
  });

  it('cliente CON tarjeta: push solo a SU customerId, nunca SMS', async () => {
    const { svc, grow, notifs } = montar({ pases: 1 });
    await svc.avisarAlCliente(cita, 'confirm');
    expect(notifs.enviarAClienteInterno).toHaveBeenCalledTimes(1);
    const [tenantId, customerId, , cuerpo] = notifs.enviarAClienteInterno.mock.calls[0];
    expect(tenantId).toBe('t1');
    expect(customerId).toBe('c1');
    expect(cuerpo).toContain('quedó confirmada');
    expect(grow.sendSmsWithCreds).not.toHaveBeenCalled();
  });

  it('recordatorio: push al que tiene tarjeta, sin SMS', async () => {
    const { svc, grow, notifs } = montar({ pases: 1 });
    await svc.avisarAlCliente(cita, 'reminder');
    expect(notifs.enviarAClienteInterno.mock.calls[0][3]).toContain('Recordatorio');
    expect(grow.sendSmsWithCreds).not.toHaveBeenCalled();
  });

  it('sin customerId no consulta pases ni empuja (nunca broadcast)', async () => {
    const { svc, prisma, notifs } = montar({ pases: 5 });
    await svc.avisarAlCliente({ ...cita, customerId: null }, 'confirm');
    expect(prisma.pass.count).not.toHaveBeenCalled();
    expect(notifs.enviarAClienteInterno).not.toHaveBeenCalled();
  });

  it('candado: en ningún camino el SMS va al teléfono del cliente', async () => {
    const { svc, grow } = montar({ pases: 1 });
    await svc.avisarAlNegocio(cita, 'nueva');
    await svc.avisarAlNegocio(cita, 'reagendada');
    await svc.avisarAlCliente(cita, 'confirm');
    await svc.avisarAlCliente(cita, 'reminder');
    // Sin esto, cero llamadas haría pasar el bucle en vacío.
    expect(grow.sendSmsWithCreds.mock.calls.length).toBe(2);
    for (const llamada of grow.sendSmsWithCreds.mock.calls) {
      expect(llamada[1]).not.toBe(CLIENTE_TEL);
    }
  });
});
