import { describe, expect, it } from 'vitest';
import { negritaUnicode, recortarTexto } from './negrita-unicode';

describe('negritaUnicode', () => {
  it('pasa letras y números a negrita', () => {
    expect(negritaUnicode('Hola 2x1')).toBe('𝗛𝗼𝗹𝗮 𝟮𝘅𝟭');
  });

  it('conserva tildes y eñe como marca encima de la letra en negrita', () => {
    const r = negritaUnicode('café año');
    expect(r).toBe('𝗰𝗮𝗳𝗲́ 𝗮𝗻̃𝗼');
    // Ninguna letra latina suelta: todo lo que tiene versión gruesa la usa.
    expect(/[a-z]/i.test(r)).toBe(false);
  });

  it('deja igual emojis y signos', () => {
    expect(negritaUnicode('¡Ven! ☕')).toBe('¡𝗩𝗲𝗻! ☕');
  });
});

describe('recortarTexto', () => {
  it('no parte una letra en negrita por la mitad', () => {
    const r = recortarTexto(negritaUnicode('abc'), 2);
    expect(r).toBe('𝗮𝗯');
    // Sin mitades de par sustituto sueltas.
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(r)).toBe(false);
  });
});
