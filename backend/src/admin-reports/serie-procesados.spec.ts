import { describe, it, expect } from 'vitest';
import { CobrosService } from './cobros.service';

/**
 * La serie semanal que alimenta la chispa de la tarjeta «Pagos procesados».
 *
 * Lo que se protege aquí es que la chispa TERMINE en la misma cifra que la
 * tarjeta muestra en grande: si el último punto cubriera otra ventana, la
 * línea contaría una historia distinta de la del número que tiene al lado.
 */

const DIA = 24 * 60 * 60 * 1000;
const SEMANA = 7 * DIA;

/** `now` fijo para que los buckets no dependan del reloj de quien corra el test. */
const AHORA = new Date('2026-12-10T12:00:00.000Z');

function prismaFalso(ingresos: Array<{ saleDate: Date; grossUsd: number }>) {
  return {
    incomeRecord: {
      findMany: async ({ where }: any = {}) => {
        const desde: Date | undefined = where?.saleDate?.gte;
        return ingresos.filter((i) => !desde || i.saleDate >= desde);
      },
    },
  } as any;
}

const servicio = (ingresos: Array<{ saleDate: Date; grossUsd: number }> = []) =>
  new CobrosService(prismaFalso(ingresos));

describe('serieProcesados — el histórico semanal de la chispa', () => {
  it('devuelve una semana por punto, de la más antigua a la más reciente', async () => {
    const serie = await servicio().serieProcesados(null, AHORA);

    expect(serie).toHaveLength(12);
    for (let i = 1; i < serie.length; i++) {
      expect(serie[i].semanaDesde.getTime()).toBe(
        serie[i - 1].semanaDesde.getTime() + SEMANA,
      );
    }
  });

  it('el último punto cubre los últimos 7 días — la misma ventana que la tarjeta', async () => {
    const serie = await servicio([
      { saleDate: new Date(AHORA.getTime() - 2 * DIA), grossUsd: 135 },
    ]).serieProcesados(null, AHORA);

    const ultimo = serie[serie.length - 1];
    expect(ultimo.semanaDesde.getTime()).toBe(AHORA.getTime() - SEMANA);
    expect(ultimo.count).toBe(1);
    expect(ultimo.amountUsd).toBe(135);
  });

  it('coloca cada ingreso en la semana que le toca', async () => {
    const serie = await servicio([
      // Hace 3 semanas y pico → antepenúltimo bucket (índice 9 de 0..11).
      { saleDate: new Date(AHORA.getTime() - 3 * SEMANA + DIA), grossUsd: 50 },
      { saleDate: new Date(AHORA.getTime() - 1 * DIA), grossUsd: 80 },
    ]).serieProcesados(null, AHORA);

    expect(serie[9].amountUsd).toBe(50);
    expect(serie[11].amountUsd).toBe(80);
    // Nada se duplica en otros buckets.
    expect(serie.reduce((s, b) => s + b.amountUsd, 0)).toBe(130);
    expect(serie.reduce((s, b) => s + b.count, 0)).toBe(2);
  });

  it('no pierde un ingreso fechado justo en `now`', async () => {
    // El cálculo del índice da exactamente `semanas`, que cae fuera del array:
    // debe acercarse al último bucket en vez de desaparecer. Es dinero cobrado.
    const serie = await servicio([{ saleDate: AHORA, grossUsd: 20 }]).serieProcesados(
      null,
      AHORA,
    );

    expect(serie[serie.length - 1].amountUsd).toBe(20);
    expect(serie.reduce((s, b) => s + b.count, 0)).toBe(1);
  });

  it('suma varios ingresos de la misma semana', async () => {
    const serie = await servicio([
      { saleDate: new Date(AHORA.getTime() - 2 * DIA), grossUsd: 100 },
      { saleDate: new Date(AHORA.getTime() - 3 * DIA), grossUsd: 35.5 },
    ]).serieProcesados(null, AHORA);

    const ultimo = serie[serie.length - 1];
    expect(ultimo.count).toBe(2);
    expect(ultimo.amountUsd).toBe(135.5);
  });

  it('una serie sin ingresos son doce ceros, no un array vacío', async () => {
    // La tarjeta necesita doce puntos para dibujar una línea plana; un array
    // vacío la dejaría sin chispa y parecería un fallo de carga.
    const serie = await servicio().serieProcesados(null, AHORA);

    expect(serie).toHaveLength(12);
    expect(serie.every((b) => b.count === 0 && b.amountUsd === 0)).toBe(true);
  });
});
