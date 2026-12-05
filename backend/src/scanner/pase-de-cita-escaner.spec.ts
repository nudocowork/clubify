import { describe, it, expect, vi } from 'vitest';
import { ScannerService } from './scanner.service';

/**
 * El escáner ante el pase de una cita (`clubify-cita:<código>`): convierte el
 * pase en la tarjeta, suma el sello de la visita por el camino normal
 * (`stamps.record`, con todas sus reglas) y deja al cajero en la pantalla de
 * sellos de siempre. Un segundo escaneo no vuelve a sumar.
 */

const CAJERO = { role: 'TENANT_STAFF', tenantId: 't1', sub: 'u1' } as any;
const nada = () => ({}) as any;

function montar(activacion: any, record?: any) {
  const prisma: any = {
    pass: { findUnique: vi.fn().mockResolvedValue({ qrToken: 'QR-NUEVA' }) },
  };
  const citas: any = { activarPaseEnEspera: vi.fn().mockResolvedValue(activacion) };
  const stamps: any = { record: record ?? vi.fn().mockResolvedValue({}) };
  const scanner = new ScannerService(nada(), prisma, nada(), nada(), nada(), nada(), citas, stamps);
  // El camino normal (tarjeta por qrToken) ya tiene sus pruebas: aquí se
  // comprueba que se llega a él con la tarjeta recién creada.
  const original = scanner.verifyQr.bind(scanner);
  const normal = vi
    .spyOn(scanner, 'verifyQr')
    .mockImplementation(async (u: any, v: string) =>
      v.startsWith('clubify-cita:')
        ? original(u, v)
        : ({ kind: 'sellos', pass: { id: 'pase-1' }, recent: [] } as any),
    );
  return { scanner, citas, stamps, normal };
}

describe('escanear el pase de una cita', () => {
  it('tarjeta nueva: activa, suma el sello de la visita y cae en la pantalla de sellos', async () => {
    const { scanner, citas, stamps, normal } = montar({
      passId: 'pase-1',
      nueva: true,
      cita: { id: 'a1', servicio: 'Corte', startAt: new Date() },
    });
    const r: any = await scanner.verifyQr(CAJERO, 'clubify-cita:cod123');
    expect(citas.activarPaseEnEspera).toHaveBeenCalledWith(CAJERO, 'cod123');
    expect(stamps.record).toHaveBeenCalledTimes(1);
    expect(stamps.record.mock.calls[0][1]).toMatchObject({ passId: 'pase-1', action: 'STAMP' });
    // Sello normal: no es regalo, cuenta como visita/venta.
    expect(stamps.record.mock.calls[0][1].giftReason).toBeUndefined();
    expect(normal).toHaveBeenCalledWith(CAJERO, 'QR-NUEVA');
    expect(r.kind).toBe('sellos');
    expect(r.paseDeCita).toEqual({ tarjetaNueva: true, selloDeLaVisita: true, avisoSello: null });
    expect(r.citaDeHoy).toMatchObject({ id: 'a1' });
  });

  it('segundo escaneo (ya activada): NO suma otro sello', async () => {
    const { scanner, stamps } = montar({ passId: 'pase-1', nueva: false, cita: null });
    const r: any = await scanner.verifyQr(CAJERO, 'clubify-cita:cod123');
    expect(stamps.record).not.toHaveBeenCalled();
    expect(r.paseDeCita.tarjetaNueva).toBe(false);
  });

  it('si una regla frena el sello, la tarjeta queda creada y se le dice al cajero', async () => {
    const record = vi.fn().mockRejectedValue(new Error('Esta tarjeta pide el monto de la compra'));
    const { scanner } = montar({ passId: 'pase-1', nueva: true, cita: null }, record);
    const r: any = await scanner.verifyQr(CAJERO, 'clubify-cita:cod123');
    expect(r.kind).toBe('sellos');
    expect(r.paseDeCita.selloDeLaVisita).toBe(false);
    expect(r.paseDeCita.avisoSello).toContain('monto de la compra');
  });

  it('código vacío: 400, sin tocar nada', async () => {
    const { scanner, citas } = montar({ passId: 'x', nueva: true, cita: null });
    await expect(scanner.verifyQr(CAJERO, 'clubify-cita:')).rejects.toThrow('Pase de cita inválido');
    expect(citas.activarPaseEnEspera).not.toHaveBeenCalled();
  });
});
