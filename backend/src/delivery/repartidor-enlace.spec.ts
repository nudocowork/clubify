import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { randomBytes } from 'crypto';
import { DeliveryService } from './delivery.service';
import {
  enlaceDelRepartidor,
  generarTokenDeAcceso,
  hashDelToken,
  telefonoParaMarcar,
  tokenConFormaValida,
} from './enlace-del-repartidor';
import { encryptSecret } from '../common/crypto/secret-box';

/**
 * LA APP DEL DOMICILIARIO POR ENLACE PERSONAL.
 *
 * El enlace es la única credencial del domiciliario, así que estas pruebas
 * fijan lo que haría una contraseña: que un enlace solo abre SU moto, que no
 * deja retroceder ni tocar lo ajeno, que revocarlo lo apaga y que la entrega
 * hecha desde el enlace cierra el pedido del negocio y cobra la comisión una
 * sola vez.
 *
 * El Prisma falso FILTRA de verdad por el `where` (estado, moto, empresa,
 * OR, fechas): un doble que lo ignora daba verde aunque se quitara el candado
 * (ver BITACORA, «tests que daban verde sin mirar»). No necesita base.
 */

beforeAll(() => {
  // Clave de prueba para secret-box (el aviso descifra el token guardado).
  process.env.SECRETS_ENC_KEY = randomBytes(32).toString('base64');
});

// ─────────────── Prisma falso que respeta el `where` ───────────────

function casa(row: any, where: any): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, cond]) => {
    if (k === 'OR') return (cond as any[]).some((w) => casa(row, w));
    if (k === 'AND') return (cond as any[]).every((w) => casa(row, w));
    const v = row[k];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as any;
      if ('in' in c) return c.in.includes(v);
      if ('notIn' in c) return !c.notIn.includes(v);
      if ('gte' in c) return v != null && v >= c.gte;
      return false;
    }
    return v === cond;
  });
}

const HOY = new Date();
const AYER = new Date(Date.now() - 36 * 3600_000);

