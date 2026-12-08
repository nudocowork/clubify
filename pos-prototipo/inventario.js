// Inventario de Clubify Facturación: productos (directos o elaborados), combos (recetas) e ingredientes.
// Todo se simula en el navegador. Los ingredientes se descuentan UNA sola vez, al registrar la producción;
// vender un elaborado solo descuenta lo que está "listo para vender".
(function () {
  const KEY = 'clubify2-inventario-v4';

  // ---------- Unidades ----------
  // Cada ingrediente guarda su existencia en una unidad base (g, ml o und); kg y L se convierten.
  const UNITS = { g: ['masa', 1], kg: ['masa', 1000], ml: ['vol', 1], L: ['vol', 1000], und: ['und', 1] };
  const compat = (base) => Object.keys(UNITS).filter((u) => UNITS[u][0] === UNITS[base][0]);
  const toBase = (q, u) => q * UNITS[u][1];
  const n2 = (v) => Number(v).toLocaleString('es-CO', { maximumFractionDigits: 2 });
  const fmt = (q, base) => (base === 'g' && Math.abs(q) >= 1000 ? `${n2(q / 1000)} kg` : base === 'ml' && Math.abs(q) >= 1000 ? `${n2(q / 1000)} L` : `${n2(q)} ${base}`);
  // Acepta "0,2" y "2.5" como decimales, y "5.000" como cinco mil (punto de miles con 3 dígitos).
  const num = (v) => {
    let t = String(v).trim().replace(/\s|\$/g, '');
    if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
    else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
    const x = parseFloat(t); return Number.isFinite(x) && /^-?\d*\.?\d+$/.test(t) ? x : NaN;
  };
  const slug = (t) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Date.now().toString(36);

  function seed() {
    // Negocio nuevo: arranca sin inventario, solo con las categorías que eligió en su alta.
    if (window.PERFIL) return { ingredientes: [], productos: [], recetas: [], mov: [], categorias: [...(window.PERFIL.categorias || [])], fichas: [] };
    return {
      ingredientes: [
        { id: 'harina', cod: 'HDT', nombre: 'Harina de trigo', base: 'g', stock: 0, min: 1000, costo: 4 },
        { id: 'azucar', cod: 'AZU', nombre: 'Azúcar', base: 'g', stock: 0, min: 500, costo: 3.6 },
        { id: 'huevos', cod: 'HUE', nombre: 'Huevos', base: 'und', stock: 0, min: 6, costo: 600 },
        { id: 'mantequilla', cod: 'MAN', nombre: 'Mantequilla', base: 'g', stock: 1200, min: 500, costo: 28 },
        { id: 'chocolate', cod: 'CEB', nombre: 'Chocolate en barra', base: 'g', stock: 900, min: 300, costo: 45 },
        { id: 'leche', cod: 'LEE', nombre: 'Leche entera', base: 'ml', stock: 8000, min: 20000, costo: 4.5 },
      ],
      productos: [
        { id: 'coca', nombre: 'Coca-Cola 400 ml', cat: 'Bebidas', precio: 4500, tipo: 'directo', stock: 24, min: 20 },
        { id: 'pandebono', nombre: 'Pandebono', cat: 'Panadería', precio: 3500, tipo: 'directo', stock: 16, min: 15 },
        { id: 'agua-gas', nombre: 'Agua con gas', cat: 'Bebidas', precio: 6500, tipo: 'directo', stock: 6, min: 12 },
        { id: 'brownie', nombre: 'Brownie', cat: 'Postres', precio: 7800, tipo: 'elaborado', modo: 'unidades', plural: 'brownies', stock: 5 },
      ],
      recetas: [
        { id: 'r-brownie', producto: 'brownie', rinde: 12, lineas: [{ ing: 'chocolate', q: 300, u: 'g' }, { ing: 'mantequilla', q: 250, u: 'g' }, { ing: 'azucar', q: 200, u: 'g' }, { ing: 'huevos', q: 4, u: 'und' }] },
      ],
      mov: [],
    };
  }
  let S;
  try { S = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch (e) { S = seed(); }
  // Categorías ya creadas: al crear un producto se elige de la lista, no se escribe.
  const asegurarCats = () => { if (!S.categorias) S.categorias = [...new Set([...(window.DATA ? window.DATA.carta.map(([c]) => c) : []), ...S.productos.map((p) => p.cat)].filter((c) => c && c !== 'Sin categoría'))]; };
  asegurarCats();
  const COSTO_EJ = { harina: 4, azucar: 3.6, huevos: 600, mantequilla: 28, chocolate: 45, leche: 4.5 };
  // Código corto del ítem (como en el sistema de referencia): iniciales en mayúscula, o las 3 primeras letras.
  const codDe = (n) => { const w = n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9 ]/g, '').split(/\s+/).filter((x) => x && !['DE', 'DEL', 'LA', 'EL', 'Y', 'EN'].includes(x)); return (w.length >= 2 ? w.map((x) => x[0]).join('') : (w[0] || 'ING')).slice(0, 3); };
  const COD_EJ = { coca: 'COC400', pandebono: 'PDB', 'agua-gas': 'AGG', brownie: 'BRW' };
  S.productos.forEach((p) => { if (p.codigo === undefined && COD_EJ[p.id]) p.codigo = COD_EJ[p.id]; });
  S.ingredientes.forEach((i) => { if (i.costo === undefined && COSTO_EJ[i.id] !== undefined) i.costo = COSTO_EJ[i.id]; if (!i.cod) i.cod = codDe(i.nombre); });
  // Fichas técnicas: cómo se prepara cada producto (receta, tiempos, procedimiento, presentación).
  const asegurarFichas = () => { if (!S.fichas) S.fichas = [{ id: 'ft-brownie', cod: 1, tipo: 'Producto', prodId: 'brownie', raciones: '12', racion: '60 g', comentarios: 'Una bandeja de 20 × 30 cm rinde 12 brownies cuadrados.',
    ingredientes: [['Chocolate en barra', '300 g'], ['Mantequilla', '250 g'], ['Azúcar', '200 g'], ['Huevos', '4 und']], prep: '15 min', coccion: '25-30 min',
    pasos: ['Precalentar el horno a 180 °C y engrasar la bandeja.', 'Derretir el chocolate con la mantequilla a baño María.', 'Batir los huevos con el azúcar hasta que blanqueen.', 'Mezclar el chocolate con los huevos y verter en la bandeja.', 'Hornear hasta que el centro quede húmedo y la superficie agrietada.', 'Dejar enfriar 20 minutos y cortar en 12 cuadros.'],
    presentacion: 'En plato blanco, con un toque de azúcar glas por encima.', notas: 'No sobrehornear: el brownie sigue cocinándose fuera del horno.', equipo: 'Horno, bandeja de 20 × 30 cm, baño María, batidora.' }]; };
  asegurarFichas();
  const esc = (t) => window.C.esc(t);
  // Después de cada cambio, las automatizaciones revisan si algo llegó a su mínimo.
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* sin almacenamiento: queda en memoria */ } if (window.AUTO) window.AUTO.chequearStock(); };
  // Producción por porciones: la receta es de un "entero" (torta, pie) que se divide en porciones.
  const esPorc = (p) => p.modo === 'porciones';
  const pl = (w) => (/[aeiouáéíóú]$/i.test(w) ? w + 's' : w + 'es');
  const lote = (p, n) => (esPorc(p) ? `${n} ${n === 1 ? p.entero : pl(p.entero)}` : `${n} ${n === 1 ? 'tanda' : 'tandas'}`);
  const tipoTxt = (p) => (p.tipo === 'libre' ? 'Sin conteo' : p.tipo === 'directo' ? 'Listo para vender' : esPorc(p) ? 'Producción por porciones' : 'Producción por unidades');
  const ing = (id) => S.ingredientes.find((i) => i.id === id);
  const prod = (id) => S.productos.find((p) => p.id === id);
  const receta = (prodId) => S.recetas.find((r) => r.producto === prodId);
  const hora = () => new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
  const log = (tipo, texto) => { S.mov.unshift({ tipo, texto, hora: hora() }); S.mov = S.mov.slice(0, 40); };

  // ---------- Cálculos ----------
  // Tandas completas posibles = el mínimo, entre ingredientes, de existencia ÷ cantidad por tanda.
  // El limitante es el ingrediente que permite menos tandas.
  function capacidad(prodId) {
    const r = receta(prodId);
    if (!r || !r.lineas.length) return null;
    let best = null;
    for (const l of r.lineas) {
      if (l.sc) continue;
      const i = ing(l.ing), need = toBase(l.q, l.u);
      const t = Math.floor(i.stock / need + 1e-9), ratio = i.stock / need;
      if (!best || t < best.tandas || (t === best.tandas && ratio < best.ratio)) best = { tandas: t, ratio, limitante: i };
    }
    if (!best) return null;
    return { tandas: best.tandas, unidades: best.tandas * r.rinde, limitante: best.limitante, rinde: r.rinde };
  }
  function faltantes(prodId, tandas) {
    return receta(prodId).lineas.filter((l) => !l.sc).map((l) => { const i = ing(l.ing), need = toBase(l.q, l.u) * tandas; return { i, need, falta: need - i.stock }; }).filter((x) => x.falta > 1e-9);
  }
  function producir(prodId, tandas) {
    const p = prod(prodId), r = receta(prodId);
    const f = faltantes(prodId, tandas);
    if (f.length) return f;
    const cont = r.lineas.filter((l) => !l.sc);
    cont.forEach((l) => { ing(l.ing).stock -= toBase(l.q, l.u) * tandas; });
    p.stock += r.rinde * tandas;
    log('Producción', `${lote(p, tandas)} de ${p.nombre}: +${r.rinde * tandas} ${p.plural || 'und'} · se descontaron ${cont.map((l) => `${fmt(toBase(l.q, l.u) * tandas, ing(l.ing).base)} de ${ing(l.ing).nombre.toLowerCase()}`).join(', ')}`);
    save();
    return null;
  }
  function vender(p, q) {
    if (p.tipo === 'libre') { log('Venta', `${q} de ${p.nombre} vendidas en el POS · sin conteo de inventario`); save(); return null; }
    if (p.stock < q) return `Solo hay ${p.stock} ${p.tipo === 'elaborado' ? (p.plural || 'und') + ' listas' : 'und'} de ${p.nombre}`;
    p.stock -= q;
    log('Venta', `${q} ${p.tipo === 'elaborado' ? p.plural || 'und' : 'und'} de ${p.nombre} vendidas en el POS · quedan ${p.stock} ${p.tipo === 'elaborado' ? 'listas' : 'und'}`);
    save();
    return null;
  }

  // API que usan las mesas, los tickets y las automatizaciones.
  window.INV = {
    // Lo que está en su mínimo o por debajo (productos con conteo e ingredientes con mínimo).
    bajos: () => [
      ...S.productos.filter((p) => p.tipo === 'directo' && p.min > 0 && p.stock <= p.min).map((p) => ({ key: 'p:' + p.id, nombre: p.nombre, stock: p.stock, existencia: `${p.stock} und`, minimo: `${p.min} und` })),
      ...S.ingredientes.filter((i) => i.min > 0 && i.stock <= i.min).map((i) => ({ key: 'i:' + i.id, nombre: i.nombre, stock: i.stock, existencia: fmt(i.stock, i.base), minimo: fmt(i.min, i.base) })),
    ],
    precio: (n) => (S.productos.find((p) => p.nombre === n) || {}).precio || 0,
    // Para la carta del POS: categoría y existencia de lo que maneja el inventario.
    categorias: () => S.categorias.slice(),
    // Ficha del producto: inactivo = no sale en la carta; área de impresión elegida a mano.
    inactivo: (n) => S.productos.some((p) => p.nombre === n && p.activo === false),
    areaDe: (n) => { const p = S.productos.find((x) => x.nombre === n); return p && p.area ? p.area : null; },
    catalogo: () => S.productos.filter((p) => p.activo !== false).map((p) => ({ nombre: p.nombre, cat: p.cat, precio: p.precio, agotado: p.tipo !== 'libre' && p.stock <= 0 && !p.venderSinStock, etiqueta: p.tipo === 'libre' ? '' : p.stock <= 0 ? 'Agotado' : `${p.stock} ${p.tipo === 'elaborado' ? (p.modo === 'porciones' ? 'porciones' : 'listas') : 'und'}` })),
    // Tipo y tarifa del impuesto de un producto, para los tickets (INC 8% si no está en el inventario).
    tarifaDe: (n) => { const p = S.productos.find((x) => x.nombre === n); const x = impDe((p && p.impuesto) || IMP_DEFECTO); return { tipo: x.id.startsWith('iva') ? 'IVA' : x.id === 'inc8' ? 'INC' : 'Excluido', tarifa: x.tarifa }; },
    // Impuesto incluido en un precio al público: [nombre corto, valor].
    impuesto: (n, total) => { if (n === 'Bolsa plástica') return ['INC bolsas plásticas', total]; const p = S.productos.find((x) => x.nombre === n); const id = (p && p.impuesto) || IMP_DEFECTO; return [impDe(id).corto, desglose(total, id, true)?.imp || 0]; },
    paraPOS: () => S.productos.map((p) => ({ nombre: p.nombre, precio: p.precio, agotado: p.tipo !== 'libre' && p.stock <= 0, etiqueta: p.tipo === 'libre' ? 'Sin conteo' : p.stock <= 0 ? 'Agotado' : p.tipo === 'elaborado' ? `${p.stock} ${esPorc(p) ? 'porciones' : 'listas'}` : `${p.stock} und` })),
    // Ventas cobradas en las mesas: descuenta lo que maneja el inventario. No bloquea el cobro;
    // si se vendió más de lo registrado, deja la existencia en 0 y devuelve el aviso.
    descontar(lineas) {
      const avisos = [];
      lineas.forEach(([n, q]) => {
        const p = S.productos.find((x) => x.nombre === n);
        if (p && p.asociados) p.asociados.forEach((a) => { const x = prod(a.id); if (x && x.tipo !== 'libre') { x.stock = Math.max(0, x.stock - a.q * q); log('Venta', `${a.q * q} de ${x.nombre} (va con ${p.nombre}) · quedan ${x.stock}`); } });
        if (!p || p.tipo === 'libre') return;
        if (p.stock < q) avisos.push(`${p.nombre}: se vendieron ${q} y el inventario tenía ${p.stock}; revisa el conteo.`);
        const real = Math.min(p.stock, q);
        p.stock -= real;
        log('Venta', `${q} de ${p.nombre} vendidas en mesa · quedan ${p.stock} ${p.tipo === 'elaborado' ? 'listas' : 'und'}`);
      });
      save();
      return avisos;
    },
    // Solo para las pruebas numéricas del prototipo.
    _t: () => ({ S, capacidad, faltantes, producir, vender, desglose, num, toBase, fmt, precioPublico, impDe, reset: () => { S = seed(); asegurarCats(); save(); } }),
    venderCarrito(cart) {
      const lineas = cart.map(([n, q]) => [S.productos.find((p) => p.nombre === n), q]).filter(([p]) => p);
      for (const [p, q] of lineas) if (p.tipo !== 'libre' && p.stock < q) return `No se cobró: solo hay ${p.stock} de ${p.nombre}`;
      lineas.forEach(([p, q]) => vender(p, q));
      return null;
    },
  };

  // ---------- Modal propio ----------
  function modal(title, body, foot, onMount, wide) {
    const { $modal, ic } = window.C;
    $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:${wide ? 760 : 560}px" role="dialog" aria-modal="true" aria-labelledby="inv-t">
      <div class="modal-head"><h2 id="inv-t">${title}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
      <div class="inv-mbody">${body}</div>
      <div class="modal-foot"><button class="btn" data-x>Cancelar</button>${foot}</div></div></div>`;
    $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = close));
    document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') close(); };
    if (onMount) onMount($modal);
  }
  const close = () => (window.C.$modal.innerHTML = '');
  const unitSel = (base, sel, attr) => `<select class="select" ${attr}>${compat(base).map((u) => `<option ${u === sel ? 'selected' : ''}>${u}</option>`).join('')}</select>`;
  const err = (m) => `<div class="inv-alert bad">${m}</div>`;

  // ---------- Impuestos por producto ----------
  // En Colombia el precio al público debe incluir los impuestos, así que por defecto el precio que se
  // escribe ya los trae: base = precio ÷ (1 + tarifa) e impuesto = precio − base.
  // Catálogo según el Estatuto Tributario (arts. 512-1, 512-9, 512-13, 424, 468-1) a dic-2026.
  const IMPUESTOS = [
    { id: 'inc8', nombre: 'Impuesto al consumo (INC) 8%', corto: 'INC 8%', tarifa: 8, nota: 'Comidas y bebidas preparadas en restaurante, cafetería, panadería, heladería o bar: para consumir en el local, para llevar o a domicilio. Incluye las bebidas que acompañan. Es costo: no se descuenta.' },
    { id: 'iva19', nombre: 'IVA 19%', corto: 'IVA 19%', tarifa: 19, nota: 'Mercancía que se vende aparte del servicio de comida (productos empacados), y restaurantes que operan como franquicia.' },
    { id: 'iva5', nombre: 'IVA 5%', corto: 'IVA 5%', tarifa: 5, nota: 'Por ejemplo, café tostado o molido empacado que se vende como mercancía.' },
    { id: 'excluido', nombre: 'Excluido de IVA', corto: 'Excluido', tarifa: 0, nota: 'Por ejemplo, agua sin sabor ni azúcar, o pan y arepa vendidos sin transformar como mercancía. Confírmalo con tu contador.' },
    { id: 'exento', nombre: 'Exento de IVA (0%)', corto: 'Exento', tarifa: 0, nota: 'Gravado a tarifa 0%. Poco común en restaurantes.' },
    { id: 'ninguno', nombre: 'No responsable de impuesto', corto: 'Sin impuesto', tarifa: 0, nota: 'Persona natural con un solo local e ingresos del año anterior por debajo de 3.500 UVT (unos $183 millones). Las sociedades siempre cobran.' },
  ];
  const IMP_DEFECTO = 'inc8';
  const impDe = (id) => IMPUESTOS.find((x) => x.id === id) || IMPUESTOS[0];
  const desglose = (precio, impId, incluido = true) => {
    const t = impDe(impId).tarifa / 100;
    if (!(precio > 0)) return null;
    if (incluido) { const base = Math.round(precio / (1 + t)); return { base, imp: precio - base, total: precio }; }
    const imp = Math.round(precio * t); return { base: precio, imp, total: precio + imp };
  };
  const pesos = (v) => '$ ' + Math.round(v).toLocaleString('es-CO');
  // Bloque de impuesto para los formularios de producto. st = { impuesto, incluido }.
  const impBloque = (st, precio, porcion) => `<div class="inv-sec inv-tax">
      <div class="inv-sec-h"><div><b>Impuesto del producto</b><div class="muted" style="font-size:12px">${impDe(st.impuesto).nota}</div></div></div>
      <div class="inv-grid">
        <div class="field"><label for="tx-i">Impuesto</label><select class="select" id="tx-i">${IMPUESTOS.map((x) => `<option value="${x.id}" ${x.id === st.impuesto ? 'selected' : ''}>${x.nombre}</option>`).join('')}</select></div>
        <label class="inv-sc" style="align-self:end;padding-bottom:10px"><input type="checkbox" id="tx-inc" ${st.incluido ? 'checked' : ''}> El precio ${porcion ? 'por porción ' : ''}ya incluye el impuesto</label>
      </div>
      <div id="tx-d">${impDesglose(st, precio)}</div>
      <p class="muted" style="margin:0;font-size:12px">Los impuestos saludables (bebidas azucaradas y ultraprocesados) y los de licores los paga el fabricante: te llegan dentro del costo de compra y no se cobran aparte. La propina no hace parte de la base del impuesto.</p></div>`;
  const impDesglose = (st, precio) => {
    const x = impDe(st.impuesto), d = desglose(precio, st.impuesto, st.incluido);
    if (!d) return '<p class="muted" style="margin:0">Escribe el precio para ver cuánto es de impuesto y cuánto te queda.</p>';
    return `<div class="inv-taxrow">
      <div><span>${st.incluido ? 'Precio al público' : 'Precio sin impuesto'}</span><b class="num">${pesos(st.incluido ? d.total : d.base)}</b></div>
      <div><span>${x.tarifa ? x.corto : x.corto + ' · 0%'}</span><b class="num">${st.incluido ? '−' : '+'} ${pesos(d.imp)}</b></div>
      <div class="hi"><span>${st.incluido ? 'Te queda (sin impuesto)' : 'El cliente paga'}</span><b class="num">${pesos(st.incluido ? d.base : d.total)}</b></div></div>
      ${st.incluido ? '' : '<div class="inv-alert info" style="margin-top:8px">Por norma de protección al consumidor, el precio que ve el cliente debe incluir los impuestos. En la carta y el POS se mostrará ' + pesos(d.total) + '.</div>'}`;
  };
  const impBind = ($m, st, getPrecio) => {
    const upd = () => ($m.querySelector('#tx-d').innerHTML = impDesglose(st, getPrecio()));
    $m.querySelector('#tx-i').onchange = (e) => { st.impuesto = e.target.value; $m.querySelector('.inv-tax .muted').textContent = impDe(st.impuesto).nota; upd(); };
    $m.querySelector('#tx-inc').onchange = (e) => { st.incluido = e.target.checked; upd(); };
    return upd;
  };
  // Lo que se guarda en el producto: el precio al público (con impuesto) y el impuesto elegido.
  const precioPublico = (precio, st) => Math.round(desglose(precio, st.impuesto, st.incluido).total);
  const impTxt = (p) => { const d = desglose(p.precio, p.impuesto || IMP_DEFECTO, true); return `${impDe(p.impuesto || IMP_DEFECTO).corto} · te queda ${pesos(d.base)}`; };

  // ---------- Categorías ----------
  const usos = (c) => S.productos.filter((p) => p.cat === c).length + (window.DATA ? (window.DATA.carta.find(([x]) => x === c) || [, []])[1].length : 0);
  const catSelect = (id, actual) => {
    const lista = actual && !S.categorias.includes(actual) && actual !== 'Sin categoría' ? [...S.categorias, actual] : S.categorias;
    return `<select class="select" id="${id}">${lista.map((c) => `<option ${c === actual ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select><small class="muted" style="font-size:11px">Las categorías se crean en Inventario → Categorías.</small>`;
  };
  function formCategorias() {
    const D = window.DATA;
    const body = () => `<p class="muted" style="margin:0">Estas son las categorías que aparecen al crear un producto y como pestañas en la carta de la mesa.</p>
      <div class="cat-adm">${S.categorias.map((c, k) => { const n = usos(c); return `<div class="cat-row"><input class="input" value="${esc(c)}" data-ren="${k}" aria-label="Nombre de la categoría ${esc(c)}" data-perm="inv.categorias"><span class="muted">${n} ${n === 1 ? 'producto' : 'productos'}</span><button class="btn btn-sm btn-ghost inv-del" data-cdel="${k}" data-perm="inv.categorias" ${n ? `disabled title="Tiene productos: muévelos a otra categoría antes de eliminarla"` : ''}>Eliminar</button></div>`; }).join('')}</div>
      <div class="cat-new"><input class="input" id="cat-n" placeholder="Nueva categoría (ej.: Bebidas calientes)" data-perm="inv.categorias"><button class="btn btn-primary" id="cat-ok" data-perm="inv.categorias">Crear categoría</button></div><div id="cat-err"></div>`;
    modal('Categorías de productos', body(), '', ($m, close) => {
      const redraw = () => { $m.querySelector('.inv-mbody').innerHTML = body(); bind(); };
      const err = (t) => ($m.querySelector('#cat-err').innerHTML = `<div class="inv-alert bad">${t}</div>`);
      const existe = (n, salvo) => S.categorias.some((c, k) => k !== salvo && c.toLowerCase() === n.toLowerCase());
      const bind = () => {
        $m.querySelector('#cat-ok').onclick = () => {
          const n = $m.querySelector('#cat-n').value.trim().replace(/\s+/g, ' ');
          if (!n) return err('Escribe el nombre de la categoría.');
          if (existe(n)) return err(`Ya existe la categoría "${n}".`);
          S.categorias.push(n); save(); redraw(); window.C.toast(`Categoría "${n}" creada`);
        };
        $m.querySelector('#cat-n').onkeydown = (e) => { if (e.key === 'Enter') $m.querySelector('#cat-ok').click(); };
        $m.querySelectorAll('[data-ren]').forEach((inp) => (inp.onchange = () => {
          const k = +inp.dataset.ren, viejo = S.categorias[k], n = inp.value.trim().replace(/\s+/g, ' ');
          if (!n || n === viejo) return redraw();
          if (existe(n, k)) { redraw(); return err(`Ya existe la categoría "${n}".`); }
          // Renombrar mueve todos sus productos (inventario y carta) al nombre nuevo.
          S.categorias[k] = n; S.productos.forEach((p) => { if (p.cat === viejo) p.cat = n; });
          if (D) D.carta.forEach((x) => { if (x[0] === viejo) x[0] = n; });
          save(); redraw(); window.C.toast(`"${viejo}" ahora se llama "${n}"`);
        }));
        $m.querySelectorAll('[data-cdel]').forEach((b) => (b.onclick = () => {
          const k = +b.dataset.cdel, c = S.categorias[k];
          if (usos(c)) return err('Esa categoría tiene productos: muévelos a otra antes de eliminarla.');
          S.categorias.splice(k, 1); save(); redraw(); window.C.toast(`Categoría "${c}" eliminada`);
        }));
      };
      bind();
      $m.querySelector('.modal-foot [data-x]').textContent = 'Listo';
    });
  }

  // ---------- Formularios ----------
  function formProducto(prefill = {}) {
    const p = { nombre: '', cat: 'Bebidas', precio: '', tipo: 'directo', plural: 'unidades', stock: '0', min: '0', ...prefill };
    const tx = { impuesto: IMP_DEFECTO, incluido: true };
    const draw = () => modal(p.tipo === 'libre' ? 'Producto sin conteo' : p.tipo === 'directo' ? 'Producto listo para vender' : 'Nuevo producto', `
      <div class="inv-grid">
        <div class="field"><label for="np-n">Nombre</label><input class="input" id="np-n" value="${p.nombre}"></div>
        <div class="field"><label for="np-c">Categoría</label>${catSelect('np-c', p.cat)}</div>
        <div class="field"><label for="np-p">Precio de venta</label><input class="input" id="np-p" inputmode="numeric" value="${p.precio}"></div>
      </div>
      ${prefill.tipo ? '' : `<div class="field"><label>Tipo de producto</label>
        <div class="inv-choice">
          <button type="button" class="${p.tipo === 'directo' ? 'on' : ''}" data-tipo="directo"><b>Directo</b><small>Se compra y se vende igual. Lleva inventario por unidad. Ej.: botella de agua.</small></button>
          <button type="button" class="${p.tipo === 'elaborado' ? 'on' : ''}" data-tipo="elaborado"><b>Elaborado</b><small>Se prepara con una receta de Combos. En el POS se ve como un solo artículo. Ej.: galleta artesanal.</small></button>
        </div></div>`}
      ${p.tipo === 'libre' ? '<div class="inv-alert info">Este producto se vende sin llevar inventario: nunca sale agotado y vender no descuenta nada.</div>' : p.tipo === 'directo'
        ? `<div class="inv-grid"><div class="field"><label for="np-s">Existencia inicial (und)</label><input class="input" id="np-s" value="${p.stock}"></div><div class="field"><label for="np-m">Stock mínimo (und)</label><input class="input" id="np-m" value="${p.min}"></div></div>`
        : `<div class="inv-grid"><div class="field"><label for="np-pl">Cómo se cuentan (plural)</label><input class="input" id="np-pl" value="${p.plural}"></div></div><div class="inv-alert info">Después de guardarlo, crea su receta en <b>Combos</b>: ahí se dice cuántas unidades rinde una tanda y qué ingredientes lleva.</div>`}
      ${impBloque(tx, num(p.precio))}
      <div id="np-err"></div>`,
      `<button class="btn btn-primary" id="np-ok">Guardar producto</button>`, ($m) => {
        const updTx = impBind($m, tx, () => num($m.querySelector('#np-p').value));
        $m.querySelector('#np-p').oninput = updTx;
        const read = () => { p.nombre = $m.querySelector('#np-n').value.trim(); p.cat = $m.querySelector('#np-c').value.trim(); p.precio = $m.querySelector('#np-p').value; const pl = $m.querySelector('#np-pl'), st = $m.querySelector('#np-s'), mi = $m.querySelector('#np-m'); if (pl) p.plural = pl.value.trim(); if (st) p.stock = st.value; if (mi) p.min = mi.value; };
        $m.querySelectorAll('[data-tipo]').forEach((b) => (b.onclick = () => { read(); p.tipo = b.dataset.tipo; draw(); }));
        $m.querySelector('#np-ok').onclick = () => {
          read();
          const precio = num(p.precio);
          if (!p.nombre) return ($m.querySelector('#np-err').innerHTML = err('Escribe el nombre del producto.'));
          if (S.productos.some((x) => x.nombre.toLowerCase() === p.nombre.toLowerCase())) return ($m.querySelector('#np-err').innerHTML = err(`Ya existe un producto llamado "${p.nombre}".`));
          if (!(precio > 0)) return ($m.querySelector('#np-err').innerHTML = err('El precio de venta debe ser mayor que cero.'));
          const nuevo = { id: slug(p.nombre), nombre: p.nombre, cat: p.cat || 'Sin categoría', precio: precioPublico(precio, tx), impuesto: tx.impuesto, tipo: p.tipo, stock: p.tipo === 'directo' ? Math.max(0, num(p.stock) || 0) : 0 };
          if (p.tipo === 'directo') nuevo.min = Math.max(0, num(p.min) || 0); else if (p.tipo !== 'libre') nuevo.plural = p.plural || 'und';
          S.productos.push(nuevo);
          log('Producto', `Se creó ${nuevo.nombre} (${tipoTxt(nuevo).toLowerCase()})`);
          save(); close();
          window.C.toast(`${nuevo.nombre} creado`);
          render();
        };
      });
    draw();
  }

  function formMovIng(id, modo, prefill) {
    const i = ing(id);
    const st = { q: prefill ? prefill.q : '', u: prefill ? prefill.u : i.base, nota: '' };
    const quedara = () => { const q = num(st.q); if (!(q >= 0)) return ''; const v = modo === 'entrada' ? i.stock + toBase(q, st.u) : toBase(q, st.u); return `Quedará en <b>${fmt(v, i.base)}</b>${modo === 'ajuste' ? ` (${v - i.stock >= 0 ? '+' : '−'}${fmt(Math.abs(v - i.stock), i.base)})` : ''}`; };
    modal(`${modo === 'entrada' ? 'Registrar entrada' : 'Ajustar existencia'} · ${i.nombre}`, `
      <div class="inv-alert info">Existencia actual: <b>${fmt(i.stock, i.base)}</b></div>
      <div class="inv-grid"><div class="field"><label for="mi-q">${modo === 'entrada' ? 'Cantidad que entra' : 'Existencia real contada'}</label><input class="input num" id="mi-q" inputmode="decimal" value="${st.q}"></div>
      <div class="field"><label for="mi-u">Unidad</label>${unitSel(i.base, st.u, 'id="mi-u"')}</div></div>
      <div class="field"><label for="mi-n">${modo === 'entrada' ? 'Nota (proveedor, factura)' : 'Motivo del ajuste'}</label><input class="input" id="mi-n" placeholder="${modo === 'entrada' ? 'Ej.: compra en Panadería La Espiga' : 'Ej.: conteo físico, se dañó'}"></div>
      <div id="mi-prev" class="muted">${quedara()}</div><div id="mi-err"></div>`,
      `<button class="btn btn-primary" id="mi-ok">${modo === 'entrada' ? 'Registrar entrada' : 'Guardar ajuste'}</button>`, ($m) => {
        const upd = () => ($m.querySelector('#mi-prev').innerHTML = quedara());
        $m.querySelector('#mi-q').oninput = (e) => { st.q = e.target.value; upd(); };
        $m.querySelector('#mi-u').onchange = (e) => { st.u = e.target.value; upd(); };
        $m.querySelector('#mi-ok').onclick = () => {
          const q = num(st.q), nota = $m.querySelector('#mi-n').value.trim();
          if (!(q > 0) && !(modo === 'ajuste' && q === 0)) return ($m.querySelector('#mi-err').innerHTML = err('Escribe una cantidad válida.'));
          if (modo === 'ajuste' && !nota) return ($m.querySelector('#mi-err').innerHTML = err('Escribe el motivo del ajuste.'));
          const antes = i.stock, b = toBase(q, st.u);
          i.stock = modo === 'entrada' ? i.stock + b : b;
          log(modo === 'entrada' ? 'Entrada' : 'Ajuste', modo === 'entrada' ? `+${n2(q)} ${st.u} de ${i.nombre.toLowerCase()} (${fmt(b, i.base)}) · ahora ${fmt(i.stock, i.base)}${nota ? ' · ' + nota : ''}` : `${i.nombre}: de ${fmt(antes, i.base)} a ${fmt(i.stock, i.base)} · ${nota}`);
          save(); close(); render();
          window.C.toast(modo === 'entrada' ? `Entrada registrada: ${i.nombre} ${fmt(i.stock, i.base)}` : `${i.nombre} ajustado a ${fmt(i.stock, i.base)}`);
        };
      });
  }

  // Carga en un solo paso las tres entradas del ejemplo, para quien no quiera hacerlas una por una.
  function cargarEjemplo() {
    [['harina', 2, 'kg'], ['azucar', 600, 'g'], ['huevos', 4, 'und']].forEach(([id, q, u]) => { const i = ing(id); i.stock += toBase(q, u); log('Entrada', `+${n2(q)} ${u} de ${i.nombre.toLowerCase()} (${fmt(toBase(q, u), i.base)}) · ahora ${fmt(i.stock, i.base)}`); });
    save(); render(); window.C.toast('Entradas cargadas: 2 kg de harina, 600 g de azúcar y 4 huevos');
  }

  function formIngrediente() {
    modal('Nuevo ingrediente', `
      <div class="inv-grid"><div class="field"><label for="ni-n">Nombre</label><input class="input" id="ni-n" placeholder="Ej.: Canela en polvo"></div>
      <div class="field"><label for="ni-b">Unidad de medida</label><select class="select" id="ni-b"><option value="g">Peso (g / kg)</option><option value="ml">Volumen (ml / L)</option><option value="und">Unidades</option></select></div>
      <div class="field"><label for="ni-s">Existencia actual</label><input class="input num" id="ni-s" value="0"></div>
      <div class="field"><label for="ni-su">Unidad</label><select class="select" id="ni-su"><option>g</option><option>kg</option></select></div>
      <div class="field"><label for="ni-m">Stock mínimo</label><input class="input num" id="ni-m" value="0"></div></div>
      <div id="ni-err"></div>`, `<button class="btn btn-primary" id="ni-ok">Guardar ingrediente</button>`, ($m) => {
        const b = $m.querySelector('#ni-b'), su = $m.querySelector('#ni-su');
        b.onchange = () => (su.innerHTML = compat(b.value).map((u) => `<option>${u}</option>`).join(''));
        $m.querySelector('#ni-ok').onclick = () => {
          const nombre = $m.querySelector('#ni-n').value.trim(), s = num($m.querySelector('#ni-s').value), mi = num($m.querySelector('#ni-m').value);
          if (!nombre) return ($m.querySelector('#ni-err').innerHTML = err('Escribe el nombre del ingrediente.'));
          if (S.ingredientes.some((x) => x.nombre.toLowerCase() === nombre.toLowerCase())) return ($m.querySelector('#ni-err').innerHTML = err(`Ya existe "${nombre}".`));
          if (!(s >= 0) || !(mi >= 0)) return ($m.querySelector('#ni-err').innerHTML = err('La existencia y el mínimo deben ser números.'));
          const nuevo = { id: slug(nombre), nombre, base: b.value, stock: toBase(s, su.value), min: mi };
          S.ingredientes.push(nuevo); log('Ingrediente', `Se creó ${nombre} · ${fmt(nuevo.stock, nuevo.base)}`);
          save(); close(); render(); window.C.toast(`${nombre} guardado`);
        };
      });
  }

  function formProduccion(prodId) {
    const p = prod(prodId), r = receta(prodId);
    if (!r) return window.C.toast(`${p.nombre} no tiene receta. Créala en Combos.`);
    let tandas = 1;
    const body = () => {
      const f = faltantes(prodId, tandas), cap = capacidad(prodId);
      return `<div class="inv-grid"><div class="field"><label for="pr-t">${esPorc(p) ? `${pl(p.entero)[0].toUpperCase() + pl(p.entero).slice(1)} completas a preparar` : 'Tandas a preparar'}</label><input class="input num" id="pr-t" inputmode="numeric" value="${tandas}"></div>
        <div class="inv-big"><span>Salen</span><b class="num">${r.rinde * tandas} ${p.plural}</b></div></div>
        <div class="table-wrap"><table class="t"><thead><tr><th>Ingrediente</th><th class="r">Se descuenta</th><th class="r">Hay</th><th class="r">Queda</th></tr></thead><tbody>
        ${r.lineas.map((l) => { if (l.sc) return `<tr><td>${ing(l.ing).nombre}</td><td class="r muted" colspan="3">Sin cantidad · no se descuenta</td></tr>`; const i = ing(l.ing), need = toBase(l.q, l.u) * tandas, ok = i.stock + 1e-9 >= need; return `<tr><td>${i.nombre}</td><td class="r num">${fmt(need, i.base)}</td><td class="r num">${fmt(i.stock, i.base)}</td><td class="r num">${ok ? fmt(i.stock - need, i.base) : '<span class="pill p-bad">No alcanza</span>'}</td></tr>`; }).join('')}
        </tbody></table></div>
        ${f.length ? err(`<b>No se puede registrar ${lote(p, tandas)}.</b> ${f.map((x) => `Falta ${x.i.nombre.toLowerCase()}: necesitas ${fmt(x.need, x.i.base)} y hay ${fmt(x.i.stock, x.i.base)} (faltan ${fmt(x.falta, x.i.base)}).`).join(' ')}${cap.tandas > 0 ? ` Con lo que hay alcanza para ${lote(p, cap.tandas)}.` : ''}`)
          : `<div class="inv-alert ok">Al registrar se descuentan los ingredientes y se suman <b>${r.rinde * tandas} ${p.plural}</b> a "Listas para vender". Al venderlas ya no se vuelve a descontar nada.</div>`}`;
    };
    modal(`Registrar producción · ${p.nombre}`, `<div id="pr-b">${body()}</div>`, `<button class="btn btn-primary" id="pr-ok">Registrar producción</button>`, ($m) => {
      const bind = () => {
        const okBtn = $m.querySelector('#pr-ok');
        okBtn.disabled = faltantes(prodId, tandas).length > 0 || !(tandas > 0);
        okBtn.style.opacity = okBtn.disabled ? .5 : 1;
        $m.querySelector('#pr-t').oninput = (e) => { const v = Math.floor(num(e.target.value)); tandas = v > 0 ? v : 0; const pos = e.target.selectionStart; $m.querySelector('#pr-b').innerHTML = body(); const inp = $m.querySelector('#pr-t'); inp.value = e.target.value; inp.focus(); try { inp.setSelectionRange(pos, pos); } catch (x) { /* nada */ } bind(); };
      };
      bind();
      $m.querySelector('#pr-ok').onclick = () => {
        if (!(tandas > 0)) return;
        const f = producir(prodId, tandas);
        if (f) { $m.querySelector('#pr-b').innerHTML = body(); return bind(); }
        close(); render(); window.C.toast(`Producción registrada: +${r.rinde * tandas} ${p.plural} listas para vender`);
      };
    }, true);
  }

  function formVenta(prodId) {
    const p = prod(prodId);
    modal(`Simular venta · ${p.nombre}`, `
      <div class="inv-alert info">${p.tipo === 'libre' ? 'Producto sin conteo: se vende sin descontar inventario.' : p.tipo === 'elaborado' ? `Listas para vender: <b>${p.stock} ${p.plural}</b>. Vender no descuenta ingredientes: ya se descontaron al producir.` : `Existencia: <b>${p.stock} und</b>.`}</div>
      <div class="field"><label for="sv-q">Cantidad</label><input class="input num" id="sv-q" inputmode="numeric" value="${p.nombre === 'Galleta artesanal' ? 2 : 1}"></div>
      <p class="muted" style="margin:0">En el día a día se vende desde la mesa: búscalo en ADICIONAR y al cobrar se descuenta.</p><div id="sv-err"></div>`,
      `<button class="btn btn-primary" id="sv-ok">Cobrar en el POS</button>`, ($m) => {
        $m.querySelector('#sv-ok').onclick = () => {
          const q = Math.floor(num($m.querySelector('#sv-q').value));
          if (!(q > 0)) return ($m.querySelector('#sv-err').innerHTML = err('Escribe cuántas unidades se venden.'));
          const e = vender(p, q);
          if (e) return ($m.querySelector('#sv-err').innerHTML = err(e));
          close(); render(); window.C.toast(p.tipo === 'libre' ? `Vendidas ${q} de ${p.nombre} · sin conteo` : `Vendidas ${q} · quedan ${p.stock} ${p.tipo === 'elaborado' ? 'listas' : 'und'}`);
        };
      });
  }

  // ---------- Agregar inventario: aquí están todas las variables ----------
  function agregar() {
    const { ic } = window.C;
    const opciones = [
      ['entrada', 'box', 'Entrada de mercancía', 'Llegó un pedido del proveedor: suma ingredientes o productos que ya existen. Ej.: 2 kg de harina, 600 g de azúcar, 4 huevos.'],
      ['produccion', 'chef', 'Producción', 'Preparaste una tanda: descuenta los ingredientes de la receta y suma unidades listas para vender.'],
      ['directo', 'tag', 'Producto listo para vender', 'Se compra y se vende igual, por unidad. Ej.: Coca-Cola.'],
      ['unidades', 'layers', 'Producto de producción por unidades', 'Se prepara con una receta que rinde unidades individuales. Ej.: galleta artesanal, 10 por tanda.'],
      ['porciones', 'heart', 'Producto de producción por porciones', 'La receta da un entero que se divide en porciones. Ej.: Torta Matilda, 1 torta = 8 porciones.'],
      ['libre', 'star', 'Producto sin conteo', 'Se vende sin llevar inventario: nunca se agota. Ej.: tinto, agua aromática, descorche.'],
      ['ingrediente', 'plus', 'Nuevo ingrediente', 'Materia prima para tus recetas, con su unidad y stock mínimo. Ej.: harina en g o kg.'],
    ];
    modal('Agregar inventario', `<p class="muted" style="margin:0">¿Qué quieres agregar?</p><div class="inv-opts">${opciones.map(([k, i, t, d]) => `<button class="inv-opt" data-op="${k}" data-perm="${k === 'entrada' ? 'inv.entrada' : k === 'produccion' ? 'inv.produccion' : 'inv.crear'}"><span class="choice-ico" style="width:40px;height:40px;border-radius:12px;flex:none">${ic(i, 20)}</span><span><b>${t}</b><small>${d}</small></span></button>`).join('')}</div>`, '', ($m) => {
      $m.querySelectorAll('[data-op]').forEach((b) => (b.onclick = () => ({
        entrada: () => formEntrada(),
        produccion: () => { const els = S.productos.filter((p) => p.tipo === 'elaborado' && receta(p.id)); if (!els.length) return window.C.toast('Primero crea un producto elaborado con su receta'); elegirProduccion(els); },
        unidades: () => formElaborado('unidades'),
        porciones: () => formElaborado('porciones'),
        directo: () => formProducto({ tipo: 'directo', nombre: '', cat: 'Bebidas', precio: '', stock: '0', min: '0' }),
        ingrediente: () => formIngrediente(),
        libre: () => formProducto({ tipo: 'libre', nombre: '', cat: 'Bebidas', precio: '' }),
      })[b.dataset.op]()));
    }, true);
  }

  function elegirProduccion(els) {
    if (els.length === 1) return formProduccion(els[0].id);
    modal('Producción · ¿Qué preparaste?', `<div class="inv-opts">${els.map((p) => { const c = capacidad(p.id); return `<button class="inv-opt" data-pp="${p.id}"><span><b>${p.nombre}</b><small>${p.stock} listas · puedes preparar ${esPorc(p) ? `${lote(p, c.tandas)} (${c.unidades} porciones)` : `${c.unidades} ${p.plural}`} (limitante: ${c.limitante.nombre.toLowerCase()})</small></span></button>`; }).join('')}</div>`, '', ($m) => {
      $m.querySelectorAll('[data-pp]').forEach((b) => (b.onclick = () => formProduccion(b.dataset.pp)));
    });
  }

  // Entrada de mercancía con varias líneas: ingredientes (con conversión kg→g, L→ml) o productos directos (und).
  function formEntrada() {
    const items = [...S.ingredientes.map((i) => ({ k: 'i:' + i.id, nombre: i.nombre, base: i.base, grupo: 'Ingredientes' })), ...S.productos.filter((p) => p.tipo === 'directo').map((p) => ({ k: 'p:' + p.id, nombre: p.nombre, base: 'und', grupo: 'Productos directos' }))];
    const it = (k) => items.find((x) => x.k === k);
    const actual = (k) => (k.startsWith('i:') ? ing(k.slice(2)).stock : prod(k.slice(2)).stock);
    const ejemploPendiente = ['harina', 'azucar', 'huevos'].every((id) => ing(id) && !S.mov.some((m) => m.tipo === 'Entrada' && m.texto.includes(`de ${ing(id).nombre.toLowerCase()} (`)));
    const lineas = ejemploPendiente ? [{ k: 'i:harina', q: '2', u: 'kg' }, { k: 'i:azucar', q: '600', u: 'g' }, { k: 'i:huevos', q: '4', u: 'und' }] : [{ k: items[0].k, q: '', u: items[0].base }];
    let nota = '';
    const quedara = (l) => { const x = it(l.k), q = num(l.q); return q > 0 ? `${fmt(actual(l.k), x.base)} → <b>${fmt(actual(l.k) + toBase(q, l.u), x.base)}</b>` : `Hay ${fmt(actual(l.k), x.base)}`; };
    const draw = () => modal('Entrada de mercancía', `
      ${ejemploPendiente ? '<div class="inv-alert info">Ya están cargadas las cantidades del ejemplo de la galleta. Puedes cambiarlas o agregar más líneas.</div>' : ''}
      <div class="inv-lines">${lineas.map((l, k) => { const x = it(l.k); return `<div class="inv-line inv-line-e">
        <select class="select" data-ek="${k}" aria-label="Artículo">${['Ingredientes', 'Productos directos'].map((g) => `<optgroup label="${g}">${items.filter((y) => y.grupo === g).map((y) => `<option value="${y.k}" ${y.k === l.k ? 'selected' : ''}>${y.nombre}</option>`).join('')}</optgroup>`).join('')}</select>
        <input class="input num" data-eq="${k}" inputmode="decimal" value="${l.q}" placeholder="Cantidad" aria-label="Cantidad">
        ${unitSel(x.base, l.u, `data-eu="${k}" aria-label="Unidad"`)}
        <span class="muted inv-q" data-ep="${k}">${quedara(l)}</span>
        <button class="btn btn-ghost btn-sm" data-ed="${k}" aria-label="Quitar línea">${window.C.ic('x', 16)}</button></div>`; }).join('')}</div>
      <button class="btn btn-sm" id="en-add" style="align-self:flex-start">${window.C.ic('plus', 14)} Agregar otra línea</button>
      <div class="field"><label for="en-n">Proveedor o factura (opcional)</label><input class="input" id="en-n" value="${nota}" placeholder="Ej.: Panadería La Espiga · FE-118"></div>
      <div id="en-err"></div>`, '<button class="btn btn-primary" id="en-ok">Registrar entrada</button>', ($m) => {
        $m.querySelectorAll('[data-ek]').forEach((s) => (s.onchange = () => { const l = lineas[+s.dataset.ek]; l.k = s.value; l.u = it(s.value).base; nota = $m.querySelector('#en-n').value; draw(); }));
        $m.querySelectorAll('[data-eq]').forEach((s) => (s.oninput = () => { const k = +s.dataset.eq; lineas[k].q = s.value; $m.querySelector(`[data-ep="${k}"]`).innerHTML = quedara(lineas[k]); }));
        $m.querySelectorAll('[data-eu]').forEach((s) => (s.onchange = () => { const k = +s.dataset.eu; lineas[k].u = s.value; $m.querySelector(`[data-ep="${k}"]`).innerHTML = quedara(lineas[k]); }));
        $m.querySelectorAll('[data-ed]').forEach((b) => (b.onclick = () => { if (lineas.length > 1) { lineas.splice(+b.dataset.ed, 1); nota = $m.querySelector('#en-n').value; draw(); } }));
        $m.querySelector('#en-add').onclick = () => { const libre = items.find((x) => !lineas.some((l) => l.k === x.k)) || items[0]; lineas.push({ k: libre.k, q: '', u: libre.base }); nota = $m.querySelector('#en-n').value; draw(); };
        $m.querySelector('#en-ok').onclick = () => {
          const out = $m.querySelector('#en-err'); nota = $m.querySelector('#en-n').value.trim();
          if (lineas.some((l) => !(num(l.q) > 0))) return (out.innerHTML = err('Cada línea necesita una cantidad mayor que cero.'));
          if (new Set(lineas.map((l) => l.k)).size !== lineas.length) return (out.innerHTML = err('Hay un artículo repetido. Súmalo en una sola línea.'));
          lineas.forEach((l) => {
            const q = num(l.q), b = toBase(q, l.u);
            if (l.k.startsWith('i:')) { const i = ing(l.k.slice(2)); i.stock += b; log('Entrada', `+${n2(q)} ${l.u} de ${i.nombre.toLowerCase()} (${fmt(b, i.base)}) · ahora ${fmt(i.stock, i.base)}${nota ? ' · ' + nota : ''}`); }
            else { const p = prod(l.k.slice(2)); p.stock += b; log('Entrada', `+${n2(q)} und de ${p.nombre} · ahora ${p.stock} und${nota ? ' · ' + nota : ''}`); }
          });
          save(); close(); render();
          window.C.toast(`Entrada registrada: ${lineas.map((l) => `${n2(num(l.q))} ${l.u} de ${it(l.k).nombre.toLowerCase()}`).join(', ')}`);
        };
      }, true);
    draw();
  }

  // Combo = producto de producción + su receta, en un solo formulario (crear o editar).
  // El apartado "Agregar ingredientes" permite usar ingredientes que ya existen o crear nuevos ahí mismo
  // (con existencia y mínimo). Un ingrediente "sin cantidad" (sal, decoración) no se descuenta ni limita.
  function formElaborado(modo = 'unidades', editId) {
    const porc = modo === 'porciones';
    const ed = editId ? prod(editId) : null, rec = ed ? receta(editId) : null;
    const falta = (n) => !S.productos.some((p) => p.nombre === n);
    const BASE = { masa: 'g', vol: 'ml', und: 'und' };
    const d = ed
      ? { nombre: ed.nombre, cat: ed.cat, precio: String(ed.precio), plural: ed.plural || 'unidades', entero: ed.entero || '', rinde: String(rec ? rec.rinde : 1), mo: rec && rec.mo ? String(rec.mo) : '', ot: rec && rec.otros ? String(rec.otros) : '', lineas: rec ? rec.lineas.map((l) => ({ ing: l.ing, q: l.sc ? '' : String(l.q), u: l.u, sc: !!l.sc })) : [] }
      : !porc && falta('Galleta artesanal')
        ? { nombre: 'Galleta artesanal', cat: 'Panadería', precio: '5000', plural: 'galletas', entero: '', rinde: '10', lineas: [{ ing: 'harina', q: '500', u: 'g' }, { ing: 'azucar', q: '200', u: 'g' }, { ing: 'huevos', q: '2', u: 'und' }] }
        : porc && falta('Torta Matilda')
          ? { nombre: 'Torta Matilda', cat: 'Postres', precio: '9500', plural: 'porciones', entero: 'torta', rinde: '8', lineas: [{ ing: 'harina', q: '300', u: 'g' }, { ing: 'azucar', q: '250', u: 'g' }, { ing: 'huevos', q: '2', u: 'und' }, { ing: 'chocolate', q: '200', u: 'g' }, { ing: 'mantequilla', q: '150', u: 'g' }] }
          : { nombre: '', cat: porc ? 'Postres' : 'Panadería', precio: '', plural: porc ? 'porciones' : 'unidades', entero: porc ? 'torta' : '', rinde: porc ? '8' : '1', lineas: [] };
    // Datos de cada línea, sea un ingrediente existente o uno nuevo que se crea al guardar.
    const info = (l) => (l.nuevo ? { nombre: l.nn || 'Ingrediente nuevo', base: BASE[UNITS[l.u][0]], stock: num(l.ex) > 0 ? toBase(num(l.ex), l.u) : 0, nuevo: true } : ing(l.ing));
    const unidad = porc ? 'porción' : (d.plural || 'unidad').replace(/es$|s$/, '') || 'unidad';
    const tx = { impuesto: ed ? ed.impuesto || IMP_DEFECTO : IMP_DEFECTO, incluido: true };

    const consumo = () => {
      const rinde = num(d.rinde);
      if (!d.lineas.length) return '<p class="muted" style="margin:0">Agrega los ingredientes para ver cuánto gasta cada ' + unidad + '.</p>';
      return `<div class="table-wrap"><table class="t"><thead><tr><th>Ingrediente</th><th class="r">${porc ? `Por ${d.entero || 'entero'}` : 'Por tanda'}</th><th class="r">Por ${unidad}</th></tr></thead><tbody>${d.lineas.map((l) => { const i = info(l), q = num(l.q); return `<tr><td>${i.nombre}${l.nuevo ? ' <span class="pill p-info">Nuevo</span>' : ''}</td>${l.sc ? '<td class="r muted" colspan="2">Sin cantidad · no se descuenta</td>' : `<td class="r num">${q > 0 ? fmt(toBase(q, l.u), i.base) : '—'}</td><td class="r num"><b>${q > 0 && rinde > 0 ? fmt(toBase(q, l.u) / rinde, i.base) : '—'}</b></td>`}</tr>`; }).join('')}</tbody></table></div>`;
    };
    // Con lo que hay hoy: cuántos se pueden preparar o qué falta para la primera tanda.
    const hoy = () => {
      const rinde = num(d.rinde);
      const cont = d.lineas.filter((l) => !l.sc && num(l.q) > 0);
      if (!cont.length || !(rinde > 0)) return '';
      let t = Infinity, lim = null;
      const faltas = [];
      cont.forEach((l) => { const i = info(l), need = toBase(num(l.q), l.u), x = Math.floor(i.stock / need + 1e-9); if (x < t) { t = x; lim = i; } if (i.stock + 1e-9 < need) faltas.push(`${i.nombre.toLowerCase()}: necesitas ${fmt(need, i.base)} y hay ${fmt(i.stock, i.base)}`); });
      const lote1 = porc ? `una ${d.entero || 'torta'}` : 'una tanda';
      return faltas.length
        ? err(`<b>Hoy no alcanza para preparar ${lote1}.</b> Falta ${faltas.join('; ')}. Puedes guardar el combo, pero la producción queda bloqueada hasta que registres la entrada de esos ingredientes.`)
        : `<div class="inv-alert ok">Con lo que hay hoy puedes preparar <b>${porc ? `${t} ${t === 1 ? d.entero : pl(d.entero || 'torta')} (${t * rinde} porciones)` : `${t * rinde} ${d.plural}`}</b> · limitante: ${lim.nombre.toLowerCase()}.</div>`;
    };
    const keep = ($m) => { ['nombre', 'cat', 'precio', porc ? 'entero' : 'plural', 'rinde'].forEach((k) => { const e = $m.querySelector(`#ne-${k}`); if (e) d[k] = e.value; }); };
    // ---- Agregar ingredientes (como "Configurar producción"): buscador + cantidad + "+", y tabla con costos ----
    d.costos = d.costos || {};
    const add = { q: '', sel: null, qty: '', u: null, sc: false, nuevo: null };
    const costoBase = (l) => (l.nuevo ? (num(l.co) > 0 ? num(l.co) / UNITS[l.u][1] : 0) : d.costos[l.ing] ?? ing(l.ing).costo ?? 0);
    const totLinea = (l) => (l.sc || !(num(l.q) > 0) ? 0 : toBase(num(l.q), l.u) * costoBase(l));
    const totIng = () => d.lineas.reduce((a, l) => a + totLinea(l), 0);
    const codL = (l) => (l.nuevo ? codDe(l.nn || 'Nuevo') : ing(l.ing).cod || codDe(ing(l.ing).nombre));
    let editQ = null, editC = null; // fila que se está editando (cantidad o costo), como en el sistema de referencia
    const tablaIng = () => d.lineas.length ? `<table class="ingx-t"><thead><tr><th aria-label="Quitar"></th><th>Cod.</th><th>Item</th><th>Cantidad</th><th>Costo Unitario</th><th>Costo Total</th></tr></thead><tbody>
      ${d.lineas.map((l, k) => { const i = info(l), cu = costoBase(l) * UNITS[l.u][1];
        const cant = editQ === k ? `<span class="ingx-ed"><input class="ingx-in" data-lq="${k}" inputmode="decimal" value="${l.sc ? '' : l.q}" ${l.sc ? 'disabled' : ''} aria-label="Cantidad de ${i.nombre}">${unitSel(i.base, l.u, `class="ingx-in ingx-u" data-lu="${k}" aria-label="Unidad"`)}</span><label class="ingx-sc"><input type="checkbox" data-lsc="${k}" ${l.sc ? 'checked' : ''}> Sin cantidad</label>`
          : `<button class="ingx-val" data-eq="${k}" title="Clic para cambiar la cantidad">${l.sc ? 'Sin cantidad' : `${n2(num(l.q) || 0)} ${l.u}`}</button>`;
        const costo = editC === k ? `<span class="ingx-ed">$ <input class="ingx-in" data-lco="${k}" inputmode="decimal" value="${n2(cu)}" aria-label="Costo por ${l.u} de ${i.nombre}"> / ${l.u}</span>`
          : `<button class="ingx-val" data-ec="${k}" title="Clic para cambiar el costo">$ ${n2(cu)}${l.u !== 'und' ? ` <small>/ ${l.u}</small>` : ''}</button>`;
        return `<tr><td class="ingx-xc"><button class="ingx-x" data-ld="${k}" aria-label="Quitar ${i.nombre}">✕</button></td><td>${codL(l)}</td><td>${i.nombre}${l.nuevo ? ' <span class="ingx-new">Nuevo</span>' : ''}</td><td>${cant}</td><td>${costo}</td><td data-ltot="${k}">${l.sc ? '—' : pesos(totLinea(l))}</td></tr>`; }).join('')}
      <tr class="ingx-tot"><td colspan="5">Costo Total</td><td id="ing-tot">${pesos(totIng())}</td></tr></tbody></table>`
      : '<p class="ingx-empty">Aún no hay ítems. Escribe el nombre arriba, la cantidad y toca +.</p>';
    // Costo por unidad del producto y ganancia frente al precio sin impuesto.
    const costoTxt = () => {
      const rinde = num(d.rinde), mo = num(d.mo) || 0, ot = num(d.ot) || 0;
      if (!d.lineas.length || !(rinde > 0)) return '';
      const ingU = totIng() / rinde, cu = ingU + mo + ot, precio = num(d.precio);
      const base = precio > 0 ? desglose(precio, tx.impuesto, true).base : 0, gan = base - cu;
      return `<div class="ing-res"><div><small>Costo por ${unidad}</small><b class="num">${pesos(cu)}</b><span class="muted">ingredientes ${pesos(ingU)} + M.O. ${pesos(mo)} + otros ${pesos(ot)}</span></div>
        ${precio > 0 ? `<div><small>Precio sin impuesto</small><b class="num">${pesos(base)}</b><span class="muted">de ${pesos(precio)} con impuesto</span></div><div class="${gan < 0 ? 'bad' : 'ok'}"><small>Ganancia por ${unidad}</small><b class="num">${pesos(gan)}</b><span>${base > 0 ? Math.round((gan / base) * 100) : 0}% del precio sin impuesto</span></div>` : '<div><small>Precio</small><span class="muted">Escribe el precio de venta para ver la ganancia.</span></div>'}</div>`;
    };
    const sugerencias = () => {
      const t = add.q.trim().toLowerCase();
      if (!t || add.sel) return '';
      const ya = new Set(d.lineas.filter((l) => !l.nuevo).map((l) => l.ing));
      const hits = S.ingredientes.filter((i) => i.nombre.toLowerCase().includes(t)).slice(0, 8);
      const exacto = S.ingredientes.some((i) => i.nombre.toLowerCase() === t) || d.lineas.some((l) => l.nuevo && (l.nn || '').toLowerCase() === t);
      return `<div class="ing-sug" role="listbox">${hits.map((i, k) => `<button type="button" role="option" class="${k === 0 ? 'act' : ''}" data-sg="${i.id}" ${ya.has(i.id) ? 'disabled' : ''}><span>${i.nombre}</span><small>${ya.has(i.id) ? 'ya está en la tabla' : `${i.cod || codDe(i.nombre)} · hay ${fmt(i.stock, i.base)}`}</small></button>`).join('')}
        ${exacto ? '' : `<button type="button" role="option" class="ing-crear ${hits.length ? '' : 'act'}" data-sgnew="1">+ Crear "${add.q.trim()}" como ingrediente nuevo</button>`}</div>`;
    };
    const filaAdd = () => {
      const i = add.sel ? ing(add.sel) : null, base = i ? i.base : add.nuevo ? BASE[UNITS[add.nuevo.u][0]] : 'g';
      return `<div class="ingx-add">
        <label class="ingx-lbl" for="ne-iq">Nombre Item</label>
        <div class="ing-buscar"><input class="ingx-in" id="ne-iq" value="${add.q}" placeholder="" autocomplete="off" aria-label="Buscar ingrediente">${sugerencias()}</div>
        <div class="ingx-qc"><input class="ingx-in" id="ne-iqty" value="${add.sc ? '' : add.qty}" placeholder="Cantidad" inputmode="decimal" ${add.sc ? 'disabled' : ''} aria-label="Cantidad">${add.nuevo ? `<select class="ingx-in ingx-u" id="ne-iu" aria-label="Unidad">${Object.keys(UNITS).map((u) => `<option ${u === add.nuevo.u ? 'selected' : ''}>${u}</option>`).join('')}</select>` : unitSel(base, add.u || base, 'class="ingx-in ingx-u" id="ne-iu" aria-label="Unidad"')}</div>
        <button type="button" class="ingx-plus" id="ne-iadd" title="Agregar" aria-label="Agregar">+</button>
        <label class="ingx-sc ingx-sc-add"><input type="checkbox" id="ne-isc" ${add.sc ? 'checked' : ''}> Sin cantidad (no se descuenta)</label>
      </div>
      ${add.nuevo ? `<div class="ing-nuevo"><b>Ingrediente nuevo: ${add.nuevo.nn}</b><span class="muted">Se crea en el inventario al guardar el producto.</span>
        <div class="inv-grid"><div class="field"><label for="ne-nex">Existencia actual (${add.nuevo.u})</label><input class="input num" id="ne-nex" value="${add.nuevo.ex}" placeholder="0" inputmode="decimal"></div>
        <div class="field"><label for="ne-nmi">Stock mínimo (${add.nuevo.u})</label><input class="input num" id="ne-nmi" value="${add.nuevo.mi}" placeholder="0" inputmode="decimal"></div>
        <div class="field"><label for="ne-nco">Costo por ${add.nuevo.u}</label><input class="input num" id="ne-nco" value="${add.nuevo.co}" placeholder="$ 0" inputmode="decimal"></div></div>
        <button type="button" class="btn btn-sm btn-ghost" id="ne-ncancel">Cancelar ingrediente nuevo</button></div>` : ''}<div id="ne-ierr"></div>`;
    };
    const draw = () => modal(ed ? `Editar combo · ${ed.nombre}` : porc ? 'Producto de producción por porciones' : 'Producto de producción por unidades', `
      <div class="inv-sub" style="margin:0">1 · El producto que ve el cajero en el POS</div>
      <div class="inv-grid">
        <div class="field"><label for="ne-nombre">Nombre</label><input class="input" id="ne-nombre" value="${d.nombre}" placeholder="${porc ? 'Ej.: Torta Matilda' : 'Ej.: Galleta artesanal'}"></div>
        <div class="field"><label for="ne-cat">Categoría</label>${catSelect('ne-cat', d.cat)}</div>
        <div class="field"><label for="ne-precio">${porc ? 'Precio por porción' : 'Precio de venta'}</label><input class="input" id="ne-precio" inputmode="numeric" value="${d.precio}"></div>
        ${porc ? `<div class="field"><label for="ne-entero">Qué se prepara entero</label><input class="input" id="ne-entero" value="${d.entero}" placeholder="torta, pie, pizza"></div>` : `<div class="field"><label for="ne-plural">Cómo se cuentan (plural)</label><input class="input" id="ne-plural" value="${d.plural}"></div>`}
        <div class="field"><label for="ne-rinde">${porc ? `Una ${d.entero || 'torta'} se divide en (porciones)` : 'Una tanda rinde (unidades)'}</label><input class="input" id="ne-rinde" inputmode="decimal" value="${d.rinde}"></div>
      </div>
      ${impBloque(tx, num(d.precio), porc)}
      <div class="inv-sec ingx">
        <div class="ingx-h"><b>2 · Agregar ingredientes</b><p>Elige los productos y cantidades para la producción${porc ? ` de una ${d.entero || 'torta'} completa` : ' de una tanda'}.</p></div>
        <div id="ing-add-box">${filaAdd()}</div>
        <div id="ing-tabla">${tablaIng()}</div>
        <div class="ingx-extra"><label for="ne-mo">Costo M.O. Unitario</label><input class="ingx-in" id="ne-mo" value="${d.mo || '0'}" inputmode="decimal">
          <label for="ne-ot">Otros Costos Unitarios</label><input class="ingx-in" id="ne-ot" value="${d.ot || '0'}" inputmode="decimal"></div>
        <div id="ne-costo">${costoTxt()}</div>
      </div>
      <div class="inv-sub" style="margin:4px 0 0">3 · Consumo por ${unidad}</div>
      <div id="ne-prev">${consumo()}</div>
      <div id="ne-hoy">${hoy()}</div><div id="ne-err"></div>`, `<button class="btn btn-primary" id="ne-ok">${ed ? 'Guardar cambios' : 'Guardar combo'}</button>`, ($m) => {
        const upd = () => { $m.querySelector('#ne-prev').innerHTML = consumo(); $m.querySelector('#ne-hoy').innerHTML = hoy(); };
        const updTx = impBind($m, tx, () => num($m.querySelector('#ne-precio').value));
        $m.querySelector('#ne-precio').oninput = (e) => { d.precio = e.target.value; updTx(); };
        const redraw = () => { keep($m); draw(); };
        ['rinde', porc ? 'entero' : 'plural'].forEach((k) => ($m.querySelector(`#ne-${k}`).oninput = (e) => { d[k] = e.target.value; upd(); }));
        const updCostos = () => { const t = $m.querySelector('#ing-tot'); if (t) t.textContent = pesos(totIng()); d.lineas.forEach((l, k) => { const c = $m.querySelector(`[data-ltot="${k}"]`); if (c && !l.sc) c.textContent = pesos(totLinea(l)); }); $m.querySelector('#ne-costo').innerHTML = costoTxt(); };
        const pintarTabla = () => { $m.querySelector('#ing-tabla').innerHTML = tablaIng(); bindTabla(); upd(); updCostos(); };
        const bindTabla = () => {
          $m.querySelectorAll('[data-eq]').forEach((b) => (b.onclick = () => { editQ = +b.dataset.eq; editC = null; pintarTabla(); const f = $m.querySelector(`[data-lq="${editQ}"]`); if (f) { f.focus(); f.select(); } }));
          $m.querySelectorAll('[data-ec]').forEach((b) => (b.onclick = () => { editC = +b.dataset.ec; editQ = null; pintarTabla(); const f = $m.querySelector(`[data-lco="${editC}"]`); if (f) { f.focus(); f.select(); } }));
          $m.querySelectorAll('.ingx-ed .ingx-in').forEach((f) => (f.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); editQ = editC = null; pintarTabla(); } }));
          $m.querySelectorAll('[data-lq], [data-lco]').forEach((f) => f.addEventListener('blur', () => setTimeout(() => { if (!$m.querySelector('.ingx-ed') || $m.querySelector('.ingx-ed').contains(document.activeElement) || (document.activeElement && document.activeElement.matches('[data-lsc],[data-lu]'))) return; editQ = editC = null; pintarTabla(); }, 120)));
          $m.querySelectorAll('[data-lq]').forEach((s) => (s.oninput = () => { d.lineas[+s.dataset.lq].q = s.value; upd(); updCostos(); }));
          $m.querySelectorAll('[data-lu]').forEach((s) => (s.onchange = () => { d.lineas[+s.dataset.lu].u = s.value; pintarTabla(); }));
          $m.querySelectorAll('[data-lsc]').forEach((c) => (c.onchange = () => { d.lineas[+c.dataset.lsc].sc = c.checked; pintarTabla(); }));
          $m.querySelectorAll('[data-ld]').forEach((b) => (b.onclick = () => { d.lineas.splice(+b.dataset.ld, 1); pintarTabla(); pintarAdd(); }));
          $m.querySelectorAll('[data-lco]').forEach((s) => (s.oninput = () => {
            const l = d.lineas[+s.dataset.lco], v = num(s.value) || 0;
            if (l.nuevo) l.co = String(v); else d.costos[l.ing] = v / UNITS[l.u][1];
            updCostos();
          }));
        };
        const pintarAdd = (foco) => {
          $m.querySelector('#ing-add-box').innerHTML = filaAdd(); bindAdd();
          const f = foco && $m.querySelector(foco); if (f) { f.focus(); if (f.setSelectionRange && f.value) f.setSelectionRange(f.value.length, f.value.length); }
        };
        const agregarLinea = () => {
          const e = (t) => ($m.querySelector('#ne-ierr').innerHTML = err(t));
          if (add.nuevo) {
            const ex = $m.querySelector('#ne-nex'); if (ex) { add.nuevo.ex = ex.value; add.nuevo.mi = $m.querySelector('#ne-nmi').value; add.nuevo.co = $m.querySelector('#ne-nco').value; }
          }
          if (!add.sel && !add.nuevo) return e(add.q.trim() ? 'Elige el ítem en la lista que aparece al escribir, o créalo como ingrediente nuevo.' : 'Escribe el nombre del ingrediente.');
          if (!add.sc && !(num(add.qty) > 0)) return e('Escribe la cantidad, o marca "Sin cantidad".');
          if (add.nuevo) d.lineas.push({ nuevo: true, nn: add.nuevo.nn, u: add.nuevo.u, q: add.sc ? '' : add.qty, ex: add.nuevo.ex, mi: add.nuevo.mi, co: add.nuevo.co, sc: add.sc });
          else d.lineas.push({ ing: add.sel, q: add.sc ? '' : add.qty, u: add.u || ing(add.sel).base, sc: add.sc });
          Object.assign(add, { q: '', sel: null, qty: '', u: null, sc: false, nuevo: null });
          pintarTabla(); pintarAdd('#ne-iq');
        };
        const bindAdd = () => {
          const q = $m.querySelector('#ne-iq');
          const elegir = (b) => {
            if (b.dataset.sgnew) { add.nuevo = { nn: add.q.trim().replace(/^\w/, (c) => c.toUpperCase()), u: 'g', ex: '', mi: '', co: '' }; add.sel = null; add.q = add.nuevo.nn; pintarAdd('#ne-iqty'); return; }
            const i = ing(b.dataset.sg); add.sel = i.id; add.q = i.nombre; add.u = i.base; add.nuevo = null; pintarAdd('#ne-iqty');
          };
          q.oninput = () => { add.q = q.value; add.sel = null; add.nuevo = null; pintarAdd('#ne-iq'); };
          q.onkeydown = (ev) => {
            const ops = [...$m.querySelectorAll('.ing-sug button:not([disabled])')], k = ops.findIndex((b) => b.classList.contains('act'));
            if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') { ev.preventDefault(); if (!ops.length) return; ops.forEach((b) => b.classList.remove('act')); ops[(k + (ev.key === 'ArrowDown' ? 1 : -1) + ops.length) % ops.length].classList.add('act'); }
            if (ev.key === 'Enter') { ev.preventDefault(); const a = ops[k] || ops[0]; if (a) elegir(a); else if (add.sel || add.nuevo) $m.querySelector('#ne-iqty').focus(); }
            if (ev.key === 'Escape' && add.q) { ev.stopPropagation(); add.q = ''; pintarAdd('#ne-iq'); }
          };
          $m.querySelectorAll('.ing-sug button').forEach((b) => (b.onmousedown = (ev) => { ev.preventDefault(); elegir(b); }));
          const qty = $m.querySelector('#ne-iqty');
          qty.oninput = () => (add.qty = qty.value);
          qty.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); agregarLinea(); } };
          $m.querySelector('#ne-iu').onchange = (ev) => { if (add.nuevo) { add.nuevo.u = ev.target.value; pintarAdd('#ne-iqty'); } else add.u = ev.target.value; };
          $m.querySelector('#ne-isc').onchange = (ev) => { add.sc = ev.target.checked; pintarAdd(); };
          $m.querySelector('#ne-iadd').onclick = agregarLinea;
          const nc = $m.querySelector('#ne-ncancel'); if (nc) nc.onclick = () => { add.nuevo = null; add.q = ''; pintarAdd('#ne-iq'); };
          ['nex', 'nmi', 'nco'].forEach((k) => { const el = $m.querySelector('#ne-' + k); if (el) el.oninput = () => (add.nuevo[{ nex: 'ex', nmi: 'mi', nco: 'co' }[k]] = el.value); });
        };
        bindTabla(); bindAdd();
        $m.querySelector('#ne-mo').oninput = (ev) => { d.mo = ev.target.value; updCostos(); };
        $m.querySelector('#ne-ot').oninput = (ev) => { d.ot = ev.target.value; updCostos(); };
        $m.querySelector('#ne-rinde').addEventListener('input', updCostos);
        $m.querySelector('#ne-precio').addEventListener('input', updCostos);
        $m.querySelector('#ne-ok').onclick = () => {
          keep($m);
          const out = $m.querySelector('#ne-err'), precio = num(d.precio), rinde = num(d.rinde), nombre = d.nombre.trim();
          const fail = (m) => (out.innerHTML = err(m));
          if (!nombre) return fail('Escribe el nombre del producto.');
          if (S.productos.some((x) => x.nombre.toLowerCase() === nombre.toLowerCase() && x.id !== editId)) return fail(`Ya existe un producto llamado "${nombre}".`);
          if (!(precio > 0)) return fail('El precio de venta debe ser mayor que cero.');
          if (porc && !d.entero.trim()) return fail('Escribe qué se prepara entero (por ejemplo, torta).');
          if (!(rinde > 0)) return fail(porc ? 'Indica en cuántas porciones se divide.' : 'Indica cuántas unidades rinde una tanda.');
          if (!d.lineas.length) return fail('Agrega al menos un ingrediente: búscalo por nombre en "Agregar ingredientes" y toca +.');
          const sinNombre = d.lineas.find((l) => l.nuevo && !(l.nn || '').trim());
          if (sinNombre) return fail('Hay un ingrediente nuevo sin nombre. Escríbelo o quítalo.');
          const sinQ = d.lineas.find((l) => !l.sc && !(num(l.q) > 0));
          if (sinQ) return fail(`Falta la cantidad de ${info(sinQ).nombre.toLowerCase()}. Escríbela o márcalo como "Sin cantidad".`);
          if (!d.lineas.some((l) => !l.sc)) return fail('Al menos un ingrediente debe llevar cantidad, para saber cuántos se pueden preparar.');
          const nombres = d.lineas.map((l) => info(l).nombre.trim().toLowerCase());
          if (new Set(nombres).size !== nombres.length) return fail('Hay un ingrediente repetido. Déjalo en una sola línea.');
          const choque = d.lineas.find((l) => l.nuevo && S.ingredientes.some((i) => i.nombre.toLowerCase() === l.nn.trim().toLowerCase()));
          if (choque) return fail(`"${choque.nn.trim()}" ya existe como ingrediente. Elígelo en "Ingrediente que ya tengo".`);
          // Crear los ingredientes nuevos con su existencia y mínimo.
          d.lineas.filter((l) => l.nuevo).forEach((l) => {
            const base = BASE[UNITS[l.u][0]];
            const nuevo = { id: slug(l.nn), cod: codDe(l.nn), nombre: l.nn.trim(), base, stock: Math.max(0, toBase(num(l.ex) || 0, l.u)), min: Math.max(0, toBase(num(l.mi) || 0, l.u)), costo: num(l.co) > 0 ? num(l.co) / UNITS[l.u][1] : 0 };
            S.ingredientes.push(nuevo); l.ing = nuevo.id;
            log('Ingrediente', `Se creó ${nuevo.nombre} desde el combo de ${nombre} · hay ${fmt(nuevo.stock, base)}`);
          });
          const lineas = d.lineas.map((l) => (l.sc ? { ing: l.ing, q: 0, u: ing(l.ing).base, sc: true } : { ing: l.ing, q: num(l.q), u: l.u }));
          let p = ed;
          if (p) Object.assign(p, { nombre, cat: d.cat.trim() || 'Sin categoría', precio: precioPublico(precio, tx), impuesto: tx.impuesto, plural: porc ? 'porciones' : d.plural.trim() || 'unidades' });
          else { p = { id: slug(nombre), nombre, cat: d.cat.trim() || 'Sin categoría', precio: precioPublico(precio, tx), impuesto: tx.impuesto, tipo: 'elaborado', modo, plural: porc ? 'porciones' : d.plural.trim() || 'unidades', stock: 0 }; S.productos.push(p); log('Producto', `Se creó ${p.nombre} (${tipoTxt(p).toLowerCase()})`); }
          if (p.tipo !== 'elaborado') { p.tipo = 'elaborado'; p.modo = modo; }
          if (porc) p.entero = d.entero.trim().toLowerCase();
          Object.entries(d.costos).forEach(([id, c]) => { const i = ing(id); if (i) i.costo = c; });
          S.recetas = S.recetas.filter((r) => r.producto !== p.id).concat({ id: 'r-' + p.id, producto: p.id, rinde, lineas, mo: num(d.mo) || 0, otros: num(d.ot) || 0 });
          log('Receta', `${ed ? 'Se editó la receta' : 'Receta'} de ${p.nombre}: ${porc ? `1 ${p.entero} = ${n2(rinde)} porciones` : `rinde ${n2(rinde)}`} · ${lineas.map((l) => (l.sc ? `${ing(l.ing).nombre.toLowerCase()} (sin cantidad)` : `${fmt(toBase(l.q, l.u), ing(l.ing).base)} de ${ing(l.ing).nombre.toLowerCase()}`)).join(', ')}`);
          save(); close(); render(); window.C.toast(ed ? `${p.nombre}: cambios guardados` : `${p.nombre} y su receta guardados`);
        };
      }, true);
    draw();
  }

  // ---------- Pantalla: todo el inventario ----------
  let filtro = 'todo', busca = '';

  // ---------- Ficha del producto (como Fudo): detalles, receta o productos asociados, modificadores ----------
  let fichaId = null, fd = null, fdBase = '';
  const GRUPOS = [['Tipo de leche', 0, 1], ['Tamaño', 1, 1], ['Adiciones', 0, 3]];
  const PROVS = () => (window.DATA && window.DATA.tablas.proveedores ? window.DATA.tablas.proveedores.rows.map((r) => r[0]) : []);
  const codigoLibre = (cod, id) => { const c = (cod || '').trim().toUpperCase(); if (!c) return null; return S.productos.find((x) => x.id !== id && (x.codigo || '').toUpperCase() === c) || null; };
  const costoReceta = (p) => { const r = receta(p.id); if (!r || !(r.rinde > 0)) return null; const t = r.lineas.reduce((a, l) => a + (l.sc ? 0 : toBase(l.q, l.u) * (ing(l.ing).costo || 0)), 0); return t / r.rinde + (r.mo || 0) + (r.otros || 0); };
  function clonar(id) {
    const p = prod(id); let n = `${p.nombre} (copia)`, k = 2;
    while (S.productos.some((x) => x.nombre === n)) n = `${p.nombre} (copia ${k++})`;
    const c = JSON.parse(JSON.stringify(p)); Object.assign(c, { id: slug(n), nombre: n, codigo: '', stock: 0 });
    S.productos.push(c);
    const r = receta(p.id); if (r) S.recetas.push({ ...JSON.parse(JSON.stringify(r)), id: 'r-' + c.id, producto: c.id });
    log('Producto', `Se clonó ${p.nombre} como ${n}`); save();
    fichaId = c.id; fd = null; render(); window.C.toast(`${n} creado · cámbiale el nombre y el código`);
  }
  function renderFicha() {
    asegurarFichas();
    const { shell, ic, $app, toast, esc } = window.C;
    const p = prod(fichaId);
    if (!fd) { fd = { nombre: p.nombre, cat: p.cat, precio: String(p.precio), costo: p.costo ? String(p.costo) : '', area: p.area || '', codigo: p.codigo || '', activo: p.activo !== false, foto: p.foto || '', proveedor: p.proveedor || '', control: p.tipo !== 'libre', sinStock: !!p.venderSinStock, asociados: JSON.parse(JSON.stringify(p.asociados || [])), mods: JSON.parse(JSON.stringify(p.mods || [])) }; fdBase = JSON.stringify(fd); }
    const sucio = JSON.stringify(fd) !== fdBase, r = receta(p.id), cr = costoReceta(p), elab = p.tipo === 'elaborado';
    const choque = codigoLibre(fd.codigo, p.id);
    const otros = S.productos.filter((x) => x.id !== p.id && !fd.asociados.some((a) => a.id === x.id));
    shell('inventario', `<div class="pf">
      <div class="pf-top"><button class="pf-back" id="pf-back" aria-label="Volver al inventario">${ic('arrow', 22)}</button><h2>Producto: <b>${esc(p.nombre)}</b></h2><span class="sp"></span><button class="pf-del" id="pf-del" data-perm="inv.eliminar" title="Eliminar producto" aria-label="Eliminar producto">${ic('trash', 18)}</button></div>
      <div class="pf-body">
        <section class="pf-izq">
          <h3>Detalles</h3>
          <div class="pf-f"><label for="pf-nombre">Nombre <i>*</i></label><input class="pf-in" id="pf-nombre" value="${esc(fd.nombre)}"></div>
          <div class="pf-f"><label for="pf-cat">Categoría <i>*</i></label><select class="pf-in" id="pf-cat">${(S.categorias.includes(fd.cat) ? S.categorias : [...S.categorias, fd.cat]).map((c) => `<option ${c === fd.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
          <div class="pf-f pf-col"><label for="pf-precio">Precio <i>*</i></label><input class="pf-in pf-corto" id="pf-precio" inputmode="numeric" value="${fd.precio}"></div>
          <div class="pf-f"><label for="pf-costo">Costo <span class="pf-info" title="Lo que te cuesta hacer o comprar una unidad. Si el producto tiene receta, sale de la receta.">i</span></label>${cr !== null ? `<div class="pf-ro">${pesos(cr)} <small>sale de la receta</small></div>` : `<input class="pf-in" id="pf-costo" inputmode="numeric" value="${fd.costo}" placeholder="$ 0">`}</div>
          <div class="pf-f"><label for="pf-area">Área de impresión</label><select class="pf-in" id="pf-area"><option value="">Automática</option>${['Barra', 'Cocina'].map((a) => `<option ${a === fd.area ? 'selected' : ''}>${a}</option>`).join('')}</select></div>
          <div class="pf-f"><label for="pf-cod">Código</label><div><input class="pf-in ${choque ? 'pf-bad' : ''}" id="pf-cod" value="${esc(fd.codigo)}" placeholder="Ej.: MAT-01" autocomplete="off">${choque ? `<small class="pf-err">El código "${esc(fd.codigo.trim().toUpperCase())}" ya existe: es de ${esc(choque.nombre)}.</small>` : ''}</div></div>
          <div class="pf-f"><label for="pf-activo">Activo</label><label class="pf-chk"><input type="checkbox" id="pf-activo" ${fd.activo ? 'checked' : ''}><span>${fd.activo ? 'Se vende en las mesas' : 'No aparece en la carta'}</span></label></div>
          <div class="pf-f"><label>Foto</label><div class="pf-foto"><span class="pf-img">${fd.foto ? `<img src="${fd.foto}" alt="Foto de ${esc(fd.nombre)}">` : ic('box', 30)}</span><label class="pf-link"><input type="file" id="pf-file" accept="image/*" hidden>${fd.foto ? 'Cambiar imagen' : 'Establecer imagen'}</label>${fd.foto ? '<button class="pf-link" id="pf-sinfoto">Quitar</button>' : ''}</div></div>
          <h3 class="pf-sep">Control de stock</h3>
          <div class="pf-f"><label for="pf-prov">Proveedor</label><select class="pf-in" id="pf-prov"><option value=""></option>${PROVS().map((x) => `<option ${x === fd.proveedor ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></div>
          <div class="pf-f"><label for="pf-ctrl">Controlar stock</label><label class="pf-chk"><input type="checkbox" id="pf-ctrl" ${fd.control ? 'checked' : ''} ${elab ? 'disabled' : ''}><span>${elab ? 'Se controla con la receta' : fd.control ? `Hay ${p.stock} und` : 'Sin conteo'}</span></label></div>
          <div class="pf-f"><label for="pf-sin">Vender sin stock</label><label class="pf-chk"><input type="checkbox" id="pf-sin" ${fd.sinStock ? 'checked' : ''}><span>${fd.sinStock ? 'Se puede vender aunque esté en cero' : 'Se bloquea al agotarse'}</span></label></div>
        </section>
        <section class="pf-der">
          <h3>Elige cómo personalizar tu producto</h3>
          <div class="pf-cards">
            <div class="pf-card"><b>Receta</b>${r ? `<p>${r.lineas.length} ${r.lineas.length === 1 ? 'ingrediente' : 'ingredientes'} · rinde ${n2(r.rinde)} ${p.plural || 'und'}${cr !== null ? ` · cuesta ${pesos(cr)} cada ${esPorc(p) ? 'porción' : 'unidad'}` : ''}.</p><div class="pf-chips">${r.lineas.slice(0, 5).map((l) => `<span>${esc(ing(l.ing).nombre)}</span>`).join('')}</div><div class="ft-row"><button class="pf-btn" id="pf-rec" data-perm="inv.editar">Editar receta</button><button class="pf-btn" id="pf-ft">${S.fichas.some((x) => x.prodId === p.id) ? 'Ver ficha técnica' : '+ Ficha técnica'}</button></div>`
              : `<p>Añade los ingredientes que componen este producto. Al vender se descuentan solos del inventario.</p><button class="pf-btn" id="pf-rec" data-perm="inv.crear">+ Crear receta</button>`}</div>
            <span class="pf-o">o</span>
            <div class="pf-card"><b>Productos</b><p>Asocia otros productos terminados que componen o acompañan a este producto.</p>
              ${fd.asociados.length ? `<div class="pf-asoc">${fd.asociados.map((a, k) => `<div><span>${a.q} ×</span><b>${esc((prod(a.id) || {}).nombre || 'Producto eliminado')}</b><button data-aq="${k}" aria-label="Quitar">✕</button></div>`).join('')}</div>` : ''}
              ${otros.length ? `<div class="pf-asoc-add"><select class="pf-in" id="pf-asel"><option value="">+ Asociar producto</option>${otros.map((x) => `<option value="${x.id}">${esc(x.nombre)}</option>`).join('')}</select></div>` : ''}</div>
          </div>
          <h3>Grupos modificadores</h3>
          <table class="pf-t"><thead><tr><th>Nombre</th><th>Cantidad mín.</th><th>Cantidad máx.</th><th aria-label="Quitar"></th></tr></thead><tbody>
            ${fd.mods.length ? fd.mods.map((m, k) => `<tr><td><b>${esc(m.g)}</b></td><td><input class="pf-in pf-n" data-mmin="${k}" inputmode="numeric" value="${m.min}" aria-label="Mínimo de ${esc(m.g)}"></td><td><input class="pf-in pf-n" data-mmax="${k}" inputmode="numeric" value="${m.max}" aria-label="Máximo de ${esc(m.g)}"></td><td><button class="pf-x" data-mx="${k}" aria-label="Quitar ${esc(m.g)}">✕</button></td></tr>`).join('') : '<tr><td colspan="4" class="muted">Sin grupos. Ej.: tipo de leche para un latte.</td></tr>'}
          </tbody></table>
          ${GRUPOS.some(([g]) => !fd.mods.some((m) => m.g === g)) ? `<select class="pf-link pf-addmod" id="pf-msel" aria-label="Agregar grupo modificador"><option value="">+ Grupos modificadores</option>${GRUPOS.filter(([g]) => !fd.mods.some((m) => m.g === g)).map(([g]) => `<option>${g}</option>`).join('')}</select>` : ''}
        </section>
      </div>
      <div class="pf-foot"><button class="btn pf-save" id="pf-save" data-perm="inv.editar" ${sucio && !choque ? '' : 'disabled'}>Guardar</button><button class="btn" id="pf-cancel">Cancelar</button><span id="pf-msg" class="pf-msg">${sucio ? 'Tienes cambios sin guardar' : ''}</span></div>
    </div>`);
    const re = (sel) => { const el = sel && $app.querySelector(sel), pos = el && el.selectionStart; renderFicha(); const n = sel && $app.querySelector(sel); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) { /* select */ } } };
    const salir = () => { fichaId = null; fd = null; render(); };
    $app.querySelector('#pf-back').onclick = salir; $app.querySelector('#pf-cancel').onclick = salir;
    [['pf-nombre', 'nombre'], ['pf-precio', 'precio'], ['pf-costo', 'costo'], ['pf-cod', 'codigo']].forEach(([id, k]) => { const e = $app.querySelector('#' + id); if (e) e.oninput = () => { fd[k] = e.value; re('#' + id); }; });
    [['pf-cat', 'cat'], ['pf-area', 'area'], ['pf-prov', 'proveedor']].forEach(([id, k]) => ($app.querySelector('#' + id).onchange = (e) => { fd[k] = e.target.value; re(); }));
    [['pf-activo', 'activo'], ['pf-ctrl', 'control'], ['pf-sin', 'sinStock']].forEach(([id, k]) => ($app.querySelector('#' + id).onchange = (e) => { fd[k] = e.target.checked; re(); }));
    $app.querySelector('#pf-file').onchange = (e) => { const f = e.target.files[0]; if (!f) return; if (f.size > 2e6) return toast('La imagen pesa más de 2 MB: usa una más liviana'); const rd = new FileReader(); rd.onload = () => { fd.foto = rd.result; re(); }; rd.readAsDataURL(f); };
    const sf = $app.querySelector('#pf-sinfoto'); if (sf) sf.onclick = () => { fd.foto = ''; re(); };
    const as = $app.querySelector('#pf-asel'); if (as) as.onchange = () => { if (as.value) { fd.asociados.push({ id: as.value, q: 1 }); re(); } };
    $app.querySelectorAll('[data-aq]').forEach((b) => (b.onclick = () => { fd.asociados.splice(+b.dataset.aq, 1); re(); }));
    const ms = $app.querySelector('#pf-msel'); if (ms) ms.onchange = () => { const g = GRUPOS.find(([x]) => x === ms.value); if (g) { fd.mods.push({ g: g[0], min: g[1], max: g[2] }); re(); } };
    $app.querySelectorAll('[data-mmin]').forEach((e) => (e.oninput = () => { fd.mods[+e.dataset.mmin].min = parseInt(e.value, 10) || 0; re(`[data-mmin="${e.dataset.mmin}"]`); }));
    $app.querySelectorAll('[data-mmax]').forEach((e) => (e.oninput = () => { fd.mods[+e.dataset.mmax].max = parseInt(e.value, 10) || 0; re(`[data-mmax="${e.dataset.mmax}"]`); }));
    $app.querySelectorAll('[data-mx]').forEach((b) => (b.onclick = () => { fd.mods.splice(+b.dataset.mx, 1); re(); }));
    $app.querySelector('#pf-rec').onclick = () => { if (JSON.stringify(fd) !== fdBase) return toast('Guarda primero los cambios del producto y luego edita la receta'); fd = null; formElaborado(p.modo || 'unidades', p.id); };
    const pft = $app.querySelector('#pf-ft'); if (pft) pft.onclick = () => { fd = null; fichaId = null; window.INV.fichaDe(p.id); };
    $app.querySelector('#pf-del').onclick = () => {
      if (!window.ROL.can('inv.eliminar')) return;
      window.ROL.autorizar({ titulo: `¿Eliminar ${p.nombre}?`, perm: 'inv.eliminar', boton: 'Sí, eliminar', peligro: true, detalle: `Se quita del inventario y de la carta${r ? ', junto con su receta' : ''}.` }, (quien) => {
        S.productos = S.productos.filter((x) => x.id !== p.id); S.recetas = S.recetas.filter((x) => x.producto !== p.id);
        log('Eliminado', `${p.nombre} eliminado del inventario · autorizó ${quien.nombre}`); save(); fichaId = null; fd = null; render(); toast(`${p.nombre} eliminado`);
      });
    };
    $app.querySelector('#pf-save').onclick = () => {
      const msg = (t) => { $app.querySelector('#pf-msg').innerHTML = `<span class="pf-err">${t}</span>`; };
      const nombre = fd.nombre.trim().replace(/\s+/g, ' '), precio = num(fd.precio);
      if (!nombre) return msg('Escribe el nombre del producto.');
      if (S.productos.some((x) => x.id !== p.id && x.nombre.toLowerCase() === nombre.toLowerCase())) return msg(`Ya existe un producto llamado "${nombre}".`);
      if (!(precio > 0)) return msg('El precio debe ser mayor que cero.');
      const ch = codigoLibre(fd.codigo, p.id); if (ch) return msg(`El código "${fd.codigo.trim().toUpperCase()}" ya existe: es de ${ch.nombre}.`);
      const antes = p.nombre;
      Object.assign(p, { nombre, cat: fd.cat, precio: Math.round(precio), costo: num(fd.costo) || 0, area: fd.area, codigo: fd.codigo.trim().toUpperCase(), activo: fd.activo, foto: fd.foto, proveedor: fd.proveedor, venderSinStock: fd.sinStock, asociados: fd.asociados, mods: fd.mods });
      if (!elab) p.tipo = fd.control ? 'directo' : 'libre';
      if (p.tipo === 'directo' && p.min === undefined) p.min = 0;
      log('Producto', `Se editó ${antes}${antes !== nombre ? ` (ahora ${nombre})` : ''}`); save();
      fd = null; renderFicha(); toast(`${nombre}: cambios guardados`);
    };
  }

  function guia() {
    const g = S.productos.find((p) => p.nombre === 'Galleta artesanal'), t = S.productos.find((p) => p.nombre === 'Torta Matilda');
    const entro = (n) => S.mov.some((m) => m.tipo === 'Entrada' && m.texto.includes(`de ${n} (`));
    const pasos = [
      ['Agregar inventario → Producción por unidades: "Galleta artesanal", rinde 10, con 500 g de harina, 200 g de azúcar y 2 huevos', !!(g && receta(g.id)), 'p1', 'Crear la galleta'],
      ['Agregar inventario → Entrada de mercancía: 2 kg de harina, 600 g de azúcar y 4 huevos', entro('harina de trigo') && entro('azúcar') && entro('huevos'), 'p2', 'Registrar la entrada'],
      ['Agregar inventario → Producción: 1 tanda de galletas', !!g && S.mov.some((m) => m.tipo === 'Producción' && m.texto.includes('Galleta artesanal')), 'p3', 'Registrar producción'],
      ['Agregar inventario → Producción por porciones: "Torta Matilda", 1 torta = 8 porciones', !!(t && receta(t.id)), 'p5', 'Crear la torta'],
      ['Producción: 1 torta de Torta Matilda (descuenta la receta completa y suma 8 porciones)', !!t && S.mov.some((m) => m.tipo === 'Producción' && m.texto.includes('Torta Matilda')), 'p6', 'Registrar 1 torta'],
    ];
    const next = pasos.findIndex((p) => !p[1]);
    // Minimizada por defecto; se recuerda si la persona la abrió.
    let abierta = false; try { abierta = localStorage.getItem('clubify2-guia-abierta') === '1'; } catch (e) { /* sin almacenamiento */ }
    return `<details class="card inv-guide" id="inv-guia" ${abierta ? 'open' : ''}><summary><b>Prueba los flujos: galleta por unidades y torta por porciones</b><span class="inv-guide-r"><span class="pill ${next === -1 ? 'p-ok' : 'p-info'}">${next === -1 ? 'Completo' : `Paso ${next + 1} de ${pasos.length}`}</span><span class="inv-guide-t"><span class="ver">Ver pasos</span><span class="ocultar">Ocultar</span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></span></span></summary>
      <ol>${pasos.map(([t, ok, id, cta], k) => `<li class="${ok ? 'done' : k === next ? 'now' : ''}"><span class="inv-step">${ok ? '✓' : k + 1}</span><span>${t}</span>${k === next ? `<button class="btn btn-sm btn-primary" data-g="${id}">${cta}</button>` : ''}</li>`).join('')}</ol></details>`;
  }

  // Acciones de cada fila como íconos (opción 2, estilo Fudo): agregar, editar, clonar, eliminar.
  const ICO = { plus: 'M12 5v14M5 12h14', edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', ajuste: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M14 4v4M8 10v4M16 16v4' };
  const ib = (attr, ico, t, cls = '') => `<button class="ig ${cls}" ${attr} title="${t}" aria-label="${t}"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICO[ico]}"/></svg></button>`;
  const accProd = (p) => (p.tipo === 'directo' ? ib(`data-ep="${p.id}" data-perm="inv.entrada"`, 'plus', 'Agregar existencias', 'add') : p.tipo === 'elaborado' ? ib(`data-pr="${p.id}" data-perm="inv.produccion"`, 'plus', 'Registrar producción', 'add') : '')
    + ib(`data-ficha="${p.id}" data-perm="inv.editar"`, 'edit', 'Editar') + ib(`data-clonar="${p.id}" data-perm="inv.crear"`, 'copy', 'Clonar') + ib(`data-pdel="${p.id}" data-perm="inv.eliminar"`, 'trash', 'Eliminar', 'del');
  function filas() {
    const out = [];
    S.productos.forEach((p) => {
      if (p.tipo === 'libre') {
        out.push({ pid: p.id, grupo: 'productos', nombre: p.nombre, sub: `${p.codigo ? `Cód. ${p.codigo}` : ''}${p.activo === false ? `${p.codigo ? ' · ' : ''}Inactivo` : ''}`, bajo: false, tipo: '<span class="pill p-mute">Sin conteo</span>', hay: '<span class="muted">No lleva conteo</span>', prep: '<span class="muted">No aplica</span>', estado: '<span class="pill p-ok"><span class="dot"></span>Siempre disponible</span>', acc: accProd(p) });
        return;
      }
      const cap = p.tipo === 'elaborado' ? capacidad(p.id) : null;
      const bajo = p.tipo === 'directo' ? p.stock < p.min : p.stock === 0;
      out.push({
        pid: p.id, grupo: 'productos', nombre: p.nombre, sub: `${p.codigo ? `Cód. ${p.codigo}` : ''}${p.activo === false ? `${p.codigo ? ' · ' : ''}Inactivo` : ''}`, bajo,
        tipo: `<span class="pill ${p.tipo === 'directo' ? 'p-mute' : esPorc(p) ? 'p-warn' : 'p-violet'}">${tipoTxt(p)}</span>`,
        hay: p.tipo === 'directo' ? `<b class="num inv-n">${p.stock}</b> und<div class="muted inv-lim">listas para vender</div>` : `<b class="num inv-n">${p.stock}</b> ${p.plural}<div class="muted inv-lim">${esPorc(p) && p.stock ? `listas para vender · ${Math.floor(p.stock / receta(p.id).rinde) ? `${lote(p, Math.floor(p.stock / receta(p.id).rinde))}${p.stock % receta(p.id).rinde ? ` y ${p.stock % receta(p.id).rinde} porc.` : ''}` : 'menos de 1 ' + p.entero}` : 'listas para vender'}</div>`,
        prep: p.tipo === 'directo' ? '<span class="muted">No aplica</span>' : !cap ? '<span class="muted">Sin receta</span>' : `<b class="inv-prep ${cap.unidades ? '' : 'zero'}">Puedes preparar ${esPorc(p) ? `${lote(p, cap.tandas)} (${cap.unidades} porciones)` : `${cap.unidades} ${p.plural}`}</b><div class="muted inv-lim">Ingrediente limitante: ${cap.limitante.nombre.toLowerCase()}</div>`,
        estado: p.tipo === 'directo' ? (bajo ? `<span class="pill p-bad"><span class="dot"></span>Bajo · mín. ${p.min}</span>` : '<span class="pill p-ok"><span class="dot"></span>OK</span>') : (p.stock === 0 ? `<span class="pill p-warn"><span class="dot"></span>Sin ${p.plural} listas</span>` : '<span class="pill p-ok"><span class="dot"></span>OK</span>'),
        acc: accProd(p),
      });
    });
    S.ingredientes.forEach((i) => {
      const bajo = i.stock < i.min, usa = S.recetas.filter((r) => r.lineas.some((l) => l.ing === i.id)).map((r) => prod(r.producto).nombre);
      out.push({
        grupo: 'ingredientes', nombre: i.nombre, sub: usa.length ? `Se usa en: ${usa.join(', ')}` : 'Sin recetas', bajo,
        tipo: '<span class="pill p-info">Ingrediente</span>',
        hay: `<b class="num inv-n">${fmt(i.stock, i.base)}</b>`, prep: '<span class="muted">—</span>',
        estado: bajo ? `<span class="pill p-bad"><span class="dot"></span>Bajo · mín. ${fmt(i.min, i.base)}</span>` : '<span class="pill p-ok"><span class="dot"></span>OK</span>',
        acc: ib(`data-en="${i.id}" data-perm="inv.entrada"`, 'plus', 'Agregar existencias', 'add') + ib(`data-aj="${i.id}" data-perm="inv.ajustar"`, 'ajuste', 'Ajustar conteo'),
      });
    });
    return out;
  }

  function render() {
    if (fichaId && prod(fichaId)) return renderFicha();
    fichaId = null; fd = null;
    const { shell, ic, $app } = window.C;
    const all = filas();
    const listas = S.productos.reduce((a, p) => a + p.stock, 0);
    const preparables = S.productos.filter((p) => p.tipo === 'elaborado').reduce((a, p) => a + (capacidad(p.id)?.unidades || 0), 0);
    const bajos = all.filter((f) => f.bajo).length;
    const chips = [['todo', 'Todo', all.length], ['productos', 'Productos', S.productos.length], ['ingredientes', 'Ingredientes', S.ingredientes.length], ['combos', 'Recetas (combos)', S.recetas.length], ['bajo', 'Stock bajo', bajos]];
    const q = busca.trim().toLowerCase();
    const vis = all.filter((f) => (filtro === 'todo' || f.grupo === filtro || (filtro === 'bajo' && f.bajo)) && (!q || f.nombre.toLowerCase().includes(q)));
    const tabla = vis.length ? `<div class="card"><div class="table-wrap"><table class="t inv-t"><thead><tr><th>Artículo</th><th>Tipo</th><th>En inventario</th><th>Puedes preparar</th><th>Estado</th><th></th></tr></thead><tbody>
      ${vis.map((f) => `<tr class="${f.bajo ? 'inv-low' : ''}"><td>${f.pid ? `<button class="inv-nm" data-ficha="${f.pid}" title="Ver el producto"><b>${f.nombre}</b><span class="muted">${f.sub}</span></button>` : `<b>${f.nombre}</b><div class="muted" style="font-size:12px">${f.sub}</div>`}</td><td>${f.tipo}</td><td>${f.hay}</td><td>${f.prep}</td><td>${f.estado}</td><td class="r"><div class="inv-acts">${f.acc}</div></td></tr>`).join('')}
      </tbody></table></div></div>` : `<div class="card placeholder"><b>No hay nada con ese filtro</b><p>Cambia el filtro o usa "Agregar inventario".</p></div>`;
    shell('inventario', `${guia()}
      <div class="stats">
        <button class="stat inv-stat" data-f="productos"><div class="lbl">Listas para vender</div><div class="val num">${listas}</div><div class="delta muted">unidades en ${S.productos.length} productos</div></button>
        <button class="stat inv-stat" data-f="combos"><div class="lbl">Puedes preparar</div><div class="val num">${preparables}</div><div class="delta muted">con los ingredientes que hay</div></button>
        <button class="stat inv-stat" data-f="ingredientes"><div class="lbl">Ingredientes</div><div class="val num">${S.ingredientes.length}</div><div class="delta muted">materia prima registrada</div></button>
        <button class="stat inv-stat" data-f="bajo"><div class="lbl">Stock bajo</div><div class="val num" style="color:${bajos ? 'var(--bad)' : 'var(--ok)'}">${bajos}</div><div class="delta ${bajos ? 'down' : 'up'}">${bajos ? 'por debajo del mínimo' : 'todo en orden'}</div></button>
      </div>
      <div class="toolbar"><label class="inv-filtro ${filtro !== 'todo' ? 'on' : ''}" title="Filtrar el inventario"><select id="inv-filtro" aria-label="Qué ver en el inventario">${chips.map(([k, t, n]) => `<option value="${k}" ${k === filtro ? 'selected' : ''}>${t}</option>`).join('')}</select></label><div class="spacer"></div>
        <label class="search" style="display:flex;background:var(--surface)">${ic('search', 16)}<input id="inv-q" value="${busca}" placeholder="Buscar en el inventario" aria-label="Buscar en el inventario"></label></div>
      ${filtro === 'combos' ? tabCombos() : tabla}
      ${historial()}`, `<button class="btn" id="inv-reset">Reiniciar ejemplo</button><button class="btn" id="inv-cats" data-perm="inv.categorias">Categorías</button><button class="btn btn-primary" id="inv-add" data-perm="inv.crear">${ic('plus', 16)} Agregar inventario</button>`);
    $app.querySelectorAll('[data-f]').forEach((b) => (b.onclick = () => { filtro = b.dataset.f; render(); }));
    document.getElementById('inv-filtro').onchange = (e) => { filtro = e.target.value; render(); };
    const qi = document.getElementById('inv-q');
    qi.oninput = () => { busca = qi.value; const pos = qi.selectionStart; render(); const n = document.getElementById('inv-q'); n.focus(); n.setSelectionRange(pos, pos); };
    document.getElementById('inv-add').onclick = agregar;
    const gd = document.getElementById('inv-guia'); if (gd) gd.addEventListener('toggle', () => { try { localStorage.setItem('clubify2-guia-abierta', gd.open ? '1' : '0'); } catch (e) { /* sin almacenamiento */ } });
    document.getElementById('inv-cats').onclick = formCategorias;
    $app.querySelectorAll('[data-pr]').forEach((b) => (b.onclick = () => formProduccion(b.dataset.pr)));
    $app.querySelectorAll('[data-sv]').forEach((b) => (b.onclick = () => formVenta(b.dataset.sv)));
    $app.querySelectorAll('[data-ep]').forEach((b) => (b.onclick = () => formEntradaProducto(b.dataset.ep)));
    $app.querySelectorAll('[data-en]').forEach((b) => (b.onclick = () => formMovIng(b.dataset.en, 'entrada')));
    $app.querySelectorAll('[data-aj]').forEach((b) => (b.onclick = () => formMovIng(b.dataset.aj, 'ajuste')));
    $app.querySelectorAll('[data-ficha]').forEach((b) => (b.onclick = () => { fichaId = b.dataset.ficha; fd = null; render(); window.C.$app.querySelector('.content').scrollTop = 0; }));
    $app.querySelectorAll('[data-clonar]').forEach((b) => (b.onclick = () => clonar(b.dataset.clonar)));
    $app.querySelectorAll('[data-pdel]').forEach((b) => (b.onclick = () => {
      const p = prod(b.dataset.pdel);
      if (!window.ROL.can('inv.eliminar')) return;
      window.ROL.autorizar({ titulo: `¿Eliminar ${p.nombre}?`, perm: 'inv.eliminar', boton: 'Sí, eliminar', peligro: true,
        detalle: `Se quita del inventario y del POS${receta(p.id) ? ', junto con su receta' : ''}. ${p.stock > 0 && p.tipo !== 'libre' ? `Tiene <b>${p.stock}</b> ${p.tipo === 'elaborado' ? p.plural : 'und'} en existencia que se pierden del conteo.` : ''} Los ingredientes no se tocan.` },
        (quien) => {
          S.productos = S.productos.filter((x) => x.id !== p.id); S.recetas = S.recetas.filter((r) => r.producto !== p.id);
          log('Eliminado', `${p.nombre} eliminado del inventario · autorizó ${quien.nombre}`);
          save(); render(); window.C.toast(`${p.nombre} eliminado · autorizó ${quien.nombre}`);
        });
    }));
    $app.querySelectorAll('[data-vr]').forEach((b) => (b.onclick = () => { filtro = 'combos'; render(); }));
    $app.querySelectorAll('[data-er]').forEach((b) => (b.onclick = () => { const p = prod(S.recetas.find((r) => r.id === b.dataset.er).producto); formElaborado(p.modo || 'unidades', p.id); }));
    $app.querySelectorAll('[data-g]').forEach((b) => (b.onclick = () => {
      const g = S.productos.find((p) => p.nombre === 'Galleta artesanal');
      const t = S.productos.find((p) => p.nombre === 'Torta Matilda');
      ({ p1: () => formElaborado('unidades'), p2: () => formEntrada(), p3: () => formProduccion(g.id), p4: () => formVenta(g.id), p5: () => formElaborado('porciones'), p6: () => formProduccion(t.id) })[b.dataset.g]();
    }));
    document.getElementById('inv-reset').onclick = () => {
      modal('Reiniciar el ejemplo', '<p style="margin:0">Se borran los productos, recetas, existencias y movimientos que hayas hecho y vuelve al inicio del ejemplo.</p>', '<button class="btn btn-primary" id="rs-ok">Reiniciar</button>', ($m) => {
        $m.querySelector('#rs-ok').onclick = () => { S = seed(); asegurarCats(); save(); filtro = 'todo'; busca = ''; close(); render(); window.C.toast('Ejemplo reiniciado'); };
      });
    };
  }

  function historial() {
    const cls = { Eliminado: 'p-bad', Entrada: 'p-ok', Producción: 'p-violet', Venta: 'p-info', Ajuste: 'p-warn', Receta: 'p-mute', Producto: 'p-mute', Ingrediente: 'p-mute' };
    return `<div class="card" style="margin-top:18px"><div class="card-head"><h3>Movimientos de inventario</h3><span class="muted">Los más recientes primero</span></div><div class="card-body" style="padding-top:4px;padding-bottom:4px">
      ${S.mov.length ? S.mov.slice(0, 10).map((m) => `<div class="mov"><span style="display:flex;gap:10px;align-items:center;min-width:0"><span class="pill ${cls[m.tipo] || 'p-mute'}">${m.tipo}</span><span style="min-width:0">${m.texto}</span></span><span class="muted" style="white-space:nowrap">${m.hora}</span></div>`).join('') : '<p class="muted">Aún no hay movimientos. Usa "Agregar inventario" o sigue la guía de arriba.</p>'}</div></div>`;
  }

  function tabCombos() {
    if (!S.recetas.length) return `<div class="card placeholder"><b>Aún no hay recetas</b><p>Crea un producto elaborado y luego su receta.</p></div>`;
    return `<div class="inv-cards">${S.recetas.map((r) => {
      const p = prod(r.producto), cap = capacidad(p.id);
      return `<div class="card"><div class="card-head"><h3>${p.nombre}</h3><span class="pill ${esPorc(p) ? 'p-warn' : 'p-violet'}">${esPorc(p) ? `1 ${p.entero} = ${n2(r.rinde)} porciones` : `Rinde ${n2(r.rinde)} ${p.plural} por tanda`}</span></div>
        <div class="table-wrap"><table class="t"><thead><tr><th>Ingrediente</th><th class="r">${esPorc(p) ? `Por ${p.entero}` : 'Por tanda'}</th><th class="r">${esPorc(p) ? 'Por porción' : 'Por unidad'}</th><th class="r">Hay</th></tr></thead><tbody>
        ${r.lineas.map((l) => { if (l.sc) return `<tr><td>${ing(l.ing).nombre}</td><td class="r muted" colspan="2">Sin cantidad · no se descuenta</td><td class="r num">${fmt(ing(l.ing).stock, ing(l.ing).base)}</td></tr>`; const i = ing(l.ing), b = toBase(l.q, l.u); return `<tr><td>${i.nombre}${cap.limitante.id === i.id ? ' <span class="pill p-warn">Limitante</span>' : ''}</td><td class="r num">${fmt(b, i.base)}</td><td class="r num"><b>${fmt(b / r.rinde, i.base)}</b></td><td class="r num">${fmt(i.stock, i.base)}</td></tr>`; }).join('')}
        </tbody></table></div>
        <div class="inv-foot"><div><b class="inv-prep ${cap.unidades ? '' : 'zero'}">Puedes preparar ${esPorc(p) ? `${lote(p, cap.tandas)} (${cap.unidades} porciones)` : `${cap.unidades} ${p.plural}`}</b> <span class="muted">· ${esPorc(p) ? '' : lote(p, cap.tandas) + ' · '}limitante: ${cap.limitante.nombre.toLowerCase()}</span></div>
          <div style="display:flex;gap:8px"><button class="btn btn-sm" data-er="${r.id}" data-perm="inv.editar">Editar receta</button><button class="btn btn-sm btn-primary" data-pr="${p.id}" data-perm="inv.produccion">Registrar producción</button></div></div></div>`;
    }).join('')}</div>`;
  }

  function formEntradaProducto(id) {
    const p = prod(id);
    modal(`Registrar entrada · ${p.nombre}`, `<div class="inv-alert info">Existencia actual: <b>${p.stock} und</b></div><div class="field"><label for="ep-q">Unidades que entran</label><input class="input num" id="ep-q" inputmode="numeric" value="12"></div><div id="ep-err"></div>`,
      `<button class="btn btn-primary" id="ep-ok">Registrar entrada</button>`, ($m) => {
        $m.querySelector('#ep-ok').onclick = () => {
          const q = Math.floor(num($m.querySelector('#ep-q').value));
          if (!(q > 0)) return ($m.querySelector('#ep-err').innerHTML = err('Escribe cuántas unidades entran.'));
          p.stock += q; log('Entrada', `+${q} und de ${p.nombre} · ahora ${p.stock} und`);
          save(); close(); render(); window.C.toast(`${p.nombre}: ${p.stock} und`);
        };
      });
  }

  // ---------- Ficha técnica: cómo se hace cada producto ----------
  let ftEdit = null, ftQ = '';
  const ftNueva = (prodId) => {
    const p = prod(prodId), r = p ? receta(p.id) : null;
    return { id: null, cod: Math.max(0, ...S.fichas.map((f) => f.cod)) + 1, tipo: 'Producto', prodId: prodId || '', raciones: r ? String(r.rinde) : '', racion: '', comentarios: '',
      ingredientes: r ? r.lineas.map((l) => [ing(l.ing).nombre, l.sc ? 'Al gusto' : fmt(toBase(l.q, l.u), ing(l.ing).base)]) : [['', '']], prep: '', coccion: '', pasos: [''], presentacion: '', notas: '', equipo: '' };
  };
  const ftNombre = (f) => (prod(f.prodId) || {}).nombre || 'Producto eliminado';
  const ftDoc = (f) => {
    const p = prod(f.prodId) || {}, fila = (k, v) => (v ? `<tr><th>${k}</th><td>${esc(v)}</td></tr>` : '');
    return `<div class="ftd"><h1>Ficha técnica: ${esc(ftNombre(f))}</h1>
      <table class="ftd-kv">${fila('Categoría', p.cat)}${fila('N° de raciones', f.raciones)}${fila('Tamaño de la ración', f.racion)}${fila('Comentarios', f.comentarios)}</table>
      <h2>Receta</h2><table class="ftd-t"><thead><tr><th>Ingredientes</th><th>Cantidad neta</th></tr></thead><tbody>${f.ingredientes.filter(([n]) => n.trim()).map(([n, c]) => `<tr><td>${esc(n)}</td><td>${esc(c)}</td></tr>`).join('')}</tbody></table>
      <h2>Detalles de elaboración</h2><table class="ftd-kv">${fila('Tiempo de preparación', f.prep)}${fila('Tiempo de cocción', f.coccion)}</table>
      ${f.pasos.some((x) => x.trim()) ? `<h2>Procedimiento</h2><ol>${f.pasos.filter((x) => x.trim()).map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}
      ${f.presentacion ? `<h2>Presentación</h2><p>${esc(f.presentacion)}</p>` : ''}${f.notas ? `<h2>Notas adicionales</h2><p>${esc(f.notas)}</p>` : ''}${f.equipo ? `<h2>Equipamiento necesario</h2><p>${esc(f.equipo)}</p>` : ''}</div>`;
  };
  function ftImprimir(f) {
    modal(`Ficha técnica: ${esc(ftNombre(f))}`, `<div class="ftd-paper">${ftDoc(f)}</div>`, `<button class="btn btn-primary" id="ft-pr">${window.C.ic('print', 16)} Imprimir o guardar PDF</button>`, ($m) => {
      $m.querySelector('#ft-pr').onclick = () => { const h = document.createElement('div'); h.id = 'print-host'; h.className = 'ft-print'; h.innerHTML = ftDoc(f); document.body.appendChild(h); window.print(); h.remove(); };
    }, true);
  }
  function fichaTecnica() {
    asegurarFichas();
    const { shell, ic, $app, toast } = window.C;
    if (ftEdit) return ftEditor();
    const q = ftQ.trim().toLowerCase(), lista = S.fichas.filter((f) => !q || ftNombre(f).toLowerCase().includes(q) || String(f.cod) === q);
    shell('ficha-tecnica', `<div class="ft">
      <div class="ft-h"><h3>Ficha técnica</h3><button class="btn btn-primary" id="ft-new" data-perm="inv.crear">${ic('plus', 16)} Crear ficha técnica</button></div>
      <div class="ft-f">${ic('search', 18)}<label for="ft-q">Filtrar por ficha técnica:</label><input class="input" id="ft-q" value="${esc(ftQ)}" autocomplete="off"></div>
      <div class="card"><table class="t ft-t"><thead><tr><th>Cód.</th><th>Tipo</th><th>Nombre</th><th class="r">Acciones</th></tr></thead><tbody>
        ${lista.length ? lista.map((f) => `<tr><td>${f.cod}</td><td>${f.tipo}</td><td><b>${esc(ftNombre(f))}</b></td><td class="r"><div class="ft-acc"><button data-ftp="${f.id}" title="Imprimir" aria-label="Imprimir ficha de ${esc(ftNombre(f))}">${ic('print', 18)}</button><button data-fto="${f.id}" title="Abrir y editar" aria-label="Abrir ficha de ${esc(ftNombre(f))}">↗</button><button data-ftd="${f.id}" data-perm="inv.eliminar" title="Eliminar" aria-label="Eliminar ficha de ${esc(ftNombre(f))}">${ic('trash', 18)}</button></div></td></tr>`).join('')
          : `<tr><td colspan="4" class="muted" style="padding:22px;text-align:center">${S.fichas.length ? 'No hay fichas con ese nombre.' : 'Aún no hay fichas técnicas. Crea la primera para explicar cómo se prepara un producto.'}</td></tr>`}
      </tbody></table></div></div>`);
    const qi = $app.querySelector('#ft-q'); qi.oninput = () => { ftQ = qi.value; const pos = qi.selectionStart; fichaTecnica(); const n = $app.querySelector('#ft-q'); n.focus(); n.setSelectionRange(pos, pos); };
    $app.querySelector('#ft-new').onclick = () => { ftEdit = ftNueva(''); fichaTecnica(); };
    $app.querySelectorAll('[data-ftp]').forEach((b) => (b.onclick = () => ftImprimir(S.fichas.find((f) => f.id === b.dataset.ftp))));
    $app.querySelectorAll('[data-fto]').forEach((b) => (b.onclick = () => { ftEdit = JSON.parse(JSON.stringify(S.fichas.find((f) => f.id === b.dataset.fto))); fichaTecnica(); }));
    $app.querySelectorAll('[data-ftd]').forEach((b) => (b.onclick = () => {
      const f = S.fichas.find((x) => x.id === b.dataset.ftd);
      window.ROL.autorizar({ titulo: `¿Eliminar la ficha de ${ftNombre(f)}?`, perm: 'inv.eliminar', boton: 'Sí, eliminar', peligro: true, detalle: 'Se borra solo la ficha técnica; el producto y su receta quedan igual.' }, () => { S.fichas = S.fichas.filter((x) => x !== f); save(); fichaTecnica(); toast('Ficha técnica eliminada'); });
    }));
  }
  function ftEditor() {
    const { shell, ic, $app, toast } = window.C, f = ftEdit;
    const libres = S.productos.filter((p) => p.id === f.prodId || !S.fichas.some((x) => x.prodId === p.id && x.id !== f.id));
    const campo = (k, t, ph, area) => `<div class="ft-c"><label for="ft-${k}">${t}</label>${area ? `<textarea class="input" id="ft-${k}" data-k="${k}" rows="2" placeholder="${ph}">${esc(f[k])}</textarea>` : `<input class="input" id="ft-${k}" data-k="${k}" value="${esc(f[k])}" placeholder="${ph}">`}</div>`;
    shell('ficha-tecnica', `<div class="pf ft-ed">
      <div class="pf-top"><button class="pf-back" id="ft-back" aria-label="Volver a las fichas">${ic('arrow', 22)}</button><h2>${f.id ? 'Ficha técnica:' : 'Nueva ficha técnica'} <b>${f.prodId ? esc(ftNombre(f)) : ''}</b></h2><span class="sp"></span>${f.id ? `<button class="btn" id="ft-ver">${ic('print', 16)} Ver e imprimir</button>` : ''}</div>
      <div class="ft-body">
        <section><h3>Datos</h3>
          <div class="ft-c"><label for="ft-prod">Producto <i>*</i></label><select class="input" id="ft-prod"><option value="">Elige el producto</option>${libres.map((p) => `<option value="${p.id}" ${p.id === f.prodId ? 'selected' : ''}>${esc(p.nombre)} · ${esc(p.cat)}</option>`).join('')}</select></div>
          <div class="ft-2">${campo('raciones', 'N° de raciones', 'Ej.: 8')}${campo('racion', 'Tamaño de la ración', 'Ej.: 200 g')}</div>
          ${campo('comentarios', 'Comentarios', 'Ej.: Rinde 8 porciones triangulares.', true)}
          <h3>Receta</h3>
          <div class="ft-ings">${f.ingredientes.map(([n, c], k) => `<div class="ft-ing"><input class="input" data-in="${k}" value="${esc(n)}" placeholder="Ingrediente" aria-label="Ingrediente ${k + 1}"><input class="input" data-ic="${k}" value="${esc(c)}" placeholder="Cantidad neta" aria-label="Cantidad del ingrediente ${k + 1}"><button class="pf-x" data-ix="${k}" aria-label="Quitar ingrediente">✕</button></div>`).join('')}</div>
          <div class="ft-row"><button class="pf-link" id="ft-ing">+ Ingrediente</button>${prod(f.prodId) && receta(f.prodId) ? '<button class="pf-link" id="ft-sync">Traer de la receta del inventario</button>' : ''}</div>
          <h3>Detalles de elaboración</h3>
          <div class="ft-2">${campo('prep', 'Tiempo de preparación', 'Ej.: 10 min')}${campo('coccion', 'Tiempo de cocción', 'Ej.: 3-5 min')}</div>
        </section>
        <section><h3>Procedimiento</h3>
          <ol class="ft-pasos">${f.pasos.map((x, k) => `<li><textarea class="input" data-p="${k}" rows="2" placeholder="Paso ${k + 1}" aria-label="Paso ${k + 1}">${esc(x)}</textarea><button class="pf-x" data-px="${k}" aria-label="Quitar paso ${k + 1}">✕</button></li>`).join('')}</ol>
          <button class="pf-link" id="ft-paso">+ Paso</button>
          ${campo('presentacion', 'Presentación', 'Ej.: Sobre tabla de madera, cortada en 8 porciones.', true)}
          ${campo('notas', 'Notas adicionales', 'Ej.: Rotar la pizza a mitad de la cocción.', true)}
          ${campo('equipo', 'Equipamiento necesario', 'Ej.: Horno, pala de madera, cortador.', true)}
        </section>
      </div>
      <div class="pf-foot"><button class="btn pf-save" id="ft-save" data-perm="inv.crear">Guardar</button><button class="btn" id="ft-cancel">Cancelar</button><span class="pf-msg" id="ft-msg"></span></div></div>`);
    const re = (sel) => { const el = sel && $app.querySelector(sel), pos = el && el.selectionStart; ftEditor(); const n = sel && $app.querySelector(sel); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) { /* select */ } } };
    const salir = () => { ftEdit = null; fichaTecnica(); };
    $app.querySelector('#ft-back').onclick = salir; $app.querySelector('#ft-cancel').onclick = salir;
    $app.querySelectorAll('[data-k]').forEach((e) => (e.oninput = () => (f[e.dataset.k] = e.value)));
    $app.querySelector('#ft-prod').onchange = (e) => { const fresca = ftNueva(e.target.value); f.prodId = e.target.value; if (!f.ingredientes.some(([n]) => n.trim())) f.ingredientes = fresca.ingredientes; if (!f.raciones) f.raciones = fresca.raciones; re(); };
    $app.querySelectorAll('[data-in]').forEach((e) => (e.oninput = () => (f.ingredientes[+e.dataset.in][0] = e.value)));
    $app.querySelectorAll('[data-ic]').forEach((e) => (e.oninput = () => (f.ingredientes[+e.dataset.ic][1] = e.value)));
    $app.querySelectorAll('[data-ix]').forEach((b) => (b.onclick = () => { f.ingredientes.splice(+b.dataset.ix, 1); if (!f.ingredientes.length) f.ingredientes.push(['', '']); re(); }));
    $app.querySelector('#ft-ing').onclick = () => { f.ingredientes.push(['', '']); re(`[data-in="${f.ingredientes.length - 1}"]`); };
    const sy = $app.querySelector('#ft-sync'); if (sy) sy.onclick = () => { f.ingredientes = ftNueva(f.prodId).ingredientes; re(); toast('Ingredientes traídos de la receta del inventario'); };
    $app.querySelectorAll('[data-p]').forEach((e) => (e.oninput = () => (f.pasos[+e.dataset.p] = e.value)));
    $app.querySelectorAll('[data-px]').forEach((b) => (b.onclick = () => { f.pasos.splice(+b.dataset.px, 1); if (!f.pasos.length) f.pasos.push(''); re(); }));
    $app.querySelector('#ft-paso').onclick = () => { f.pasos.push(''); re(`[data-p="${f.pasos.length - 1}"]`); };
    const ver = $app.querySelector('#ft-ver'); if (ver) ver.onclick = () => ftImprimir(f);
    $app.querySelector('#ft-save').onclick = () => {
      if (!f.prodId) return ($app.querySelector('#ft-msg').innerHTML = '<span class="pf-err">Elige el producto de la ficha.</span>');
      const nueva = !f.id; if (nueva) f.id = 'ft-' + Date.now().toString(36);
      S.fichas = nueva ? [...S.fichas, JSON.parse(JSON.stringify(f))] : S.fichas.map((x) => (x.id === f.id ? JSON.parse(JSON.stringify(f)) : x));
      log('Ficha técnica', `${nueva ? 'Se creó' : 'Se editó'} la ficha técnica de ${ftNombre(f)}`); save();
      toast(`Ficha técnica de ${ftNombre(f)} guardada`); ftEdit = null; fichaTecnica();
    };
  }
  window.EXTRA_PAGES['ficha-tecnica'] = fichaTecnica;
  window.EXTRA_TITLES['ficha-tecnica'] = ['Ficha técnica', 'Productos'];
  // Desde la ficha del producto: abrir o crear su ficha técnica.
  window.INV.fichaDe = (prodId) => { asegurarFichas(); const f = S.fichas.find((x) => x.prodId === prodId); ftEdit = f ? JSON.parse(JSON.stringify(f)) : ftNueva(prodId); location.hash = '#/f/ficha-tecnica'; };

  window.EXTRA_PAGES.inventario = render;
  window.EXTRA_TITLES.inventario = ['Inventario', 'Productos'];
})();
