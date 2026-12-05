import { describe, it, expect, vi } from 'vitest';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ServiceReservationsService } from './service-reservations.service';
import {
  estadoDeLaCita,
  nuevaSerieDeTarjeta,
  PROTOCOLO_CITA,
  textosDelPaseEnEspera,
} from '../wallet/pase-en-espera';

/**
 * Fase 2 de citas (Javier, 2026-12-05): el pase que el cliente guarda al
 * agendar NACE como su tarjeta de sellos «en espera» y, al escanearlo en el
 * local, se convierte en la tarjeta real — el MISMO pase del teléfono.
 *
 * Lo que no puede romperse: que la Pass nazca con el id, la serie y la llave
 * del pase en espera (si no, el teléfono no se convierte), que nunca haya dos
 * tarjetas, y que un pase de otro negocio no se active.
 */

const CAJERO = { role: 'TENANT_STAFF', tenantId: 't1', sub: 'u1' } as any;

const PASE = {
  id: 'pase-1',
  tenantId: 't1',
  cardId: 'card-1',
  customerId: 'c1',
  serialNumber: 'CLB-ABCDEFGHJK',
  authToken: 'llave-secreta',
  codigo: 'cod123',
  appointmentId: 'a1',
  googleObjectId: 'issuer.pass_pase-1',
  walletPlatform: 'APPLE',
  walletInstalledAt: new Date('2026-12-05T15:00:00Z'),
  activadoEn: null as Date | null,
};

