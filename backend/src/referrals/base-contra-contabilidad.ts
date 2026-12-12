import type { Logger } from '@nestjs/common';
import { montoDistintoDeContabilidad } from '../finance/consistencia-del-dinero';

/**
 * Al nacer una comisión: ¿Contabilidad ya tiene ESTE cobro con otra cifra?
 *
 * Por qué: TABÚ y Alaska (2026-12) compraron con la oferta «Trimestral 50% Off».
 * Contabilidad quedó en 75 y la comisión nació sobre 150; nadie se enteró hasta
 * la revisión diaria («Inconsistencia de monto»), y la de TABÚ ya estaba
 * pagada. El arreglo de raíz es que las dos cifras salgan de la misma regla
 * (`precioDelCobroConDescuento`); esto es la red por si otro camino se desvía.
 *
 * SOLO AVISA (log + AuditLog `COMMISSION_BASE_MISMATCH`), no cambia la base:
 * hay diferencias legítimas —el primer pago con abono, que la propia regla ya
 * descarta, o un ingreso corregido a mano— y elegir sola una cifra de dinero
 * sería peor que decirlo. Usa la misma comparación que la revisión diaria.
 *
 * No mira los cobros de un grupo (su comisión es la del grupo, con su precio)
 * ni filas de otro negocio. Nunca lanza.
 */
export async function vigilarBaseContraContabilidad(
  prisma: any,
  logger: Pick<Logger, 'warn'>,
  args: { tenantId: string; transaccionId: string | null | undefined; baseUsd: number; origen: string },
): Promise<{ distinto: boolean; ingresoUsd: number | null }> {
  const tx = (args.transaccionId ?? '').trim();
  if (!tx || !(args.baseUsd > 0)) return { distinto: false, ingresoUsd: null };
  try {
    const ingreso: { grossUsd: unknown; tenantId: string | null; businessGroupId: string | null; status: string } | null =
      await prisma.incomeRecord.findFirst({
        where: { externalTxId: tx, status: 'PAGADO' },
        select: { grossUsd: true, tenantId: true, businessGroupId: true, status: true },
      });
    if (!ingreso || ingreso.businessGroupId) return { distinto: false, ingresoUsd: null };
    if (ingreso.tenantId && ingreso.tenantId !== args.tenantId) return { distinto: false, ingresoUsd: null };
    const ingresoUsd = Number(ingreso.grossUsd);
    if (!Number.isFinite(ingresoUsd) || ingresoUsd <= 0) return { distinto: false, ingresoUsd: null };
    if (!montoDistintoDeContabilidad(args.baseUsd, ingresoUsd)) return { distinto: false, ingresoUsd };

    logger.warn(
      `[COMISIÓN ≠ CONTABILIDAD] tenant=${args.tenantId} tx=${tx}: la comisión nace sobre $${args.baseUsd} y Contabilidad tiene $${ingresoUsd} (${args.origen}). Revisar antes del corte.`,
    );
    await prisma.auditLog
      .create({
        data: {
          tenantId: args.tenantId,
          action: 'COMMISSION_BASE_MISMATCH',
          resource: `IncomeRecord:${tx}`,
          metadata: { tx, baseUsd: args.baseUsd, ingresoUsd, origen: args.origen },
        },
      })
      .catch(() => null);
    return { distinto: true, ingresoUsd };
  } catch {
    return { distinto: false, ingresoUsd: null };
  }
}
