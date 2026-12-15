/**
 * Pruebas de qué servicios hace cada profesional de las citas.
 *
 *   node scripts/pruebas-servicios-del-profesional.mjs
 *
 * `serviceIds = []` es «hace todos». Estas pruebas cuidan que desmarcar nunca
 * deje la lista vacía por accidente (volvería a «todos») — el fallo que vio
 * PRIMOR BARBER SHOP.
 */
import {
  alternarServicio,
  haceElServicio,
  haceTodos,
  serviciosAlCrear,
  serviciosQueHace,
} from '../src/lib/servicios-del-profesional.mjs';

let fallos = 0;
let casos = 0;
function prueba(nombre, fn) {
  casos++;
  try {
    fn();
    console.log('ok    ', nombre);
  } catch (e) {
    fallos++;
    console.log('FALLO ', nombre, '\n       ', e.message);
  }
}
const igual = (a, b, d = '') => {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`${d} esperaba ${JSON.stringify(b)} y fue ${JSON.stringify(a)}`);
  }
};

const TRES = ['corte', 'barba', 'cejas'];

prueba('lista vacía = hace todos', () => {
  igual(serviciosQueHace([], TRES), TRES);
  igual(haceTodos([], TRES), true);
  igual(haceElServicio([], 'barba', TRES), true);
});

prueba('desde «todos», desmarcar uno deja los otros dos', () => {
  igual(alternarServicio([], 'barba', TRES), { serviceIds: ['corte', 'cejas'] });
});

prueba('marcar el que faltaba vuelve a «todos» ([])', () => {
  igual(alternarServicio(['corte', 'cejas'], 'barba', TRES), { serviceIds: [] });
});

prueba('desmarcar el último NO lo deja en «todos»: avisa', () => {
  igual(alternarServicio(['corte'], 'corte', TRES), { error: 'minimoUno' });
});

prueba('con un solo servicio, desmarcarlo explica que es el único', () => {
  igual(alternarServicio([], 'unico', ['unico']), { error: 'unicoServicio' });
});

prueba('un servicio borrado no cuenta: no deja al profesional sin nada', () => {
  // Hacía solo «tinte», que ya no existe → se trata como «todos».
  igual(serviciosQueHace(['tinte'], TRES), TRES);
  igual(alternarServicio(['tinte'], 'cejas', TRES), { serviceIds: ['corte', 'barba'] });
});

prueba('el guardado sale en el orden de la lista de servicios', () => {
  igual(alternarServicio(['cejas'], 'corte', TRES), { serviceIds: ['corte', 'cejas'] });
});

prueba('al crear: ninguno o todos = [], algunos = esos', () => {
  igual(serviciosAlCrear([], TRES), []);
  igual(serviciosAlCrear(TRES, TRES), []);
  igual(serviciosAlCrear(['barba', 'xx'], TRES), ['barba']);
});

console.log(fallos ? `\n${fallos} de ${casos} FALLARON` : `\nTODO VERDE — ${casos} casos`);
process.exit(fallos ? 1 : 0);
