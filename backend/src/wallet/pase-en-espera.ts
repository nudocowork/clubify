import { randomBytes } from 'crypto';
import { BRAND_DOMAIN_SELECT } from '../email/brand-email-creds.util';

/**
 * Fase 2 de citas: el pase que el cliente guarda al agendar NACE como su
 * tarjeta de sellos, «en espera», y se convierte en la tarjeta real cuando el
 * negocio lo escanea en el local. Ver `PaseEnEspera` en schema.prisma.
 *
 * Aquí va lo que comparten Apple, Google, el escáner y las citas, sin Nest.
 */

/** Prefijo del PDF417 de un pase en espera. El escáner desvía por él. */
export const PROTOCOLO_CITA = 'clubify-cita:';

/** Lo que va detrás del prefijo. Secreto: con él se activa la tarjeta. */
export function nuevoCodigoDeCita(): string {
  return randomBytes(12).toString('hex');
}

/**
 * Serie con el MISMO formato que las tarjetas (`CLB-XXXXXXXXXX`): al activarse,
 * esta serie pasa tal cual a la `Pass`, y Google la enseña debajo del código.
 * Una serie con otro prefijo delataría para siempre que nació de una cita.
 */
export function nuevaSerieDeTarjeta(): string {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(10);
  let s = '';
  for (const b of bytes) s += abc[b % abc.length];
  return `CLB-${s}`;
}

export function nuevaLlaveDePase(): string {
  return randomBytes(24).toString('hex');
}

export type EstadoDeLaCita = 'proxima' | 'cancelada' | 'vencida' | 'sin-cita';

/** Gracia tras la hora de inicio: quien llega tarde todavía tiene cita. */
const GRACIA_MS = 60 * 60 * 1000;

export function estadoDeLaCita(
  cita: { status: string; startAt: Date } | null | undefined,
  ahora: Date = new Date(),
): EstadoDeLaCita {
  if (!cita) return 'sin-cita';
  if (cita.status === 'cancelled' || cita.status === 'no_show') return 'cancelada';
  if (cita.status === 'completed') return 'vencida';
  if (cita.startAt.getTime() + GRACIA_MS < ahora.getTime()) return 'vencida';
  return 'proxima';
}

export type TextosDelPase = {
  etiqueta: string;
  titulo: string;
  fecha: string | null;
  hora: string | null;
  profesional: string | null;
  /** Lo que se le explica al cliente sobre qué pasa al llegar. */
  aviso: string;
};

export function textosDelPaseEnEspera(d: {
  estado: EstadoDeLaCita;
  servicio: string | null;
  profesional: string | null;
  startAt: Date | null;
  timezone: string;
  nombreTarjeta: string;
}): TextosDelPase {
  const tz = d.timezone || 'America/Bogota';
  const fecha = d.startAt
    ? new Intl.DateTimeFormat('es-CO', {
        timeZone: tz,
        weekday: 'short',
        day: 'numeric',
        month: 'short',
      }).format(d.startAt)
    : null;
  const hora = d.startAt
    ? new Intl.DateTimeFormat('es-CO', {
        timeZone: tz,
        hour: 'numeric',
        minute: '2-digit',
      }).format(d.startAt)
    : null;
  const tarjeta = d.nombreTarjeta?.trim() || 'de sellos';
  const alLlegar = `Al llegar, muestra este código: se convierte en tu tarjeta «${tarjeta}».`;
  switch (d.estado) {
    case 'proxima':
      return {
        etiqueta: 'TU CITA',
        titulo: d.servicio || 'Tu cita',
        fecha,
        hora,
        profesional: d.profesional,
        aviso: alLlegar,
      };
    case 'cancelada':
      return {
        etiqueta: 'TU CITA',
        titulo: 'Cita cancelada',
        fecha,
        hora,
        profesional: null,
        aviso: `Agenda otra cita. ${alLlegar}`,
      };
    case 'vencida':
      return {
        etiqueta: 'TU CITA',
        titulo: 'Cita vencida',
        fecha,
        hora,
        profesional: null,
        aviso: `Agenda otra cita. ${alLlegar}`,
      };
    default:
      return {
        etiqueta: 'TU CITA',
        titulo: 'Agenda tu cita',
        fecha: null,
        hora: null,
        profesional: null,
        aviso: alLlegar,
      };
  }
}

/**
 * Todo lo que hace falta para dibujar un pase en espera, en una sola carga.
 * `prisma` sin tipar a propósito: lo usan WalletService y GoogleWalletService.
 */
export async function cargarPaseEnEspera(prisma: any, paseId: string) {
  const pase = await prisma.paseEnEspera.findUnique({ where: { id: paseId } });
  if (!pase) return null;
  const [card, tenant, customer, cita] = await Promise.all([
    prisma.card.findUnique({ where: { id: pase.cardId } }),
    prisma.tenant.findUnique({
      where: { id: pase.tenantId },
      include: {
        locations: { where: { isActive: true }, orderBy: { createdAt: 'asc' } },
        whiteLabel: { select: { walletAdvanced: true, ...BRAND_DOMAIN_SELECT } },
      },
    }),
    prisma.customer.findUnique({ where: { id: pase.customerId } }),
    pase.appointmentId
      ? prisma.appointment.findUnique({
          where: { id: pase.appointmentId },
          include: { service: { select: { name: true } } },
        })
      : Promise.resolve(null),
  ]);
  if (!card || !tenant || !customer) return null;
  const profesional = cita?.providerId
    ? await prisma.serviceProvider.findUnique({
        where: { id: cita.providerId },
        select: { name: true },
      })
    : null;
  const estado = estadoDeLaCita(cita);
  const textos = textosDelPaseEnEspera({
    estado,
    servicio: cita?.service?.name ?? null,
    profesional: profesional?.name ?? null,
    startAt: cita?.startAt ?? null,
    timezone: tenant.timezone,
    nombreTarjeta: card.name,
  });
  return { pase, card, tenant, customer, cita, estado, textos };
}

export type PaseEnEsperaCargado = NonNullable<
  Awaited<ReturnType<typeof cargarPaseEnEspera>>
>;