function mundo() {
  const vehicles: any[] = [];
  const deliveries: any[] = [];
  const commissions: any[] = [];
  const messages: any[] = [];
  const company = {
    id: 'emp-1',
    name: 'DomiRed',
    logoUrl: null,
    isActive: true,
    commissionPerDelivery: 2,
    brandSharePct: 0,
    whiteLabel: null,
  };
  const order = (id: string, extra: any = {}) => ({
    id,
    code: `C${id}`,
    items: [{ name: 'Hamburguesa', qty: 2, extras: [{ name: 'Queso' }] }],
    total: 40000,
    customerNote: null,
    customerName: null,
    scheduledFor: null,
    deliveryAddress: { direccion: 'Cra 1 #2-3', municipio: 'Bogotá' },
    paymentStatus: 'NOT_REQUIRED',
    customerPaymentMethod: 'EFECTIVO',
    customerPaymentOther: null,
    customer: { fullName: 'Ana', phone: '+57 3001234567' },
    location: null,
    tenant: {
      brandName: 'La Burguesía',
      country: 'CO',
      timezone: 'America/Bogota',
      currencySymbol: '$',
      phone: '3109998877',
      whatsappPhone: null,
      whatsappOrdersPhone: null,
      whiteLabelId: null,
    },
    ...extra,
  });
  const conMoto = (d: any) => ({
    ...d,
    vehicle: vehicles.find((v) => v.id === d.vehicleId)
      ? { ...vehicles.find((v) => v.id === d.vehicleId), company }
      : null,
    deliveryCompany: company,
  });

  const prisma = {
    deliveryVehicle: {
      findUnique: vi.fn(async ({ where }: any) => {
        const v = vehicles.find((x) => casa(x, where));
        return v ? { ...v, company } : null;
      }),
      findFirst: vi.fn(async ({ where }: any) => vehicles.find((x) => casa(x, where)) ?? null),
      findMany: vi.fn(async ({ where }: any) => vehicles.filter((x) => casa(x, where))),
      update: vi.fn(async ({ where, data }: any) => {
        const v = vehicles.find((x) => x.id === where.id);
        // Como Prisma: `undefined` = no tocar ese campo.
        for (const [k, val] of Object.entries(data)) if (val !== undefined) v[k] = val;
        return v;
      }),
    },
    deliveryCompany: {
      findUnique: vi.fn(async () => ({ ...company, tenants: [{ tenant: { country: 'CO' } }] })),
    },
    delivery: {
      findFirst: vi.fn(async ({ where }: any) => {
        const d = deliveries.find((x) => casa(x, where));
        return d ? conMoto(d) : null;
      }),
      findMany: vi.fn(async ({ where }: any) =>
        deliveries.filter((x) => casa(x, where)).map(conMoto),
      ),
      findUnique: vi.fn(async ({ where }: any) => {
        const d = deliveries.find((x) => casa(x, where));
        return d ? conMoto(d) : null;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        // Un respiro antes de escribir, como la red hasta la base: deja que dos
        // peticiones simultáneas lean las dos antes de que una escriba.
        await new Promise((r) => setTimeout(r, 5));
        const hits = deliveries.filter((x) => casa(x, where));
        hits.forEach((x) => Object.assign(x, data));
        return { count: hits.length };
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const d = deliveries.find((x) => x.id === where.id);
        const { vehicle, ...rest } = data;
        Object.assign(d, rest);
        if (vehicle?.connect) d.vehicleId = vehicle.connect.id;
        return d;
      }),
    },
    deliveryCommission: {
      findUnique: vi.fn(async ({ where }: any) =>
        commissions.find((c) => c.deliveryId === where.deliveryId) ?? null,
      ),
      create: vi.fn(async ({ data }: any) => {
        commissions.push(data);
        return data;
      }),
    },
    deliveryMessage: {
      create: vi.fn(async ({ data }: any) => {
        messages.push({ id: `m${messages.length}`, createdAt: new Date(), ...data });
        return data;
      }),
      findMany: vi.fn(async ({ where }: any) => messages.filter((m) => casa(m, where))),
    },
    growBusinessAccount: {
      findFirst: vi.fn(async () => ({ locationId: 'loc', apiKey: 'k', switchNumber: null })),
    },
  };

  const svc = Object.create(DeliveryService.prototype) as any;
  svc.prisma = prisma;
  svc.audit = { log: vi.fn(async () => undefined) };
  svc.customerOrderSms = { notify: vi.fn(async () => undefined) };
  svc.growBusiness = {
    sendWhatsAppWithCreds: vi.fn(async () => ({ ok: true })),
    sendSmsWithCreds: vi.fn(async () => ({ ok: true })),
  };
  svc.logger = { log: () => {}, warn: () => {} };
  const entrega = vi.fn(async () => 'entregado');
  svc.entregaDelPedido = entrega;

  /** Una moto con enlace activo; devuelve el token en claro. */
  function moto(id: string, extra: any = {}) {
    const token = generarTokenDeAcceso();
    vehicles.push({
      id,
      deliveryCompanyId: 'emp-1',
      plate: `PL${id}`,
      driverName: `Conductor ${id}`,
      driverPhone: '3001112233',
      isActive: true,
      accessTokenHash: hashDelToken(token),
      accessTokenEnc: encryptSecret(token),
      accessTokenIssuedAt: new Date(),
      ...extra,
    });
    return token;
  }
  function domicilio(id: string, vehicleId: string | null, status: string, extra: any = {}) {
    deliveries.push({
      id,
      orderId: `o-${id}`,
      tenantId: 't1',
      deliveryCompanyId: 'emp-1',
      vehicleId,
      status,
      address: null,
      etaMinutes: null,
      courierName: vehicleId ? `Conductor ${vehicleId}` : null,
      deliveredAt: null,
      order: order(`o-${id}`),
      ...extra,
    });
  }
  return { svc, prisma, vehicles, deliveries, commissions, messages, entrega, moto, domicilio };
}

const EMPRESA = { id: 'u-emp', role: 'DELIVERY_COMPANY', deliveryCompanyId: 'emp-1' } as any;

// ─────────────────────────── Las pruebas ───────────────────────────

describe('helpers del enlace', () => {
  it('el token son 256 bits en base64url y se guarda solo su hash', () => {
    const t = generarTokenDeAcceso();
    expect(tokenConFormaValida(t)).toBe(true);
    expect(hashDelToken(t)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashDelToken(t)).not.toContain(t);
    expect(tokenConFormaValida('abc')).toBe(false);
    expect(enlaceDelRepartidor('https://app.x.com/', t)).toBe(`https://app.x.com/repartidor/${t}`);
  });

  it('teléfono para marcar: pone indicativo y quita el 0 de troncal de en medio', () => {
    expect(telefonoParaMarcar('3001234567', 'CO')).toBe('+573001234567');
    expect(telefonoParaMarcar('+57 300 123 4567', 'CO')).toBe('+573001234567');
    expect(telefonoParaMarcar('+5804247224687', 'VE')).toBe('+584247224687');
    // En Italia el 0 sí es parte del número.
    expect(telefonoParaMarcar('+390612345678', 'IT')).toBe('+390612345678');
    expect(telefonoParaMarcar('', 'CO')).toBeNull();
  });
});

