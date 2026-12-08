import { beforeEach, describe, expect, it } from 'vitest';
import { FacturacionService } from './facturacion.service';

// Base falsa mínima: lo único que el servicio lee.
type Estado = { paises: Record<string, string>; activados: Set<string> };
function crear(estado: Estado) {
  const prisma = {
    tenant: {
      findUnique: async ({ where }: any) =>
        estado.paises[where.id] ? { country: estado.paises[where.id] } : null,
    },
    posNegocio: {
      findUnique: async ({ where }: any) => ({ activo: estado.activados.has(where.tenantId) }),
    },
  };
  return new FacturacionService(prisma as any);
}

describe('pase al POS de Facturación', () => {
  const NUDO = 'nudo-session';
  let estado: Estado;

  beforeEach(() => {
    process.env.QR_HMAC_SECRET = 'secreto-de-prueba';
    estado = { paises: { [NUDO]: 'CO', otro: 'CO', mx: 'MX' }, activados: new Set([NUDO, 'mx']) };
  });

  it('un negocio activado y colombiano recibe un pase válido', async () => {
    const svc = crear(estado);
    const { pase } = await svc.emitirPase(NUDO);
    expect(await svc.verificarPase(pase)).toBe(true);
  });

  it('un negocio colombiano sin activar no recibe pase', async () => {
    await expect(crear(estado).emitirPase('otro')).rejects.toThrow(/no está disponible/);
  });

  it('un negocio de otro país no recibe pase aunque esté activado', async () => {
    await expect(crear(estado).emitirPase('mx')).rejects.toThrow(/no está disponible/);
  });

  it('un pase con la firma alterada no sirve', async () => {
    const svc = crear(estado);
    const { pase } = await svc.emitirPase(NUDO);
    const [cuerpo, firma] = pase.split('.');
    expect(await svc.verificarPase(`${cuerpo}.${firma.slice(0, -2)}xx`)).toBe(false);
  });

  it('no se puede fabricar un pase para otro negocio con la firma de Nudo', async () => {
    const svc = crear(estado);
    const { pase } = await svc.emitirPase(NUDO);
    const firma = pase.split('.')[1];
    const cuerpoAjeno = Buffer.from(`otro.${Date.now() + 60_000}`).toString('base64url');
    expect(await svc.verificarPase(`${cuerpoAjeno}.${firma}`)).toBe(false);
  });

  it('un pase vencido no sirve', async () => {
    const svc = crear(estado);
    const { pase } = await svc.emitirPase(NUDO);
    const real = Date.now;
    Date.now = () => real() + 9 * 60 * 60 * 1000;
    try {
      expect(await svc.verificarPase(pase)).toBe(false);
    } finally {
      Date.now = real;
    }
  });

  it('si Master Admin la apaga, su pase deja de servir aunque no haya vencido', async () => {
    const svc = crear(estado);
    const { pase } = await svc.emitirPase(NUDO);
    estado.activados.delete(NUDO);
    expect(await svc.verificarPase(pase)).toBe(false);
  });

  it('si el país deja de ser Colombia, su pase deja de servir', async () => {
    const svc = crear(estado);
    const { pase } = await svc.emitirPase(NUDO);
    estado.paises[NUDO] = 'MX';
    expect(await svc.verificarPase(pase)).toBe(false);
  });

  it('al encenderla, el negocio colombiano recibe pase', async () => {
    estado.activados.add('otro');
    const svc = crear(estado);
    const { pase } = await svc.emitirPase('otro');
    expect(await svc.verificarPase(pase)).toBe(true);
  });

  it('texto basura no es un pase', async () => {
    const svc = crear(estado);
    for (const basura of ['', 'abc', 'a.b.c', '..']) expect(await svc.verificarPase(basura)).toBe(false);
  });
});
