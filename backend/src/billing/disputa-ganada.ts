/**
 * DISPUTA GANADA — Hotmart confirma un cobro que estaba en disputa.
 *
 * Una disputa (`PURCHASE_PROTEST`) se trata como devolución en el acto
 * (Javier, 2026-11-23): el ingreso pasa a EN_DISPUTA, sus comisiones se
 * revierten y el negocio se desconecta. Si después Hotmart manda
 * `PURCHASE_APPROVED` o `PURCHASE_COMPLETE` de ESA MISMA transacción, el cobro
 * quedó firme: la disputa se cerró a favor.
 *
 * `activatePurchase` ya reactivaba el negocio en ese caso, pero el ingreso se
 * quedaba en EN_DISPUTA para siempre (Contabilidad no lo contaba) y nadie se
 * enteraba de que había comisiones anuladas que volver a dar. Caso que lo pidió:
 * El Regio cortes y hamburguesas, disputa del 23-12-2026.
 *
 * Lo que NO hace: devolver las comisiones anuladas. Revivirlas a ciegas puede
 * pagar dos veces (ajustes ya descontados en un corte); se avisa al equipo para
 * que lo revise. Un reembolso (REEMBOLSADO) no vuelve nunca: solo EN_DISPUTA.
 */
export interface PrismaParaDisputa {
  incomeRecord: {
    updateMany: (args: {
      where: { gateway: 'HOTMART'; externalTxId: string; status: 'EN_DISPUTA' };
      data: { status: 'PAGADO'; refundedAt: null };
    }) => Promise<{ count: number }>;
  };
}

/**
 * Las transacciones cuya disputa terminó a favor: después de su ÚLTIMO
 * `PURCHASE_PROTEST` llegó un `PURCHASE_APPROVED`/`PURCHASE_COMPLETE` y ningún
 * reembolso ni contracargo. El conciliador nocturno recorre los avisos en orden
 * y, sin esto, al pasar por la disputa volvía a poner el cobro EN_DISPUTA cada
 * noche y deshacía lo que el aviso de Hotmart acababa de arreglar.
 */
export function transaccionesConDisputaGanada(
  eventos: Array<{ eventType: string; processedAt: Date; tx: string | null }>,
): Set<string> {
  const ultimaDisputa = new Map<string, number>();
  for (const e of eventos) {
    if (e.tx && e.eventType === 'PURCHASE_PROTEST') {
      ultimaDisputa.set(e.tx, Math.max(ultimaDisputa.get(e.tx) ?? 0, e.processedAt.getTime()));
    }
  }
  const ganadas = new Set<string>();
  const devueltas = new Set<string>();
  for (const e of eventos) {
    const desde = e.tx ? ultimaDisputa.get(e.tx) : undefined;
    if (!e.tx || desde == null || e.processedAt.getTime() <= desde) continue;
    if (e.eventType === 'PURCHASE_APPROVED' || e.eventType === 'PURCHASE_COMPLETE') ganadas.add(e.tx);
    if (e.eventType === 'PURCHASE_REFUNDED' || e.eventType === 'PURCHASE_CHARGEBACK') devueltas.add(e.tx);
  }
  for (const tx of devueltas) ganadas.delete(tx);
  return ganadas;
}

/**
 * Devuelve el ingreso de la transacción a PAGADO si estaba EN_DISPUTA.
 * `true` = la disputa se acaba de cerrar a favor con este aviso. Idempotente:
 * el segundo aviso del mismo cobro ya no encuentra nada EN_DISPUTA.
 */
export async function cerrarDisputaAFavor(
  prisma: PrismaParaDisputa,
  transaccion: string | null | undefined,
  esPrueba: boolean,
): Promise<boolean> {
  if (!transaccion || esPrueba) return false;
  const r = await prisma.incomeRecord.updateMany({
    where: { gateway: 'HOTMART', externalTxId: transaccion, status: 'EN_DISPUTA' },
    data: { status: 'PAGADO', refundedAt: null },
  });
  return r.count > 0;
}
