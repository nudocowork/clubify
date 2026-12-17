/**
 * Lo que queda en el historial cuando un negocio elimina a un cliente.
 *
 * El borrado se lleva la ficha, los pases y los sellos (cascade). Esto es lo
 * único que sobrevive, así que guarda lo necesario para responder «¿quién la
 * borró?» y para devolverle a mano los sellos si se vuelve a registrar.
 */
type PaseDelCliente = {
  id: string;
  status: string;
  stampsCount: number;
  pointsBalance: unknown;
  visitsCount: number;
  issuedAt: Date;
  card?: { name: string } | null;
};

type ClienteABorrar = {
  fullName: string;
  phone: string | null;
  email: string | null;
  createdAt: Date;
  totalOrdersCount: number;
  passes?: PaseDelCliente[];
};

export function resumenDelClienteBorrado(c: ClienteABorrar, suplantadoPor: string | null) {
  return {
    fullName: c.fullName,
    phone: c.phone,
    email: c.email,
    registradoEl: c.createdAt.toISOString(),
    pedidos: c.totalOrdersCount,
    pases: (c.passes ?? []).map((p) => ({
      id: p.id,
      tarjeta: p.card?.name ?? null,
      estado: p.status,
      sellos: p.stampsCount,
      puntos: Number(p.pointsBalance ?? 0),
      visitas: p.visitsCount,
      emitidoEl: p.issuedAt.toISOString(),
    })),
    // Si un admin de Clubify entró como el negocio, el actor es el dueño;
    // sin esto parecería que lo borró el negocio.
    ...(suplantadoPor ? { suplantadoPor } : {}),
  };
}
