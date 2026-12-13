import { describe, it, expect } from 'vitest';
import { esCobroYaVisto } from './cobro-ya-visto';

/** Contabilidad falsa: las transacciones de Hotmart que ya tienen ingreso. */
function contabilidad(txs: string[], opts: { falla?: boolean } = {}) {
  return {
    incomeRecord: {
      findFirst: async ({ where }: { where: { gateway: 'HOTMART'; externalTxId: string } }) => {
        if (opts.falla) throw new Error('sin conexión');
        return txs.includes(where.externalTxId) ? { id: 'ing-' + where.externalTxId } : null;
      },
    },
  };
}

describe('esCobroYaVisto', () => {
  it('La burguesía: el COMPLETE del primero de dos cobros no es un pago nuevo', async () => {
    // Guardada: HP1459528689 (el segundo cobro del 5-dic). Llega el cierre de
    // garantía de HP4277799058, que ya tiene su ingreso.
    const prisma = contabilidad(['HP4277799058', 'HP1459528689']);
    expect(await esCobroYaVisto(prisma, 'HP4277799058', 'HP1459528689')).toBe(true);
  });

  it('el re-aviso de la transacción guardada es el mismo pago', async () => {
    expect(await esCobroYaVisto(contabilidad([]), 'HP1', 'HP1')).toBe(true);
  });

  it('una renovación de verdad (transacción sin ingreso) sí es nueva', async () => {
    const prisma = contabilidad(['HP1']);
    expect(await esCobroYaVisto(prisma, 'HP2', 'HP1')).toBe(false);
  });

  it('el primer cobro de un negocio sin transacción guardada es nuevo', async () => {
    expect(await esCobroYaVisto(contabilidad([]), 'HP9', null)).toBe(false);
  });

  it('sin transacción en el payload no se puede afirmar que ya se vio', async () => {
    expect(await esCobroYaVisto(contabilidad(['HP1']), undefined, 'HP1')).toBe(false);
  });

  it('si Contabilidad no responde, se comporta como antes', async () => {
    const prisma = contabilidad(['HP2'], { falla: true });
    expect(await esCobroYaVisto(prisma, 'HP2', 'HP1')).toBe(false);
    expect(await esCobroYaVisto(prisma, 'HP1', 'HP1')).toBe(true);
  });
});
