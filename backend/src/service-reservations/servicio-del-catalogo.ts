/**
 * Servicios de citas que salen del catálogo del negocio.
 *
 * Antes, al configurar las citas había que escribir cada servicio a mano con su
 * precio, aunque ya estuviera en el catálogo (PRIMOR BARBER SHOP: 6 servicios en
 * el catálogo y ninguno en citas, 2026-12-14). Ahora se traen del catálogo y el
 * catálogo manda: nombre, descripción y precio. Aquí solo se elige la duración.
 *
 * El catálogo se edita por muchos caminos (editor, copias sincronizadas entre
 * cartas, onboarding), así que en vez de engancharlos todos, el servicio se
 * refresca al leerlo (panel y página pública de reservas).
 */

export type ProductoDelCatalogo = {
  id: string;
  name: string;
  description: string | null;
  basePrice: unknown; // Decimal de Prisma
};

export type ServicioEnlazado = {
  id: string;
  productId: string | null;
  name: string;
  description: string | null;
  priceCents: number | null;
  isActive: boolean;
};

/** Precio del catálogo en centavos. 0 = «precio a consultar»: sin precio. */
export function centavosDelCatalogo(basePrice: unknown): number | null {
  const n = Number(basePrice);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100);
}

/**
 * Lo que hay que cambiar en el servicio para que coincida con su producto.
 * - `null`: nada que cambiar.
 * - Producto borrado: el servicio se desactiva y queda como «a mano», sin
 *   borrarlo, porque borrarlo se llevaría sus citas.
 */
export function cambiosDesdeElCatalogo(
  servicio: ServicioEnlazado,
  producto: ProductoDelCatalogo | null,
): { name?: string; description?: string | null; priceCents?: number | null; isActive?: boolean; productId?: null } | null {
  if (!servicio.productId) return null;
  if (!producto) return { productId: null, isActive: false };
  const cambios: { name?: string; description?: string | null; priceCents?: number | null } = {};
  const nombre = producto.name.trim();
  if (nombre && nombre !== servicio.name) cambios.name = nombre;
  const descripcion = producto.description?.trim() || null;
  if (descripcion !== (servicio.description ?? null)) cambios.description = descripcion;
  const precio = centavosDelCatalogo(producto.basePrice);
  if (precio !== servicio.priceCents) cambios.priceCents = precio;
  return Object.keys(cambios).length ? cambios : null;
}
