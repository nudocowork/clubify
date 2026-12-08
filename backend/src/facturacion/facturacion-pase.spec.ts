import { beforeEach, describe, expect, it } from 'vitest';
import { FacturacionService } from './facturacion.service';
import { PILOTO_FACTURACION } from './acceso-facturacion';

// Base falsa mínima: lo único que el servicio lee.
function crear(estado: { paises: Record<string, string>; confirmados: Set<string>; lanzamiento: boolean }) {
  const prisma = {
    tenant: {
      findUnique: async ({ where }: any) =>
        estado.paises[where.id] ? { country: estado.paises[where.id] } : null,
    },
    paisConfirmado: {
      findUnique: async ({ where }: any) => (estado.confirmados.has(where.tenantId) ? { tenantId: where.tenantId } : null),
    },
    setting: {
      findUnique: async () => ({ value: estado.lanzamiento ? 'true' : 'false' }),
    },
  };
  return new FacturacionService(prisma as any);
}

describe('pase al POS de Facturación', () => {
  const NUDO = PILOTO_FACTURACION.tenantId;
  let estado: { paises: Record<string, string>; confirmados: Set<string>; lanzamiento: boolean };

  beforeEach(() => {
    process.env.QR_HMAC_SECRET = 'secreto-de-prueba';
    estado = { paises: { [NUDO]: 'CO', otro: 'CO' }, confirmados: new Set(['otro']), lanzamiento: false };
  });

  it('Nudo Session recibe un pase válido', async () => {
    const svc = crear(estado);
    const { pase } = await svc.emitirPase(NUDO);
    expect(await svc.verificarPase(pase)).toBe(true);
  });

  it('otro negocio colombiano no recibe pase durante el piloto', async () => {
    await expect(crear(estado).emitirPase('otro')).rejects.toThrow(/no está disponible/);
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

  it('si se le quita el acceso, su pase deja de servir aunque no haya vencido', async () => {
    const svc = crear(estado);
    const { pase } = await svc.emitirPase(NUDO);
    estado.paises[NUDO] = 'MX';
    expect(await svc.verificarPase(pase)).toBe(false);
  });

  it('con el lanzamiento simulado, el colombiano confirmado sí recibe pase', async () => {
    estado.lanzamiento = true;
    const svc = crear(estado);
    const { pase } = await svc.emitirPase('otro');
    expect(await svc.verificarPase(pase)).toBe(true);
  });

  it('texto basura no es un pase', async () => {
    const svc = crear(estado);
    for (const basura of ['', 'abc', 'a.b.c', '..']) expect(await svc.verificarPase(basura)).toBe(false);
  });
});
