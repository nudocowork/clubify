// Cada negocio tiene sus propios datos (prototipo multi-negocio, 8-dic-2026).
// - El negocio activo sale de ?negocio=<id> o del último que se abrió. "nudo" es el negocio de ejemplo.
// - Todo lo que se guarda en el navegador (inventario, usuarios, automatizaciones…) queda separado por
//   negocio: la misma llave se guarda como "clubify2-<negocio>::…". El Master Admin es de Clubify y no se separa.
// - Un negocio nuevo arranca vacío: sin mesas, ventas, clientes ni personal de ejemplo. Lo que tiene sale
//   de su alta ("perfil"), hecha con el asistente de Empezar desde cero (alta.js).
(function () {
  const COMUNES = ['clubify2-negocio', 'clubify2-master-v1'];
  let id = 'nudo';
  try {
    const q = new URLSearchParams(location.search).get('negocio');
    if (q) localStorage.setItem('clubify2-negocio', q);
    id = localStorage.getItem('clubify2-negocio') || 'nudo';
  } catch (e) { /* sin almacenamiento: negocio de ejemplo */ }
  window.NEGOCIO_ID = id;
  // Abre otro negocio (o el mismo desde cero) recargando la página: cada negocio carga sus propios datos.
  window.irNegocio = (neg, hash) => {
    const q = `?negocio=${encodeURIComponent(neg)}&como=gerente`;
    if (location.search === q) { location.hash = hash; location.reload(); } else location.href = `${location.pathname}${q}${hash}`;
  };
  const SP = Storage.prototype, G = SP.getItem, SS = SP.setItem, R = SP.removeItem;
  // Lectura sin separar (la usa el Master Admin para ver el estado de todos los negocios).
  window.lsRaw = { get: (k) => { try { return G.call(localStorage, k); } catch (e) { return null; } }, set: (k, v) => { try { SS.call(localStorage, k, v); } catch (e) { /* memoria */ } }, del: (k) => { try { R.call(localStorage, k); } catch (e) { /* memoria */ } } };
  if (id !== 'nudo') {
    const P = SP, g = G, s = SS, r = R;
    const llave = (k) => (typeof k === 'string' && k.startsWith('clubify2-') && !COMUNES.includes(k) ? `clubify2-${id}::${k.slice(9)}` : k);
    P.getItem = function (k) { return g.call(this, llave(k)); };
    P.setItem = function (k, v) { return s.call(this, llave(k), v); };
    P.removeItem = function (k) { return r.call(this, llave(k)); };
  }
  // La cuenta de Clubify Fidelización de un negocio (nombre, país, dueño, usuarios y clientes).
  window.cuentaFid = (neg) => {
    let M = null; try { M = JSON.parse(window.lsRaw.get('clubify2-master-v1')); } catch (e) { M = null; }
    const lista = (M && M.negocios) || window.masterSeed().negocios, base = window.masterSeed().negocios.find((x) => x.id === neg) || {};
    const n = lista.find((x) => x.id === neg);
    return n ? { ...base, ...n, cuenta: n.cuenta || base.cuenta, usuarios: n.usuarios || base.usuarios || [], clientes: n.clientes || base.clientes || [] } : null;
  };
  let perfil = null;
  try { perfil = id === 'nudo' ? null : JSON.parse(localStorage.getItem('clubify2-perfil')); } catch (e) { perfil = null; }
  window.PERFIL = perfil;
  window.NEGOCIO_NUEVO = id !== 'nudo' && !perfil;
  if (id === 'nudo') return;

  const D = window.DATA;
  const F = window.cuentaFid(id) || {};
  const P = perfil || { nombre: 'Negocio nuevo', ciudad: '', gerente: { nombre: '', apellidos: '' }, equipo: [], salones: [], categorias: [], productos: [], medios: ['Efectivo'], base: 0, propina: 10, dian: { fe: false } };
  const COLORES = ['#EA580C', '#7C3AED', '#0284C7', '#BE185D', '#4D7C0F', '#0E7490', '#B45309', '#1D4ED8'];
  const ini = (n) => n.trim().split(/\s+/).slice(0, 2).map((x) => x[0]).join('').toUpperCase() || '?';
  const gerente = `${P.gerente.nombre} ${P.gerente.apellidos || ''}`.trim();
  const personas = [{ nombre: P.gerente.nombre }, ...(P.equipo || [])].filter((u) => u.nombre);

  // Plano inicial: las mesas de cada salón en filas (luego se mueven en Editar plano).
  const MEDIDA = { square: [104, 90], round: [104, 104], rect: [118, 140] };
  let n = 0;
  const mesas = [];
  (P.salones || []).forEach((sa) => {
    const lista = [...Array(sa.cuadradas || 0).fill('square'), ...Array(sa.redondas || 0).fill('round'), ...Array(sa.rect || 0).fill('rect')];
    lista.forEach((forma, i) => {
      const [w, h] = MEDIDA[forma], col = i % 5, fila = Math.floor(i / 5);
      mesas.push({ n: ++n, salon: sa.id, estado: 'libre', forma, puestos: forma === 'rect' ? 6 : forma === 'round' ? 4 : 2, x: 30 + col * 136, y: 30 + fila * 150, w, h });
    });
  });
  const precios = {}, productos = [];
  (P.productos || []).forEach((p) => { precios[p.nombre] = p.precio; productos.push({ nombre: p.nombre, cat: p.cat, precio: p.precio, costo: 0, stock: null, activo: true, imp: p.imp }); });
  const cats = (P.categorias || []).filter((c) => productos.some((p) => p.cat === c));
  const medios = P.medios && P.medios.length ? P.medios : ['Efectivo'];
  // En la caja la tarjeta se llama "Tarjeta (datáfono)", como en el arqueo.
  const cero = Object.fromEntries(medios.map((m) => [m === 'Tarjeta' ? 'Tarjeta (datáfono)' : m, 0]));
  Object.keys(D.tablas).forEach((k) => (D.tablas[k].rows = []));

  Object.assign(D, {
    negocio: { nombre: P.nombre, sede: P.ciudad || '', usuario: gerente, rol: 'Gerente', razon: P.razon || P.nombre, nit: P.nit || '', dir: P.dir || '', ciudad: P.ciudad || '', tel: P.tel || '', correo: P.gerente.correo || '' },
    tarjeta: { ...D.tarjeta, nombre: `Tarjeta ${P.nombre}` },
    salones: (P.salones || []).map((s) => ({ id: s.id, nombre: s.nombre })),
    mesas, muros: {}, pedidos: {},
    meseros: Object.fromEntries(personas.map((u, i) => [u.nombre.split(' ')[0], [ini(u.nombre), COLORES[i % COLORES.length]]])),
    config: { serviciosYProductos: !!P.servicios },
    servicios: [],
    carta: cats.map((c) => [c, productos.filter((p) => p.cat === c).map((p) => p.nombre)]),
    precios, productos, rapidos: productos.slice(0, 10).map((p) => p.nombre),
    wallet: {},
    feDocs: { ...D.feDocs, disponibles: 0, consumoMes: 0, historial: [] },
    consecutivos: { pos: (P.dian && +P.dian.desde) || 1, factura: 1, venta: 1 },
    ventas: [], topMeseros: { semana: {}, mes: {} },
    arqueo: { caja: 'Caja principal', abre: gerente, desde: 'Hoy', inicial: +P.base || 0, ventas: { ...cero }, contado: { ...cero }, movimientos: [], historial: [] },
    // Los clientes son los mismos de Clubify Fidelización: no se crean otros.
    clientes: (F.clientes || []).map((c) => ({ nombre: c.nombre, tel: c.tel, compras: c.compras || 0, ultima: '—', gastado: 0, sellos: c.sellos || 0, seg: c.seg || 'Nuevo', fe: false })), kds: { 'Pendiente': [], 'En preparación': [], 'Terminado': [] },
    ventasHora: [[7, 0], [8, 0], [9, 0], [10, 0], [11, 0], [12, 0], [13, 0], [14, 0], [15, 0], [16, 0], [17, 0], [18, 0]], top: [],
    medios, propinaSugerida: Math.min(10, +P.propina || 0),
  });
})();
