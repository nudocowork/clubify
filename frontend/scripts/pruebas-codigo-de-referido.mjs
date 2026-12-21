#!/usr/bin/env node
/**
 * El código de afiliado guardado en el navegador vence a los 30 días.
 *   node scripts/pruebas-codigo-de-referido.mjs
 * Caso real: SEOUL (2026-12-21), venta de la compañía que salió a nombre de
 * Nicolas Rojas porque el navegador recordaba su código sin vencimiento.
 */
import { codigoDeReferidoVigente, guardarCodigoDeReferido, olvidarCodigoDeReferido, VIGENCIA_MS } from '../src/lib/codigo-de-referido.mjs';

function almacen(inicial = {}) {
  const m = new Map(Object.entries(inicial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}
let fallos = 0;
function caso(nombre, ok) { console.log(`${ok ? 'OK ' : 'FALLA'} ${nombre}`); if (!ok) fallos++; }

const T = 1_800_000_000_000;
{ const s = almacen(); guardarCodigoDeReferido(s, 'jtk24h9z', T); caso('recién guardado vale, en mayúsculas', codigoDeReferidoVigente(s, T + 1000) === 'JTK24H9Z'); }
{ const s = almacen(); guardarCodigoDeReferido(s, 'ABCD1234', T); caso('a los 29 días sigue valiendo', codigoDeReferidoVigente(s, T + VIGENCIA_MS - 86400000) === 'ABCD1234'); }
{ const s = almacen(); guardarCodigoDeReferido(s, 'ABCD1234', T); caso('a los 31 días ya no vale', codigoDeReferidoVigente(s, T + VIGENCIA_MS + 86400000) === null); caso('y se borra del navegador', s.getItem('clubify:ref') === null && s.getItem('clubify:ref:at') === null); }
{ const s = almacen({ 'clubify:ref': 'JTK24H9Z' }); caso('un código viejo sin fecha (el de SEOUL) no vale', codigoDeReferidoVigente(s, T) === null); }
{ const s = almacen(); guardarCodigoDeReferido(s, 'AAAA1111', T); guardarCodigoDeReferido(s, 'AAAA1111', T + VIGENCIA_MS - 1000); caso('volver a abrir el enlace renueva los 30 días', codigoDeReferidoVigente(s, T + VIGENCIA_MS + 86400000) === 'AAAA1111'); }
{ const s = almacen(); caso('sin código guardado: null', codigoDeReferidoVigente(s, T) === null); guardarCodigoDeReferido(s, '  ', T); caso('un código vacío no se guarda', s.getItem('clubify:ref') === null); }
{ const s = almacen(); guardarCodigoDeReferido(s, 'AAAA1111', T); olvidarCodigoDeReferido(s); caso('olvidar borra código y fecha', s.m.size === 0); }

if (fallos) { console.log(`\n${fallos} FALLA(S)`); process.exit(1); }
console.log('\nTODO VERDE');
