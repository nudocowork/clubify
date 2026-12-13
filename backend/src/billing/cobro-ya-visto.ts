/**
 * ¿Esta transacción de Hotmart es un cobro que ya procesamos?
 *
 * Hotmart avisa dos veces de cada pago: `PURCHASE_APPROVED` al cobrar y, días
 * después, `PURCHASE_COMPLETE` al cerrar la ventana de garantía. El segundo NO
 * es un pago nuevo. Antes solo se reconocía comparando con la transacción
 * guardada en el negocio, pero esa es la del ÚLTIMO cobro: si el cliente pagó
 * dos veces seguidas, el COMPLETE del primero no coincidía y se tomaba por una
 * renovación nueva.
 *
 * Caso real (La burguesía, 2026-12-13 03:26): pagó HP4277799058 y HP1459528689
 * el 5-dic; el negocio guardaba la segunda. Al cerrar la garantía de la primera
 * salió «✅ Pago procesado (renovación)» al equipo y «pago recibido» al dueño,
 * sin que hubiera entrado un peso.
 *
 * Por eso también se mira Contabilidad: si la transacción ya tiene su ingreso,
 * el cobro ya se procesó. El ingreso se registra más abajo en el mismo
 * `activatePurchase`, así que en el primer aviso todavía no existe.
 */
export async function esCobroYaVisto(
  prisma: {
    incomeRecord: {
      findFirst: (args: {
        where: { gateway: 'HOTMART'; externalTxId: string };
        select: { id: true };
      }) => Promise<{ id: string } | null>;
    };
  },
  transaccion: string | null | undefined,
  transaccionGuardada: string | null | undefined,
): Promise<boolean> {
  if (!transaccion) return false;
  if (transaccion === transaccionGuardada) return true;
  try {
    const ingreso = await prisma.incomeRecord.findFirst({
      where: { gateway: 'HOTMART', externalTxId: transaccion },
      select: { id: true },
    });
    return !!ingreso;
  } catch {
    // Si la consulta falla, se comporta como antes (solo la transacción
    // guardada): un aviso de más es mejor que tragarse un pago real.
    return false;
  }
}
