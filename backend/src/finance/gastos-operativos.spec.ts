import { describe, expect, it } from 'vitest';
import { bajaDesdeValida, cambiarDesde, leerHistorial, mesesEntre, montoDelMes, totalDelMes, vigenteEn, GastoOperativo } from './gastos-operativos';

const vercel = (h: Record<string, number> = {}, extra: Partial<GastoOperativo> = {}): GastoOperativo => ({
  id: 'v', amountUsd: 150, periodicity: 'MENSUAL', active: true, historial: h, ...extra,
});

describe('gastos operativos', () => {
  it('cuenta en todos los meses desde mayo de 2026 y en ninguno antes', () => {
    expect(montoDelMes(vercel(), '2026-04')).toBe(0);
    expect(montoDelMes(vercel(), '2026-05')).toBe(150);
    expect(montoDelMes(vercel(), '2026-10')).toBe(150);
  });

  it('un gasto creado en noviembre cuenta desde noviembre, no en los meses anteriores', () => {
    const g = vercel({}, { altaMes: '2026-11' });
    expect(montoDelMes(g, '2026-10')).toBe(0);
    expect(vigenteEn(g, '2026-10')).toBe(false);
    expect(montoDelMes(g, '2026-11')).toBe(150);
    expect(montoDelMes(g, '2026-12')).toBe(150);
  });

  it('eliminarlo en noviembre deja octubre intacto y lo quita de noviembre en adelante', () => {
    const g = vercel({}, { altaMes: '2026-09', bajaMes: '2026-11' });
    expect(montoDelMes(g, '2026-10')).toBe(150);
    expect(vigenteEn(g, '2026-11')).toBe(false);
    expect(vigenteEn(g, '2026-12')).toBe(false);
  });

  it('un cambio vale desde su mes hasta el siguiente cambio, sin tocar los anteriores', () => {
    const g = vercel({ '2026-12': 200, '2027-03': 180 });
    expect(montoDelMes(g, '2026-11')).toBe(150);
    expect(montoDelMes(g, '2026-12')).toBe(200);
    expect(montoDelMes(g, '2027-02')).toBe(200);
    expect(montoDelMes(g, '2027-03')).toBe(180);
  });

  it('fija el monto desde cualquier mes válido (el candado por cierre lo pone el servicio)', () => {
    expect(cambiarDesde(vercel(), '2026-11', 10)).toEqual({ '2026-11': 10 });
    expect(cambiarDesde(vercel(), '2026-10', 10)).toEqual({ '2026-10': 10 });
    expect(() => cambiarDesde(vercel(), '2026-13', 10)).toThrow(/AAAA-MM/);
    expect(() => cambiarDesde(vercel(), '2026-11', -5)).toThrow(/mayor o igual/);
  });

  it('pasa quincenal y anual a su valor mensual', () => {
    expect(montoDelMes(vercel({}, { periodicity: 'QUINCENAL', amountUsd: 20 }), '2026-06')).toBe(40);
    expect(montoDelMes(vercel({}, { periodicity: 'ANUAL', amountUsd: 120 }), '2026-06')).toBe(10);
  });

  it('un gasto inactivo no cuenta; los totales suman por mes', () => {
    const gastos = [vercel(), vercel({}, { id: 'r', amountUsd: 30 }), vercel({}, { id: 'x', active: false })];
    expect(totalDelMes(gastos, '2026-07')).toBe(180);
  });

  it('lee un historial dañado como vacío y descarta claves que no son meses', () => {
    expect(leerHistorial('no json')).toEqual({});
    expect(leerHistorial('{"2026-12": 40, "basura": 3, "2026-13": 1}')).toEqual({ '2026-12': 40 });
  });

  it('enumera meses cruzando el año', () => {
    expect(mesesEntre('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
  });

  it('dado de baja: cuenta hasta el mes anterior, y desde su mes de baja ya no', () => {
    const g = vercel({}, { bajaMes: '2026-11' });
    expect(montoDelMes(g, '2026-10')).toBe(150); // octubre conserva su costo
    expect(montoDelMes(g, '2026-11')).toBe(0); // noviembre: eliminado
    expect(montoDelMes(g, '2026-12')).toBe(0); // y de ahí en adelante, nada
  });

  it('la baja respeta un cambio de monto anterior y no toca los meses previos', () => {
    const g = vercel({ '2026-10': 80 }, { bajaMes: '2026-12' });
    expect(montoDelMes(g, '2026-09')).toBe(150);
    expect(montoDelMes(g, '2026-10')).toBe(80);
    expect(montoDelMes(g, '2026-11')).toBe(80);
    expect(montoDelMes(g, '2026-12')).toBe(0);
  });

  it('un bajaMes con formato inválido se ignora (sigue contando)', () => {
    expect(montoDelMes(vercel({}, { bajaMes: 'basura' }), '2026-12')).toBe(150);
  });

  it('la baja valida el formato del mes (el candado por cierre lo pone el servicio)', () => {
    expect(bajaDesdeValida('2026-11')).toBe('2026-11');
    expect(bajaDesdeValida('2026-10')).toBe('2026-10');
    expect(() => bajaDesdeValida('basura')).toThrow(/AAAA-MM/);
  });
});