describe('quién puede abrir qué', () => {
  let m: ReturnType<typeof mundo>;
  let tokenA: string;
  let tokenB: string;
  beforeEach(() => {
    m = mundo();
    tokenA = m.moto('A');
    tokenB = m.moto('B');
    m.domicilio('d1', 'A', 'COURIER_ASSIGNED');
    m.domicilio('d2', 'B', 'ON_THE_WAY');
    m.domicilio('d3', 'A', 'DELIVERED', { deliveredAt: HOY });
    m.domicilio('d4', 'A', 'DELIVERED', { deliveredAt: AYER });
    m.domicilio('d5', 'A', 'CANCELLED');
  });

  it('cada enlace ve SOLO los domicilios de su moto (en ruta + entregados hoy)', async () => {
    const r = await m.svc.getRepartidor(tokenA);
    expect(r.conductor).toEqual({ nombre: 'Conductor A', placa: 'PLA' });
    expect(r.domicilios.map((d: any) => d.id).sort()).toEqual(['d1', 'd3']);
    const d1 = r.domicilios.find((d: any) => d.id === 'd1');
    expect(d1.cliente.telefono).toBe('+573001234567');
    expect(d1.negocio.telefono).toBe('+573109998877');
    expect(d1.articulos[0]).toMatchObject({ cantidad: 2, nombre: 'Hamburguesa', extras: ['Queso'] });
    expect(d1.cobro).toMatchObject({ cobrar: true, metodo: 'efectivo' });
    expect(d1.direccion).toBe('Cra 1 #2-3, Bogotá');

    const rb = await m.svc.getRepartidor(tokenB);
    expect(rb.domicilios.map((d: any) => d.id)).toEqual(['d2']);
  });

  it('enlace inventado, mal formado o de una moto apagada → el mismo 404', async () => {
    await expect(m.svc.getRepartidor(generarTokenDeAcceso())).rejects.toMatchObject({ status: 404 });
    await expect(m.svc.getRepartidor('no-es-un-token')).rejects.toMatchObject({ status: 404 });
    m.vehicles.find((v) => v.id === 'A').isActive = false;
    await expect(m.svc.getRepartidor(tokenA)).rejects.toMatchObject({ status: 404 });
  });

  it('el domiciliario NO puede tocar el domicilio de otra moto', async () => {
    await expect(m.svc.repartidorCambiaEstado(tokenA, 'd2', 'DELIVERED')).rejects.toMatchObject({
      status: 404,
    });
    await expect(m.svc.repartidorChatList(tokenA, 'd2')).rejects.toMatchObject({ status: 404 });
    await expect(m.svc.repartidorChatPost(tokenA, 'd2', 'hola')).rejects.toMatchObject({ status: 404 });
    expect(m.deliveries.find((d) => d.id === 'd2').status).toBe('ON_THE_WAY');
    // Y lo de ayer ya no se ve ni se puede abrir.
    await expect(m.svc.repartidorChatList(tokenA, 'd4')).rejects.toMatchObject({ status: 404 });
  });

  it('el domiciliario solo avanza, de a un paso, y no asigna ni cancela', async () => {
    // Saltarse «Ya lo recogí».
    await expect(m.svc.repartidorCambiaEstado(tokenA, 'd1', 'ON_THE_WAY')).rejects.toMatchObject({
      status: 400,
    });
    await m.svc.repartidorCambiaEstado(tokenA, 'd1', 'PICKED_UP');
    await m.svc.repartidorCambiaEstado(tokenA, 'd1', 'ON_THE_WAY');
    // Retroceder.
    await expect(m.svc.repartidorCambiaEstado(tokenA, 'd1', 'PICKED_UP')).rejects.toMatchObject({
      status: 400,
    });
    await expect(m.svc.repartidorCambiaEstado(tokenA, 'd1', 'CANCELLED')).rejects.toMatchObject({
      status: 400,
    });
    await expect(
      m.svc.repartidorCambiaEstado(tokenA, 'd1', 'COURIER_ASSIGNED'),
    ).rejects.toMatchObject({ status: 400 });
    expect(m.deliveries.find((d) => d.id === 'd1').status).toBe('ON_THE_WAY');
    // Cada cambio queda en la auditoría con la moto, no con un usuario.
    expect(m.svc.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: null,
        action: 'delivery.courier.status',
        metadata: expect.objectContaining({ vehiculoId: 'A', placa: 'PLA', a: 'ON_THE_WAY' }),
      }),
    );
  });

  it('el chat publica como la empresa, con el nombre del domiciliario', async () => {
    await m.svc.repartidorChatPost(tokenA, 'd1', 'Voy llegando');
    expect(m.messages[0]).toMatchObject({
      orderId: 'o-d1',
      senderRole: 'COMPANY',
      senderName: 'Conductor A (domiciliario)',
      body: 'Voy llegando',
    });
  });
});

