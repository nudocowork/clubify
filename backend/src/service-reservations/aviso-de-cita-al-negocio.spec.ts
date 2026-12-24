import { describe, it, expect } from 'vitest';
import { esBarberia, lineaDelProfesional, textoAvisoDeCita } from './aviso-de-cita-al-negocio';

/** Formato pedido por Javier (2026-12-24) para el aviso de cita al negocio. */
const base = {
  kind: 'nueva' as const,
  marca: 'Primor',
  fecha: 'sábado, 26 de diciembre',
  hora: '03:30 p. m.',
  numero: 2,
  cliente: 'Elkin Gómez',
  servicio: 'Corte + Barba',
  profesional: { nombre: 'Julián', genero: 'hombre' as const },
  barberia: true,
  clienteNuevo: true,
  telefono: '+573001112233',
  correo: null,
  estado: 'confirmed',
};

describe('aviso de cita al negocio', () => {
  it('sale con el formato de agenda, línea por línea', () => {
    expect(textoAvisoDeCita(base)).toBe(
      [
        '📋 AGENDA PRIMOR — sábado, 26 de diciembre',
        '',
        '2) ⏰ Hora: 03:30 p. m.',
        '   👤 Cliente: Elkin Gómez',
        '   💈 Servicio: Corte + Barba',
        '   🧔 Barbero: Julián',
        '   🆕 ¿Cliente nuevo? Sí',
        '   📲 Contacto: +573001112233',
        '   📄 Estado: Confirmada',
      ].join('\n'),
    );
  });

  it('barbera mujer lleva su ícono; sin profesional no hay línea', () => {
    expect(textoAvisoDeCita({ ...base, profesional: { nombre: 'Laura', genero: 'mujer' } })).toContain(
      '   👩 Barbera: Laura',
    );
    expect(textoAvisoDeCita({ ...base, profesional: null })).not.toMatch(/Barber|Profesional/);
  });

  it('fuera de barbería no dice «Barbero» ni usa 💈', () => {
    const t = textoAvisoDeCita({ ...base, barberia: false });
    expect(t).not.toContain('Barbero');
    expect(t).not.toContain('💈');
    expect(t).toContain('👨 Profesional: Julián');
    expect(lineaDelProfesional('Ana', 'mujer', false)).toBe('👩 Profesional: Ana');
    expect(lineaDelProfesional('Alex', null, false)).toBe('🧑 Profesional: Alex');
  });

  it('reagendada lo dice, estados en español y correo junto al teléfono', () => {
    const t = textoAvisoDeCita({ ...base, kind: 'reagendada', estado: 'no_show', clienteNuevo: false, correo: 'e@x.com' });
    expect(t).toContain('🔁 Cita reagendada');
    expect(t).toContain('📄 Estado: No llegó');
    expect(t).toContain('🆕 ¿Cliente nuevo? No');
    expect(t).toContain('📲 Contacto: +573001112233 · e@x.com');
  });

  it('detecta barbería por rubro o por nombre', () => {
    expect(esBarberia('barbershop', 'X')).toBe(true);
    expect(esBarberia(null, 'PRIMOR BARBER SHOP')).toBe(true);
    expect(esBarberia('spa', 'Relax')).toBe(false);
  });
});