function montar(over: { pase?: any; passExistente?: any; card?: any; cita?: any } = {}) {
  const pase = over.pase === undefined ? { ...PASE } : over.pase;
  const prisma: any = {
    paseEnEspera: {
      findUnique: vi.fn().mockResolvedValue(pase),
      update: vi.fn().mockResolvedValue({}),
      upsert: vi.fn().mockResolvedValue({ id: 'pase-nuevo' }),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    paseEnEsperaDispositivo: {
      findMany: vi.fn().mockResolvedValue([
        { deviceLibraryId: 'dev-1', pushToken: 'tok-1' },
        { deviceLibraryId: 'dev-2', pushToken: 'tok-2' },
      ]),
    },
    tenant: { findUnique: vi.fn().mockResolvedValue({ timezone: 'America/Bogota' }) },
    appointment: {
      findFirst: vi.fn().mockResolvedValue(over.cita ?? null),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: vi.fn().mockResolvedValue({ id: 'a1', tenantId: 't1', customerId: 'c1' }),
    },
    pass: {
      findUnique: vi.fn().mockResolvedValue(over.passExistente ?? null),
      create: vi.fn().mockResolvedValue({}),
    },
    card: {
      findUnique: vi.fn().mockResolvedValue(
        over.card === undefined
          ? { id: 'card-1', name: 'Tarjeta PRIMOR', type: 'STAMPS', isActive: true, stampsRequired: 10, welcomeStamps: 0 }
          : over.card,
      ),
      findFirst: vi.fn().mockResolvedValue({ id: 'card-1', name: 'Tarjeta PRIMOR' }),
    },
    customer: { findUnique: vi.fn().mockResolvedValue({ fullName: 'Andrés Pérez' }) },
    walletDevice: { create: vi.fn().mockResolvedValue({}) },
    $transaction: vi.fn(async (ops: any[]) => Promise.all(ops)),
  };
  const wallet: any = { pushPassUpdate: vi.fn().mockResolvedValue({}) };
  const google: any = {
    quitarRastrosDeCita: vi.fn().mockResolvedValue(undefined),
    urlPaseEnEspera: vi.fn().mockResolvedValue('https://pay.google.com/x'),
  };
  const automations: any = { emit: vi.fn().mockResolvedValue(undefined) };
  const svc = new ServiceReservationsService(
    prisma,
    {} as any,
    {} as any,
    wallet,
    google,
    automations,
  );
  return { svc, prisma, wallet, google, automations };
}

describe('activarPaseEnEspera — el pase de la cita se convierte en la tarjeta', () => {
  it('crea la Pass con el MISMO id, serie y llave, y le pasa los iPhones', async () => {
    const { svc, prisma } = montar();
    const r = await svc.activarPaseEnEspera(CAJERO, 'cod123');
    expect(r).toMatchObject({ passId: 'pase-1', nueva: true });
    const data = prisma.pass.create.mock.calls[0][0].data;
    // Sin estos tres iguales, el teléfono no reconoce su pase y no se convierte.
    expect(data.id).toBe(PASE.id);
    expect(data.serialNumber).toBe(PASE.serialNumber);
    expect(data.authToken).toBe(PASE.authToken);
    expect(data.googleObjectId).toBe(PASE.googleObjectId);
    expect(data.qrToken).toMatch(/^QR-/);
    expect(prisma.walletDevice.create).toHaveBeenCalledTimes(2);
    expect(prisma.walletDevice.create.mock.calls[0][0].data).toMatchObject({
      passId: 'pase-1',
      deviceLibraryId: 'dev-1',
      pushToken: 'tok-1',
      platform: 'APPLE',
    });
    expect(prisma.paseEnEspera.update.mock.calls[0][0].data.activadoEn).toBeInstanceOf(Date);
  });

  it('limpia los textos de la cita en Google ANTES del push de la tarjeta, y da la bienvenida', async () => {
    const { svc, google, wallet, automations } = montar();
    await svc.activarPaseEnEspera(CAJERO, 'cod123');
    expect(google.quitarRastrosDeCita).toHaveBeenCalledWith(PASE.googleObjectId);
    const limpiar = google.quitarRastrosDeCita.mock.invocationCallOrder[0];
    const push = wallet.pushPassUpdate.mock.invocationCallOrder[0];
    expect(limpiar).toBeLessThan(push);
    expect(automations.emit).toHaveBeenCalledWith(
      'PASS_CREATED',
      expect.objectContaining({ passId: 'pase-1', customerId: 'c1', cardId: 'card-1' }),
    );
  });

  it('si ya tenía la tarjeta, sigue con esa: nunca dos tarjetas', async () => {
    const { svc, prisma, automations } = montar({ passExistente: { id: 'pass-viejo' } });
    const r = await svc.activarPaseEnEspera(CAJERO, 'cod123');
    expect(r).toMatchObject({ passId: 'pass-viejo', nueva: false });
    expect(prisma.pass.create).not.toHaveBeenCalled();
    expect(automations.emit).not.toHaveBeenCalled();
  });

  it('un segundo escaneo (el teléfono aún no se actualizó) no crea nada', async () => {
    const { svc, prisma } = montar({
      pase: { ...PASE, activadoEn: new Date() },
      passExistente: { id: 'pase-1' },
    });
    const r = await svc.activarPaseEnEspera(CAJERO, 'cod123');
    expect(r.nueva).toBe(false);
    expect(prisma.pass.create).not.toHaveBeenCalled();
    expect(prisma.paseEnEspera.update).not.toHaveBeenCalled();
  });

  it('rechaza el pase de OTRO negocio sin activarlo', async () => {
    const { svc, prisma } = montar();
    await expect(
      svc.activarPaseEnEspera({ ...CAJERO, tenantId: 'otro' }, 'cod123'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.pass.create).not.toHaveBeenCalled();
  });

  it('código desconocido: 404 claro', async () => {
    const { svc } = montar({ pase: null });
    await expect(svc.activarPaseEnEspera(CAJERO, 'nada')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('marca la cita de hoy como completada', async () => {
    const cita = { id: 'a1', startAt: new Date(), service: { name: 'Corte + Barba' } };
    const { svc, prisma } = montar({ cita });
    const r = await svc.activarPaseEnEspera(CAJERO, 'cod123');
    expect(prisma.appointment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'completed' } }),
    );
    expect(r.cita).toMatchObject({ id: 'a1', servicio: 'Corte + Barba' });
  });
});

describe('pedir el pase de la cita', () => {
  it('si ya tiene la tarjeta, no se le da un segundo pase', async () => {
    const { svc, prisma } = montar({ passExistente: { id: 'pass-viejo' } });
    await expect(svc.paseGoogleDeLaCita('tok')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.paseEnEspera.upsert).not.toHaveBeenCalled();
  });

  it('negocio sin tarjeta de sellos: 404, no se inventa un pase', async () => {
    const { svc, prisma } = montar();
    prisma.card.findFirst.mockResolvedValue(null);
    await expect(svc.paseGoogleDeLaCita('tok')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('crea el pase en espera apuntando a la cita y devuelve el enlace', async () => {
    const { svc, prisma, google } = montar();
    const r = await svc.paseGoogleDeLaCita('tok');
    expect(r.url).toContain('pay.google.com');
    const args = prisma.paseEnEspera.upsert.mock.calls[0][0];
    expect(args.update).toEqual({ appointmentId: 'a1' });
    expect(args.create).toMatchObject({ tenantId: 't1', cardId: 'card-1', customerId: 'c1', appointmentId: 'a1' });
    expect(google.urlPaseEnEspera).toHaveBeenCalledWith('pase-nuevo');
  });
});

describe('núcleo del pase en espera', () => {
  const ahora = new Date('2026-12-12T20:00:00Z');
  it('estado de la cita', () => {
    expect(estadoDeLaCita(null, ahora)).toBe('sin-cita');
    expect(estadoDeLaCita({ status: 'cancelled', startAt: ahora }, ahora)).toBe('cancelada');
    expect(estadoDeLaCita({ status: 'no_show', startAt: ahora }, ahora)).toBe('cancelada');
    expect(estadoDeLaCita({ status: 'confirmed', startAt: new Date('2026-12-12T21:00:00Z') }, ahora)).toBe('proxima');
    // Una hora de gracia: quien llega tarde todavía tiene cita.
    expect(estadoDeLaCita({ status: 'confirmed', startAt: new Date('2026-12-12T19:30:00Z') }, ahora)).toBe('proxima');
    expect(estadoDeLaCita({ status: 'confirmed', startAt: new Date('2026-12-12T18:30:00Z') }, ahora)).toBe('vencida');
  });

  it('la serie tiene el formato de las tarjetas (no delata que nació de una cita)', () => {
    for (let i = 0; i < 20; i++) expect(nuevaSerieDeTarjeta()).toMatch(/^CLB-[A-Z2-9]{10}$/);
  });

  it('el prefijo del escáner es estable', () => {
    expect(PROTOCOLO_CITA).toBe('clubify-cita:');
  });

  it('textos según el estado', () => {
    const base = {
      servicio: 'Corte + Barba',
      profesional: 'Julián',
      startAt: new Date('2026-12-12T20:30:00Z'),
      timezone: 'America/Bogota',
      nombreTarjeta: 'Tarjeta PRIMOR',
    };
    const prox = textosDelPaseEnEspera({ ...base, estado: 'proxima' });
    expect(prox.titulo).toBe('Corte + Barba');
    expect(prox.profesional).toBe('Julián');
    expect(prox.aviso).toContain('Tarjeta PRIMOR');
    expect(textosDelPaseEnEspera({ ...base, estado: 'cancelada' }).titulo).toBe('Cita cancelada');
    expect(textosDelPaseEnEspera({ ...base, estado: 'vencida' }).titulo).toBe('Cita vencida');
  });
});
