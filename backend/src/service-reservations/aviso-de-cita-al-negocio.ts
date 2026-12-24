/**
 * Texto del aviso de cita que le llega al NEGOCIO (nunca al cliente final).
 *
 * Formato pedido por Javier (2026-12-24), tomado de cómo PRIMOR lleva su
 * agenda a mano: una ficha por cita, numerada por su puesto en el día, para
 * que el barbero la pueda copiar tal cual a su lista.
 *
 * Los íconos y la palabra «Barbero» son de barbería: en otro rubro diría
 * «Barbero» a una manicurista. Por eso el rubro y el género del profesional
 * deciden la línea del profesional (`lineaDelProfesional`).
 */

export type GeneroProfesional = 'hombre' | 'mujer' | null | undefined;

export const ESTADOS_DE_CITA: Record<string, string> = {
  pending: 'Pendiente',
  confirmed: 'Confirmada',
  completed: 'Atendida',
  no_show: 'No llegó',
  cancelled: 'Cancelada',
};

/** Barbería por rubro o, si el negocio no eligió rubro, por su nombre. */
export function esBarberia(categoriaSlug?: string | null, nombre?: string | null): boolean {
  return /barber/i.test(categoriaSlug ?? '') || /barber/i.test(nombre ?? '');
}

export function lineaDelProfesional(
  nombre: string,
  genero: GeneroProfesional,
  barberia: boolean,
): string {
  if (barberia) {
    return genero === 'mujer' ? `👩 Barbera: ${nombre}` : `🧔 Barbero: ${nombre}`;
  }
  const icono = genero === 'mujer' ? '👩' : genero === 'hombre' ? '👨' : '🧑';
  return `${icono} Profesional: ${nombre}`;
}

export function textoAvisoDeCita(d: {
  kind: 'nueva' | 'reagendada';
  marca: string;
  fecha: string;
  hora: string;
  /** Puesto de la cita en la agenda de ese día (1 = la primera). */
  numero: number;
  cliente: string;
  servicio: string;
  profesional?: { nombre: string; genero: GeneroProfesional } | null;
  barberia: boolean;
  clienteNuevo: boolean;
  telefono: string;
  correo?: string | null;
  estado: string;
}): string {
  const contacto = d.correo ? `${d.telefono} · ${d.correo}` : d.telefono;
  const lineas = [
    `📋 AGENDA ${d.marca.toUpperCase()} — ${d.fecha}`,
    d.kind === 'reagendada' ? '🔁 Cita reagendada' : null,
    '',
    `${d.numero}) ⏰ Hora: ${d.hora}`,
    `   👤 Cliente: ${d.cliente}`,
    `   ${d.barberia ? '💈' : '✨'} Servicio: ${d.servicio}`,
    d.profesional ? `   ${lineaDelProfesional(d.profesional.nombre, d.profesional.genero, d.barberia)}` : null,
    `   🆕 ¿Cliente nuevo? ${d.clienteNuevo ? 'Sí' : 'No'}`,
    `   📲 Contacto: ${contacto}`,
    `   📄 Estado: ${ESTADOS_DE_CITA[d.estado] ?? d.estado}`,
  ];
  return lineas.filter((l) => l !== null).join('\n');
}
