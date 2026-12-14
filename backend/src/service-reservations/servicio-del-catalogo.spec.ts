import { describe, it, expect } from 'vitest';
import { cambiosDesdeElCatalogo, centavosDelCatalogo } from './servicio-del-catalogo';

const servicio = (over = {}) => ({
  id: 's1',
  productId: 'p1',
  name: 'Corte clásico',
  description: null as string | null,
  priceCents: 2500000,
  isActive: true,
  ...over,
});
const producto = (over = {}) => ({
  id: 'p1',
  name: 'Corte clásico',
  description: '',
  basePrice: '25000.00',
  ...over,
});

describe('centavosDelCatalogo', () => {
  it('convierte el Decimal del catálogo a centavos', () => {
    expect(centavosDelCatalogo('25000.00')).toBe(2500000);
    expect(centavosDelCatalogo(6900)).toBe(690000);
  });
  it('precio 0 o inválido = sin precio («a consultar»)', () => {
    expect(centavosDelCatalogo('0')).toBeNull();
    expect(centavosDelCatalogo(null)).toBeNull();
    expect(centavosDelCatalogo('abc')).toBeNull();
  });
});

describe('cambiosDesdeElCatalogo', () => {
  it('sin cambios en el catálogo no toca nada', () => {
    expect(cambiosDesdeElCatalogo(servicio(), producto())).toBeNull();
  });

  it('el precio del catálogo manda', () => {
    expect(cambiosDesdeElCatalogo(servicio(), producto({ basePrice: '30000' }))).toEqual({
      priceCents: 3000000,
    });
  });

  it('renombrar o describir en el catálogo llega al servicio', () => {
    expect(
      cambiosDesdeElCatalogo(servicio(), producto({ name: ' Corte + barba ', description: 'Incluye lavado' })),
    ).toEqual({ name: 'Corte + barba', description: 'Incluye lavado' });
  });

  it('producto borrado: el servicio se desactiva y se suelta, sin borrarlo', () => {
    expect(cambiosDesdeElCatalogo(servicio(), null)).toEqual({ productId: null, isActive: false });
  });

  it('un servicio creado a mano no se toca', () => {
    expect(cambiosDesdeElCatalogo(servicio({ productId: null }), producto({ basePrice: '1' }))).toBeNull();
  });

  it('no reactiva un servicio que el negocio apagó en citas', () => {
    const c = cambiosDesdeElCatalogo(servicio({ isActive: false }), producto({ basePrice: '30000' }));
    expect(c).toEqual({ priceCents: 3000000 });
  });
});
