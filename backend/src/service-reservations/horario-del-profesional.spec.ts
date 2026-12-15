import { describe, it, expect } from 'vitest';
import { horarioQueAplica } from './horario-del-profesional';

describe('horarioQueAplica', () => {
  it('sin profesional: horario general', () => {
    expect(horarioQueAplica(null, 0)).toBeNull();
    expect(horarioQueAplica(undefined, 5)).toBeNull();
  });

  it('profesional sin franjas propias: usa el general (caso PRIMOR)', () => {
    expect(horarioQueAplica('juan', 0)).toBeNull();
  });

  it('profesional con horario especial: solo el suyo', () => {
    expect(horarioQueAplica('juan', 3)).toBe('juan');
  });
});
