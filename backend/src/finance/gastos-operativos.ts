/**
 * Gastos operativos (Railway, Vercel, Neon, Canva…) en la cascada de utilidad.
 *
 * Javier, 2026-11-03: cada gasto operativo cuenta en TODOS los meses desde
 * mayo de 2026, se resta en la cascada en su propia línea y su valor se puede
 * cambiar para los meses que vienen sin reescribir los que ya pasaron.
 *
 * No se generan egresos por mes: el gasto vive en `RecurringExpense` y el
 * monto de cada mes se DERIVA de un historial de cambios ("desde 2026-12 vale
 * 40"). Así un cambio hacia adelante nunca toca un mes ya cerrado, y no hay
 * cientos de filas que mantener en sincronía con la tabla de recurrentes.
 *
 * El historial se guarda en `Setting` (`gastoOperativo.<id>`) para no tocar el
 * esquema: producción tiene índices que Prisma no sabe expresar.
 */

/** Primer mes en el que cuentan los gastos operativos. */
export const MES_INICIAL = '2026-05';

export const PREFIJO_HISTORIAL = 'gastoOperativo.';
/**
 * El mes DESDE el que un gasto se da de baja: deja de contar en la cascada y
 * de salir en la vista de ese mes en adelante, SIN tocar los meses anteriores
 * (Javier, PDF 19: «si lo elimino en noviembre, de octubre hacia atrás no se
 * toca, en noviembre se elimina y de ahí en adelante no vuelve a salir»). Se
 * guarda en `Setting` (`gastoOperativoBaja.<id>` = "YYYY-MM") para no tocar el
 * esquema, igual que el historial de montos.
 */
export const PREFIJO_BAJA = 'gastoOperativoBaja.';
/**
 * El mes DESDE el que un gasto empieza a contar (Javier, 2026-12-08): «si estoy
 * en noviembre solo me deben aparecer los valores de noviembre». Un gasto creado
 * estando en noviembre cuenta de noviembre en adelante, NO desde mayo. Se guarda
 * en `Setting` (`gastoOperativoAlta.<id>` = "YYYY-MM"), igual que la baja. Sin
 * alta (gastos de antes de este cambio) cuenta desde `MES_INICIAL`.
 */
export const PREFIJO_ALTA = 'gastoOperativoAlta.';

/** "YYYY-MM" → monto mensual a partir de ese mes (hasta el siguiente cambio). */
export type Historial = Record<string, number>;

export interface GastoOperativo {
  id: string;
  amountUsd: number;
  periodicity: string;
  active: boolean;
  historial: Historial;
  /** Mes "YYYY-MM" desde el que está dado de baja; null si sigue vigente. */
  bajaMes?: string | null;
  /** Mes "YYYY-MM" desde el que cuenta; null = desde `MES_INICIAL`. */
  altaMes?: string | null;
}

/** ¿El gasto cuenta (y se ve) en `mes`? Entre su alta y su baja. */
export function vigenteEn(g: GastoOperativo, mes: string): boolean {
  if (!g.active || mes < MES_INICIAL) return false;
  if (g.altaMes && esMes(g.altaMes) && mes < g.altaMes) return false;
  if (g.bajaMes && esMes(g.bajaMes) && mes >= g.bajaMes) return false;
  return true;
}

const ES_MES = /^\d{4}-(0[1-9]|1[0-2])$/;
export const esMes = (m: string) => ES_MES.test(m);

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Mes siguiente de "YYYY-MM". */
export function mesSiguiente(mes: string): string {
  const [y, m] = mes.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

/** Meses de `desde` a `hasta`, ambos incluidos. */
export function mesesEntre(desde: string, hasta: string): string[] {
  const out: string[] = [];
  for (let m = desde; m <= hasta && out.length < 240; m = mesSiguiente(m)) out.push(m);
  return out;
}

/**
 * Monto mensual equivalente del valor con que se creó el gasto. La grilla y la
 * cascada son por mes: uno quincenal pesa el doble y uno anual se reparte.
 */
export function mensualizar(amountUsd: number, periodicity: string): number {
  switch ((periodicity ?? '').toUpperCase()) {
    case 'QUINCENAL':
      return r2(amountUsd * 2);
    case 'ANUAL':
      return r2(amountUsd / 12);
    default:
      return r2(amountUsd);
  }
}

export function leerHistorial(valor: string | null | undefined): Historial {
  if (!valor) return {};
  try {
    const o = JSON.parse(valor);
    const out: Historial = {};
    for (const [k, v] of Object.entries(o ?? {})) {
      const n = Number(v);
      if (esMes(k) && Number.isFinite(n) && n >= 0) out[k] = n;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Lo que cuesta el gasto en `mes`: el último cambio hecho en ese mes o antes;
 * sin cambios, su valor mensual de alta. Antes de mayo de 2026, nada.
 *
 * Un gasto INACTIVO no cuenta en ningún mes. Para dejar de contarlo a partir
 * de un mes concreto se le pone 0 desde ese mes: así los meses anteriores
 * conservan lo que costó.
 */
export function montoDelMes(g: GastoOperativo, mes: string): number {
  // Antes de su alta no existía; desde su baja (incluida) ya no cuenta. Los
  // meses del medio conservan lo que costaron.
  if (!vigenteEn(g, mes)) return 0;
  let vigente: string | null = null;
  for (const k of Object.keys(g.historial)) {
    if (k <= mes && (vigente === null || k > vigente)) vigente = k;
  }
  return vigente !== null ? r2(g.historial[vigente]) : mensualizar(g.amountUsd, g.periodicity);
}

/** Total de todos los gastos operativos en `mes`. */
export function totalDelMes(gastos: GastoOperativo[], mes: string): number {
  return r2(gastos.reduce((a, g) => a + montoDelMes(g, mes), 0));
}

/**
 * Cambia el valor desde `mes` en adelante, hasta el siguiente cambio que ya
 * existiera. Los meses anteriores no se mueven. Quién PUEDE tocar un mes lo
 * decide el estado del cierre (Javier, PDF 2026-12-03: un mes que no se ha
 * cerrado se edita; uno cerrado, no, salvo que se reabra) — ese candado va en
 * `ExpenseService`, aquí solo se valida el formato y el monto.
 */
export function cambiarDesde(
  g: GastoOperativo,
  mes: string,
  montoUsd: number,
): Historial {
  if (!esMes(mes)) throw new Error('El mes va en formato AAAA-MM.');
  if (!Number.isFinite(montoUsd) || montoUsd < 0) throw new Error('El monto debe ser un número mayor o igual a 0.');
  return { ...g.historial, [mes]: r2(montoUsd) };
}

/** Valida el formato del mes de baja (AAAA-MM) y lo devuelve normalizado. El
 *  candado por cierre lo aplica `ExpenseService`. */
export function bajaDesdeValida(mes: string): string {
  if (!esMes(mes)) throw new Error('El mes va en formato AAAA-MM.');
  return mes;
}
