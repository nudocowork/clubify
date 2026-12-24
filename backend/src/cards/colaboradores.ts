import { customAlphabet } from 'nanoid';

/**
 * COLABORADORES (2026-12-24): QR personal de registro por empleado.
 *
 * El problema que resuelve (Javier): «el empleado no ofrece mucho» la tarjeta.
 * Cada colaborador tiene un código; su QR abre el registro de la tarjeta con
 * `?col={codigo}`, y el pase NUEVO queda atado a él (`Pass.colaboradorId`). A
 * fin de mes el negocio ve quién registró más para premiarlo.
 *
 * Lógica pura aquí (sin Nest) para poder probarla sin base de datos.
 */

/** Sin 0/O/1/I/L: el código se lee en voz alta y a veces se teclea. */
const ALFABETO = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const nuevoCodigoDeColaborador = customAlphabet(ALFABETO, 8);

export interface PrismaParaColaborador {
  colaborador: {
    findUnique: (args: {
      where: { codigo: string };
      select: { id: true; tenantId: true; activo: true };
    }) => Promise<{ id: string; tenantId: string; activo: boolean } | null>;
  };
}

/**
 * ¿A qué colaborador se le atribuye este registro? null = a ninguno.
 *
 * Solo si el código existe, es de ESTE negocio y el colaborador sigue activo.
 * Un código de otro negocio no se atribuye: si no, un empleado podría sumar
 * en el ranking de otro sitio pegando su código en un enlace ajeno.
 * Nunca lanza: un código malo no puede tumbar el registro de un cliente.
 */
export async function colaboradorDelRegistro(
  prisma: PrismaParaColaborador,
  codigo: string | null | undefined,
  tenantId: string,
): Promise<string | null> {
  const limpio = String(codigo ?? '').trim().toUpperCase();
  if (!limpio || limpio.length > 40) return null;
  try {
    const c = await prisma.colaborador.findUnique({
      where: { codigo: limpio },
      select: { id: true, tenantId: true, activo: true },
    });
    return c && c.activo && c.tenantId === tenantId ? c.id : null;
  } catch {
    return null;
  }
}

/** Minutos que la zona `tz` va por delante de UTC en el instante dado. */
function desfaseMin(instante: number, tz: string): number {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instante));
  const v = (t: string) => Number(partes.find((p) => p.type === t)?.value);
  const comoUtc = Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second'));
  return Math.round((comoUtc - instante) / 60000);
}

/** Medianoche del día 1 de (año, mes) en la zona del negocio, como instante UTC. */
function inicioDeMes(anio: number, mes: number, tz: string): Date {
  const ingenuo = Date.UTC(anio, mes - 1, 1);
  let t = ingenuo - desfaseMin(ingenuo, tz) * 60000;
  t = ingenuo - desfaseMin(t, tz) * 60000; // segunda pasada por cambios de hora
  return new Date(t);
}

/**
 * El mes `AAAA-MM` en la hora del NEGOCIO, como rango [desde, hasta).
 *
 * En hora del negocio y no en UTC: el servidor corre en UTC y un registro del
 * 31 a las 8 p. m. en Bogotá ya es día 1 en UTC — contaría para el mes
 * siguiente y el ranking que ve el negocio no cuadraría con su calendario.
 * Mes inválido o ausente → el mes en curso.
 */
export function rangoDelMes(
  mes: string | null | undefined,
  tz: string | null | undefined,
  ahora: Date = new Date(),
): { mes: string; desde: Date; hasta: Date } {
  let zona = tz || 'America/Bogota';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zona });
  } catch {
    zona = 'America/Bogota';
  }
  let anio: number;
  let m: number;
  const ok = /^(\d{4})-(\d{2})$/.exec(String(mes ?? ''));
  if (ok && Number(ok[2]) >= 1 && Number(ok[2]) <= 12) {
    anio = Number(ok[1]);
    m = Number(ok[2]);
  } else {
    const local = new Date(ahora.getTime() + desfaseMin(ahora.getTime(), zona) * 60000);
    anio = local.getUTCFullYear();
    m = local.getUTCMonth() + 1;
  }
  const sig = m === 12 ? { a: anio + 1, m: 1 } : { a: anio, m: m + 1 };
  return {
    mes: `${anio}-${String(m).padStart(2, '0')}`,
    desde: inicioDeMes(anio, m, zona),
    hasta: inicioDeMes(sig.a, sig.m, zona),
  };
}

export interface FilaDeRanking {
  id: string;
  nombre: string;
  codigo: string;
  activo: boolean;
  registros: number;
  /** De esos registros, cuántos agregaron de verdad la tarjeta al celular. */
  conTarjeta: number;
}

/**
 * Ordena el ranking: primero por tarjetas AGREGADAS al celular, luego por
 * registros. Agregadas primero porque es lo que no se puede inflar: un
 * empleado puede llenar el formulario con números inventados, pero no puede
 * hacer que esos clientes agreguen la tarjeta a su Wallet.
 */
export function ordenarRanking(filas: FilaDeRanking[]): FilaDeRanking[] {
  return [...filas].sort(
    (a, b) =>
      b.conTarjeta - a.conTarjeta ||
      b.registros - a.registros ||
      Number(b.activo) - Number(a.activo) ||
      a.nombre.localeCompare(b.nombre, 'es'),
  );
}
