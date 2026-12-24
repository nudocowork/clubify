/**
 * ¿Este negocio está suspendido (o cancelado, que también queda SUSPENDED)?
 *
 * Un negocio suspendido NO le escribe a sus clientes: ni push, ni SMS, ni
 * WhatsApp, ni programadas, ni recurrentes, ni automatizaciones. Hasta el
 * 2026-12-24 nada lo frenaba: El Arrayán, que ya no está con nosotros, seguía
 * mandando cada día «Tu tarde de postres comienza ahora» a todos sus clientes,
 * y 27 negocios suspendidos sumaban ~470 avisos en 14 días (Javier: «eso es un
 * grave error»).
 *
 * Al reactivarse vuelve a enviar solo: no se apaga nada de lo configurado,
 * solo se deja de despachar mientras dure la suspensión.
 *
 * Ante la duda (el negocio no existe), se trata como suspendido: un aviso que
 * no sale se puede mandar después; uno que salió no se puede recoger.
 */
export interface PrismaParaSuspension {
  tenant: {
    findUnique: (args: {
      where: { id: string };
      select: { status: true };
    }) => Promise<{ status: string } | null>;
  };
}

export async function negocioSuspendido(
  prisma: PrismaParaSuspension,
  tenantId: string | null | undefined,
): Promise<boolean> {
  if (!tenantId) return true;
  const t = await prisma.tenant.findUnique({
    where: { id: tenantId },
    select: { status: true },
  });
  return !t || t.status === 'SUSPENDED';
}