describe('entregar desde el enlace', () => {
  it('cierra el pedido del negocio y genera la comisión UNA sola vez', async () => {
    const m = mundo();
    const token = m.moto('A');
    m.domicilio('d1', 'A', 'ON_THE_WAY');

    await m.svc.repartidorCambiaEstado(token, 'd1', 'DELIVERED');
    expect(m.deliveries[0].status).toBe('DELIVERED');
    expect(m.entrega).toHaveBeenCalledTimes(1);
    expect(m.entrega).toHaveBeenCalledWith('o-d1', {
      actorId: null,
      etiqueta: 'Conductor A (domiciliario, PLA)',
    });
    expect(m.commissions).toHaveLength(1);

    // Un segundo toque (doble clic, otra pestaña) no entrega ni cobra otra vez.
    await expect(m.svc.repartidorCambiaEstado(token, 'd1', 'DELIVERED')).rejects.toMatchObject({
      status: 400,
    });
    expect(m.entrega).toHaveBeenCalledTimes(1);
    expect(m.commissions).toHaveLength(1);
  });

  it('empresa y domiciliario a la vez: solo uno entrega (escritura condicional)', async () => {
    const m = mundo();
    const token = m.moto('A');
    m.domicilio('d1', 'A', 'ON_THE_WAY');
    m.svc.getPortalDelivery = vi.fn(async () => ({}));
    // Las dos leen «En camino» antes de que ninguna escriba.
    const r = await Promise.allSettled([
      m.svc.repartidorCambiaEstado(token, 'd1', 'DELIVERED'),
      m.svc.transitionPortalStatus(EMPRESA, 'd1', 'DELIVERED'),
    ]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(m.entrega).toHaveBeenCalledTimes(1);
  });

  it('desde el portal de la empresa también sincroniza el pedido', async () => {
    const m = mundo();
    m.moto('A');
    m.domicilio('d1', 'A', 'ON_THE_WAY');
    m.svc.getPortalDelivery = vi.fn(async () => ({}));
    await m.svc.transitionPortalStatus(EMPRESA, 'd1', 'DELIVERED');
    expect(m.entrega).toHaveBeenCalledWith('o-d1', { actorId: 'u-emp', etiqueta: 'empresa de domicilios' });
  });

  it('cancelar desde el portal NO cancela ni entrega el pedido', async () => {
    const m = mundo();
    m.moto('A');
    m.domicilio('d1', 'A', 'ON_THE_WAY');
    m.svc.getPortalDelivery = vi.fn(async () => ({}));
    await m.svc.transitionPortalStatus(EMPRESA, 'd1', 'CANCELLED');
    expect(m.entrega).not.toHaveBeenCalled();
  });
});

describe('revocar y regenerar', () => {
  it('revocar apaga el enlace al instante', async () => {
    const m = mundo();
    const token = m.moto('A');
    m.domicilio('d1', 'A', 'COURIER_ASSIGNED');
    await expect(m.svc.getRepartidor(token)).resolves.toBeTruthy();
    await m.svc.revocarEnlaceDeRepartidor(EMPRESA, 'A');
    await expect(m.svc.getRepartidor(token)).rejects.toMatchObject({ status: 404 });
  });

  it('regenerar invalida el anterior y el nuevo sí abre', async () => {
    const m = mundo();
    const viejo = m.moto('A');
    const r = await m.svc.emitirEnlaceDeRepartidor(EMPRESA, 'A');
    const nuevo = r.url.split('/repartidor/')[1];
    expect(nuevo).not.toBe(viejo);
    await expect(m.svc.getRepartidor(viejo)).rejects.toMatchObject({ status: 404 });
    await expect(m.svc.getRepartidor(nuevo)).resolves.toBeTruthy();
  });

  it('la empresa no puede generar ni revocar el enlace de una moto ajena', async () => {
    const m = mundo();
    m.moto('X', { deliveryCompanyId: 'otra-empresa' });
    await expect(m.svc.emitirEnlaceDeRepartidor(EMPRESA, 'X')).rejects.toMatchObject({ status: 404 });
    await expect(m.svc.revocarEnlaceDeRepartidor(EMPRESA, 'X')).rejects.toMatchObject({ status: 404 });
  });

  it('desactivar la moto o cambiar de conductor apaga el enlace', async () => {
    const m = mundo();
    const t1 = m.moto('A');
    await m.svc.updateVehicle(EMPRESA, 'A', { isActive: false });
    await m.svc.updateVehicle(EMPRESA, 'A', { isActive: true });
    await expect(m.svc.getRepartidor(t1)).rejects.toMatchObject({ status: 404 });

    const t2 = m.moto('B');
    await m.svc.updateVehicle(EMPRESA, 'B', { driverName: 'Otra persona' });
    await expect(m.svc.getRepartidor(t2)).rejects.toMatchObject({ status: 404 });

    // Corregir solo la placa no apaga nada.
    const t3 = m.moto('C');
    await m.svc.updateVehicle(EMPRESA, 'C', { plate: 'NUEVA1' });
    await expect(m.svc.getRepartidor(t3)).resolves.toBeTruthy();
  });
});

describe('aviso al domiciliario al asignarle la moto', () => {
  it('con teléfono y enlace: sale el WhatsApp con su enlace', async () => {
    const m = mundo();
    const token = m.moto('A');
    m.domicilio('d1', 'A', 'COURIER_ASSIGNED');
    const ok = await m.svc.avisarAlRepartidorAsignado('d1');
    expect(ok).toBe(true);
    const [, tel, body] = m.svc.growBusiness.sendWhatsAppWithCreds.mock.calls[0];
    expect(tel).toBe('+573001112233');
    expect(body).toContain('🛵 Tienes un domicilio: #Co-d1 · La Burguesía → Cra 1 #2-3, Bogotá.');
    expect(body).toContain(`/repartidor/${token}`);
  });

  it('sin teléfono no se envía', async () => {
    const m = mundo();
    m.moto('A', { driverPhone: null });
    m.domicilio('d1', 'A', 'COURIER_ASSIGNED');
    expect(await m.svc.avisarAlRepartidorAsignado('d1')).toBe(false);
    expect(m.svc.growBusiness.sendWhatsAppWithCreds).not.toHaveBeenCalled();
    expect(m.svc.growBusiness.sendSmsWithCreds).not.toHaveBeenCalled();
  });

  it('sin enlace activo no se envía', async () => {
    const m = mundo();
    m.moto('A', { accessTokenHash: null, accessTokenEnc: null });
    m.domicilio('d1', 'A', 'COURIER_ASSIGNED');
    expect(await m.svc.avisarAlRepartidorAsignado('d1')).toBe(false);
    expect(m.svc.growBusiness.sendWhatsAppWithCreds).not.toHaveBeenCalled();
  });

  it('a un pedido de oficina no se le avisa', async () => {
    const m = mundo();
    m.moto('A');
    m.domicilio('d1', 'A', 'COURIER_ASSIGNED');
    m.deliveries[0].order.deliveryAddress = {
      oficina: { id: 'sala', nombre: 'Sala de Juntas' },
      direccion: 'Sala de Juntas',
    };
    expect(await m.svc.avisarAlRepartidorAsignado('d1')).toBe(false);
    expect(m.svc.growBusiness.sendWhatsAppWithCreds).not.toHaveBeenCalled();
  });

  it('el portal avisa SOLO cuando la moto cambia, y elegirla la asigna', async () => {
    const m = mundo();
    m.moto('A');
    m.domicilio('d1', null, 'WAITING_COURIER');
    m.svc.getPortalDelivery = vi.fn(async () => ({}));
    const avisar = vi.fn(async () => true);
    m.svc.avisarAlRepartidorAsignado = avisar;

    await m.svc.updatePortalDelivery(EMPRESA, 'd1', { vehicleId: 'A' });
    expect(avisar).toHaveBeenCalledTimes(1);
    expect(m.deliveries[0].status).toBe('COURIER_ASSIGNED');

    // Guardar otra vez (p. ej. solo el tiempo estimado) no repite el aviso.
    await m.svc.updatePortalDelivery(EMPRESA, 'd1', { vehicleId: 'A', etaMinutes: 20 });
    expect(avisar).toHaveBeenCalledTimes(1);
  });
});
