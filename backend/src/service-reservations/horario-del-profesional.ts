/**
 * De quién es el horario semanal que se usa para un profesional.
 *
 * Un profesional SIN franjas propias usa el horario general del negocio
 * (`providerId = null`); con al menos una franja propia, usa solo las suyas.
 * Antes un profesional sin franjas no tenía horas disponibles y el horario
 * general quedaba ignorado en cuanto había profesionales: PRIMOR BARBER SHOP
 * (2026-12-15) tenía 7 franjas generales y sus 3 profesionales salían
 * «Cerrado» todos los días.
 *
 * Se mira si tiene franjas propias en CUALQUIER día, no solo en el pedido: un
 * profesional con horario especial que no trabaja los domingos debe salir
 * cerrado el domingo, no heredar el general ese día.
 *
 * @returns el `providerId` cuyas franjas aplican (null = las generales).
 */
export function horarioQueAplica(
  providerId: string | null | undefined,
  franjasPropias: number,
): string | null {
  if (!providerId) return null;
  return franjasPropias > 0 ? providerId : null;
}
