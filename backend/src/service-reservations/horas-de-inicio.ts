/**
 * HORAS DE INICIO QUE SE ADAPTAN AL SERVICIO.
 *
 * Antes la agenda ofrecía una hora cada 15 min fuese el servicio de 30 o de
 * 70 min (Nudo Session, 2026-12-07: «Barba y corte», 70 min, salía 09:15,
 * 09:30, 09:45…). El cliente veía la misma rejilla para todo y la agenda se
 * llenaba de huecos sueltos: una cita a las 9:15 de 70 min dejaba libres
 * 9:00-9:15 y 10:25-10:30, que nadie podía usar.
 *
 * Ahora las horas se encadenan con la duración del servicio, desde el inicio
 * de la franja (9:00, 10:10, 11:20…), y cuando una hora choca con una cita ya
 * tomada, la cadena se reanuda justo cuando esa cita termina. Así la agenda se
 * llena sin huecos y cada servicio enseña SUS horas.
 *
 * Todo en milisegundos UTC: las franjas ya llegan convertidas desde la zona del
 * negocio. Los redondeos (15 min para «ahora», 5 min para el fin de una cita)
 * cuadran con la hora local porque todas las zonas tienen desfases múltiplos
 * de 15 min.
 */

const MIN = 60_000;

export type Tramo = { inicio: number; fin: number };

/** Redondea hacia arriba al múltiplo de `paso` ms. */
function techo(ms: number, paso: number): number {
  return Math.ceil(ms / paso) * paso;
}

export function horasDeInicio(opts: {
  /** Franjas de atención del día (ms UTC). */
  franjas: Tramo[];
  /** Duración del servicio en minutos. */
  duracionMin: number;
  /** Citas que ya ocupan la agenda (ms UTC). */
  ocupadas: Tramo[];
  /** Instante actual (ms). Horas en el pasado no se ofrecen. */
  ahora: number;
}): number[] {
  const dur = opts.duracionMin * MIN;
  if (!(dur > 0)) return [];
  const salida = new Set<number>();

  for (const f of opts.franjas) {
    let m = f.inicio;
    // Tope de vueltas: defensa ante datos raros (franjas de días enteros).
    for (let vueltas = 0; m + dur <= f.fin && vueltas < 500; vueltas++) {
      // Hoy, con la franja ya empezada (o tras una cita que ya terminó): se
      // arranca en el siguiente cuarto de hora, no en la siguiente vuelta de
      // la cadena (con 70 min, a las 9:02 la primera hora sería 10:10).
      if (m <= opts.ahora) {
        m = techo(opts.ahora + 1, 15 * MIN);
        continue;
      }
      const choques = opts.ocupadas.filter(
        (o) => m < o.fin && m + dur > o.inicio,
      );
      if (choques.length === 0) {
        salida.add(m);
        m += dur;
        continue;
      }
      // La cadena se reanuda cuando termina la última cita con la que choca.
      // `fin > m` siempre (hay choque), así que la cadena avanza.
      m = techo(Math.max(...choques.map((o) => o.fin)), 5 * MIN);
    }
  }
  return [...salida].sort((a, b) => a - b);
}
