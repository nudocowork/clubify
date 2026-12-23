/**
 * Título en negrita para el aviso del iPhone.
 *
 * El aviso de Apple Wallet es texto plano: Apple solo pone en negrita el
 * nombre del negocio y no acepta formato. Los negocios querían su título
 * destacado igual (Altieri, 2026-12-22), así que se escribe con las letras
 * «Mathematical Sans-Serif Bold» de Unicode, que el iPhone pinta gruesas.
 *
 * Esas letras no existen con tilde ni eñe. Por eso se descompone el texto
 * (NFD): «é» = «e» + tilde combinante; la «e» pasa a negrita y la tilde se
 * queda encima. Lo que no tiene versión en negrita (emojis, ¿, ¡, signos) se
 * deja igual.
 */
const MAYUSCULA_A = 0x1d5d4; // 𝗔
const MINUSCULA_A = 0x1d5ee; // 𝗮
const DIGITO_0 = 0x1d7ec; // 𝟬

export function negritaUnicode(texto: string): string {
  let out = '';
  for (const ch of texto.normalize('NFD')) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x41 && c <= 0x5a) out += String.fromCodePoint(MAYUSCULA_A + c - 0x41);
    else if (c >= 0x61 && c <= 0x7a) out += String.fromCodePoint(MINUSCULA_A + c - 0x61);
    else if (c >= 0x30 && c <= 0x39) out += String.fromCodePoint(DIGITO_0 + c - 0x30);
    else out += ch;
  }
  return out;
}

/**
 * Recorta por caracteres visibles, no por unidades UTF-16: cada letra en
 * negrita ocupa dos, y `slice` podía partir una por la mitad y dejar un
 * símbolo roto al final del aviso.
 */
export function recortarTexto(texto: string, max: number): string {
  const chars = Array.from(texto);
  return chars.length <= max ? texto : chars.slice(0, max).join('');
}
