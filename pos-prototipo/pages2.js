// Pantallas que completan el mapa de Fudo. Se cargan antes de app.js y usan window.C en el momento de pintar.
(function () {
  const tabState = {};
  // Negocio nuevo (alta desde cero): los reportes y listados de ejemplo salen vacíos y en cero.
  // Las pantallas de configuración (Administración) sí muestran sus opciones: ahí cfg = true.
  let cfg = false;
  const vacio = () => window.PERFIL && !cfg;

  // ---------- Piezas reutilizables ----------
  function tbl(cols, rows, o = {}) {
    const { cop, pillFor, esc } = window.C;
    if (vacio()) rows = [];
    const money = o.money || [], right = o.right || [], status = o.status ?? -1;
    const cell = (v, i) => (i === status ? pillFor(v) : money.includes(i) ? `<span class="num">${typeof v === 'number' ? cop(v) : v}</span>` : typeof v === 'string' && v.startsWith('<') ? v : esc(v));
    const isR = (i) => money.includes(i) || right.includes(i);
    return `<div class="card"><div class="table-wrap"><table class="t">
      <thead><tr>${cols.map((c, i) => `<th class="${isR(i) ? 'r' : ''}">${c}</th>`).join('')}</tr></thead>
      <tbody>${rows.length ? '' : `<tr><td colspan="${cols.length}" class="muted" style="padding:22px;text-align:center">Todavía no hay registros en este negocio.</td></tr>`}${rows.map((r) => `<tr>${r.map((v, i) => `<td class="${isR(i) ? 'r' : ''}">${i === 0 ? `<b>${cell(v, i)}</b>` : cell(v, i)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div></div>`;
  }
  const stats = (arr) => `<div class="stats">${(vacio() ? arr.map(([l, v]) => [l, /\$/.test(v) ? '$ 0' : /\d/.test(v) ? '0' : v]) : arr).map(([l, v, d, cls]) => `<div class="stat"><div class="lbl">${l}</div><div class="val num">${v}</div>${d ? `<div class="delta ${cls || 'muted'}">${d}</div>` : ''}</div>`).join('')}</div>`;
  const card = (title, body, head = '') => `<div class="card"><div class="card-head"><h3>${title}</h3>${head}</div><div class="card-body">${body}</div></div>`;
  const sw = (on) => `<button class="sw ${on ? 'on' : ''}" onclick="this.classList.toggle('on')" aria-label="Activar"></button>`;
  const trow = (t, d, on) => `<div class="toggle-row"><div><b>${t}</b><small>${d}</small></div>${sw(on)}</div>`;
  const field = (l, v, ph = '') => `<div class="field"><label>${l}</label><input class="input" value="${v}" placeholder="${ph}"></div>`;
  const btnP = (t) => `<button class="btn btn-primary">${window.C.ic('plus', 16)} ${t}</button>`;
  const check = (on) => on ? '<span class="pill p-ok">✓</span>' : '<span class="muted">—</span>';

  // Página con pestañas. Cada pestaña es [nombre, () => html].
  function tabbed(page, tabs, action = '', after) {
    const i = tabState[page] || 0;
    window.C.shell(page, `
      <div class="toolbar"><div class="tabs">${tabs.map(([n], k) => `<button class="${k === i ? 'on' : ''}" data-tab="${k}">${n}</button>`).join('')}</div></div>
      ${tabs[i][1]()}`, action);
    window.C.$app.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => { tabState[page] = +b.dataset.tab; tabbed(page, tabs, action, after); });
    if (after) after();
  }

  function modal(title, body, foot = '', wide = false) {
    const { $modal, ic, toast } = window.C;
    $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="${wide ? '' : 'max-width:620px'}" role="dialog" aria-modal="true">
      <div class="modal-head"><h2>${title}</h2><button class="btn btn-ghost btn-sm" id="mclose" aria-label="Cerrar">${ic('x')}</button></div>
      <div style="padding:20px 22px;overflow-y:auto;display:flex;flex-direction:column;gap:14px">${body}</div>
      <div class="modal-foot"><button class="btn" id="mcancel">Cancelar</button>${foot || '<button class="btn btn-primary" id="mok">Guardar</button>'}</div></div></div>`;
    const close = () => ($modal.innerHTML = '');
    ['mclose', 'mcancel'].forEach((id) => (document.getElementById(id).onclick = close));
    document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') close(); };
    const ok = document.getElementById('mok'); if (ok) ok.onclick = () => { close(); toast('Guardado'); };
  }
  const grid2 = (...f) => `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px">${f.join('')}</div>`;

  function bars(data, max, h = 200, color = '#86EFAC', hi = '#16A34A') {
    if (vacio()) data = data.map(([l]) => [l, 0]);
    const W = 640, padB = 26, bw = W / data.length;
    const top = Math.max(1, ...data.map((d) => d[1]));
    return `<svg viewBox="0 0 ${W} ${h}" style="width:100%;height:auto;display:block" role="img">${data.map(([l, v], i) => {
      const bh = (v / max) * (h - padB - 10), x = i * bw + 6, y = h - padB - bh;
      return `<rect x="${x}" y="${y}" width="${bw - 12}" height="${bh}" rx="5" fill="${v === top ? hi : color}"/><text x="${x + (bw - 12) / 2}" y="${h - 8}" font-size="11" text-anchor="middle" fill="#6B7280">${l}</text>`;
    }).join('')}</svg>`;
  }

  // ======================= RESTAURANTE =======================

  function movimientos() {
    tabbed('movimientos', [['Movimientos', () => stats([['Ingresos', '$ 260.000', '2 movimientos', 'up'], ['Egresos', '$ 53.000', '2 movimientos', 'down'], ['Neto', '$ 207.000']]) +
      tbl(['Hora', 'Tipo', 'Concepto', 'Caja', 'Usuario', 'Medio', 'Valor'], [['7:02 a. m.', '<span class="pill p-ok">Ingreso</span>', 'Base de caja', 'Caja principal', 'Laura R.', 'Efectivo', 200000], ['11:40 a. m.', '<span class="pill p-bad">Egreso</span>', 'Compra de hielo', 'Caja principal', 'Andrés C.', 'Efectivo', 18000], ['2:15 p. m.', '<span class="pill p-bad">Egreso</span>', 'Pago domiciliario', 'Caja principal', 'Laura R.', 'Efectivo', 35000], ['4:05 p. m.', '<span class="pill p-ok">Ingreso</span>', 'Abono cuenta corriente Andrea L.', 'Caja principal', 'Laura R.', 'Nequi', 60000]], { money: [6] })]], btnP('Nuevo movimiento'));
  }

  function facturas() {
    const T = window.C.D.tablas.facturas;
    tabbed('facturas', [
      ['Comprobantes', () => stats([['Emitidas hoy', '38'], ['Aceptadas DIAN', '36', '95%', 'up'], ['Rechazadas', '1', 'Revisar NUDP-3377', 'down'], ['Facturas disponibles', '1.240', 'de 2.000 compradas']]) + tbl(T.cols, T.rows, { money: T.money, status: T.status })],
      ['Notas crédito', () => tbl(['Número', 'Fecha', 'Factura original', 'Motivo', 'Valor', 'Estado DIAN'], [['NC-021', '29 nov', 'NUDO-3301', 'Producto devuelto', 14900, 'Aceptada'], ['NC-020', '22 nov', 'NUDO-3188', 'Error en el valor', 8000, 'Aceptada']], { money: [4], status: 5 })],
      ['Resolución y paquetes', () => `<div class="two">${card('Resolución DIAN vigente', grid2(field('Número de resolución', '18764051234567'), field('Prefijo', 'NUDO'), field('Rango autorizado', '1 a 10.000'), field('Vigente hasta', '15 de agosto de 2027')) + '<div style="margin-top:14px"></div>' + trow('Emitir automáticamente', 'Factura al cobrar con tarjeta y transferencia', true))}
        ${card('Paquete de facturas', `<div class="val num" style="font-size:32px;font-weight:800">1.240</div><div class="muted">disponibles de 2.000</div><div class="bar-track" style="margin:14px 0"><div class="bar-fill" style="width:62%"></div></div><button class="btn btn-primary">Comprar más facturas</button>`)}</div>`],
    ], btnP('Nueva factura'));
  }

  function propinas() {
    const T = window.C.D.tablas.propinas;
    tabbed('propinas', [
      ['Listado', () => stats([['Propinas hoy', '$ 32.500'], ['Este mes', '$ 1.284.000'], ['% promedio', '8,7%']]) + tbl(T.cols, T.rows, { money: T.money })],
      ['Por mesero', () => card('Propinas del mes por mesero', `<div class="bars">${[['Andrés Cárdenas', 482000], ['Camila Torres', 451000], ['Laura Restrepo', 351000]].map(([n, v]) => `<div class="bar-row"><span>${n}</span><div class="bar-track"><div class="bar-fill" style="width:${v / 4820}%"></div></div><b class="num" style="text-align:right">${window.C.cop(v)}</b></div>`).join('')}</div>`)],
      ['Configuración', () => card('Propina sugerida', grid2(field('Porcentaje sugerido', '10%')) + '<div style="margin-top:14px"></div>' + trow('En mesas', 'Se sugiere al cobrar en el salón', true) + trow('Calcular sin descuentos', 'La propina se calcula sobre el valor antes del descuento', true))],
    ]);
  }

  function descuentos() {
    const T = window.C.D.tablas.descuentos;
    tabbed('descuentos', [['Descuentos', () => tbl(T.cols, T.rows, { status: T.status, right: [3] })], ['Por cliente', () => tbl(['Cliente', 'Descuento fijo', 'Se aplica', 'Usos'], [['Empresa Sofka', '10%', 'Siempre', 18], ['Andrea Lopera', '5%', 'Siempre', 22], ['Empleados Nudo', '30%', 'Siempre', 41]], { right: [3] })]], btnP('Nuevo descuento'));
  }

  // ======================= PRODUCTOS =======================
  function productos() {
    const { D, cop, pillFor } = window.C;
    tabbed('productos', [
      ['Productos', () => tbl(['Producto', 'Categoría', 'Área', 'Precio', 'Costo', 'Margen', 'Stock', 'Estado'], D.productos.map((p) => {
        const mg = Math.round((p.precio - p.costo) / p.precio * 100);
        const st = p.stock === null ? '<span class="muted">No controla</span>' : p.stock === 0 ? '<span class="pill p-bad">Agotado</span>' : p.stock < 8 ? `<span class="pill p-warn">${p.stock} und</span>` : `${p.stock} und`;
        return [p.nombre, p.cat, ['Café', 'Bebidas'].includes(p.cat) ? 'Barra' : 'Cocina', p.precio, `<span class="muted">${cop(p.costo)}</span>`, `<b class="${mg >= 60 ? 'up' : ''}">${mg}%</b>`, st, pillFor(p.activo ? 'Activo' : 'Inactivo')];
      }), { money: [3, 4], right: [5, 6] })],
      ['Categorías', () => `<div class="stats">${[['Café', 6, 'Barra'], ['Bebidas', 6, 'Barra'], ['Panadería', 4, 'Cocina'], ['Postres', 3, 'Cocina'], ['Cocina', 4, 'Cocina'], ['Combos', 2, '—']].map(([n, c, a]) => `<div class="stat"><div class="lbl">${a}</div><div class="val" style="font-size:20px">${n}</div><div class="delta muted">${c} productos</div></div>`).join('')}</div>`],
      ['Combos', () => tbl(['Combo', 'Incluye', 'Precio', 'Ahorro'], [['Desayuno Nudo', 'Americano + Pandebono + Fruta', 16000, '$ 3.000'], ['Onces', 'Latte + Torta de zanahoria', 21000, '$ 2.600']], { money: [2], right: [3] })],
    ], `<button class="btn">Importar carta con IA</button><button class="btn btn-primary" id="new-prod">${window.C.ic('plus', 16)} Nuevo producto</button>`, () => {
      document.getElementById('new-prod').onclick = () => modal('Nuevo producto', grid2(field('Nombre', 'Mocca'), `<div class="field"><label>Categoría</label><select class="select">${(window.INV && window.INV.categorias ? window.INV.categorias() : ['Café']).map((c) => `<option>${c}</option>`).join('')}</select></div>`, field('Precio con impuestos', '$ 12.000'), field('Costo', '$ 3.400'), field('Área de impresión', 'Barra'), field('Código de barras', '', 'Opcional')) +
        `<div class="field"><label>Modificadores</label><div style="display:flex;gap:6px;flex-wrap:wrap"><span class="pill p-ok">Tipo de leche</span><span class="pill p-ok">Tamaño</span><span class="pill p-mute">+ Agregar grupo</span></div></div>` +
        trow('Controlar stock', 'Descuenta inventario al vender', false) + trow('Favorito', 'Aparece primero en los botones rápidos de la mesa', true));
    });
  }

  const RECETAS = { 'Cappuccino grande': [['Café en grano', '18 g', 1224], ['Leche entera', '220 ml', 924], ['Vaso 12 oz + tapa', '1 und', 520], ['Azúcar sobre', '2 und', 120]], 'Torta de zanahoria': [['Harina de trigo', '60 g', 234], ['Zanahoria', '80 g', 224], ['Huevo', '1 und', 600], ['Queso crema', '40 g', 1480], ['Azúcar', '50 g', 210]], 'Sándwich de pollo': [['Pan artesanal', '1 und', 2200], ['Pechuga', '120 g', 4800], ['Queso', '40 g', 1600], ['Vegetales', '60 g', 900]] };
  let receta = 'Cappuccino grande';
  function recetas() {
    const { shell, D, cop, $app } = window.C;
    const ing = RECETAS[receta], costo = ing.reduce((a, i) => a + i[2], 0), precio = D.productos.find((p) => p.nombre === receta)?.precio || 24900;
    shell('recetas', `<div style="display:grid;grid-template-columns:260px 1fr;gap:20px;align-items:start">
      <div class="card">${Object.keys(RECETAS).map((r) => `<button class="mov" data-r="${r}" style="width:100%;border:0;border-bottom:1px solid var(--line);background:${r === receta ? 'var(--brand-soft)' : 'none'};padding:14px 16px;text-align:left;font-weight:600">${r}</button>`).join('')}</div>
      <div style="display:flex;flex-direction:column;gap:16px">
        ${stats([['Costo de la receta', cop(costo)], ['Precio de venta', cop(precio)], ['Margen', Math.round((precio - costo) / precio * 100) + '%', 'Objetivo 65%', 'up'], ['Costo sobre venta', Math.round(costo / precio * 100) + '%']])}
        ${tbl(['Ingrediente', 'Cantidad', 'Costo'], ing, { money: [2], right: [1] })}
      </div></div>`, btnP('Nueva receta'));
    $app.querySelectorAll('[data-r]').forEach((b) => b.onclick = () => { receta = b.dataset.r; recetas(); });
  }

  function ingredientes() {
    const T = window.C.D.tablas.inventario;
    tabbed('ingredientes', [['Ingredientes', () => tbl(['Ingrediente', 'Categoría', 'Unidad', 'Costo unitario', 'Proveedor', 'Se usa en'], [['Café en grano', 'Café', 'kg', 68000, 'Café de Altura SAS', '9 recetas'], ['Leche entera', 'Lácteos', 'L', 4200, 'Lácteos del Valle', '7 recetas'], ['Leche de almendras', 'Lácteos', 'L', 14500, 'Lácteos del Valle', '5 recetas'], ['Harina de trigo', 'Panadería', 'kg', 3900, 'Panadería La Espiga', '4 recetas'], ['Vasos 12 oz', 'Desechables', 'und', 320, 'Desechables Antioquia', '11 recetas']], { money: [3] })],
      ['Categorías', () => tbl(['Categoría', 'Ingredientes'], [['Café', 3], ['Lácteos', 4], ['Panadería', 6], ['Desechables', 5], ['Frutas y verduras', 8]], { right: [1] })]], btnP('Nuevo ingrediente'));
  }

  function stock() {
    const T = window.C.D.tablas.inventario;
    tabbed('stock', [
      ['Control de stock', () => stats([['Con alerta', '3', 'Por debajo del mínimo', 'down'], ['Inventario valorizado', '$ 2.184.600'], ['Último conteo', 'Hace 6 días']]) + tbl(T.cols, T.rows, { money: T.money, status: T.status })],
      ['Movimientos', () => tbl(['Fecha', 'Ingrediente', 'Tipo', 'Cantidad', 'Motivo', 'Usuario'], [['Hoy 6:42 p. m.', 'Café en grano', '<span class="pill p-bad">Salida</span>', '−36 g', 'Venta #4821', 'Sistema'], ['Hoy 9:10 a. m.', 'Leche entera', '<span class="pill p-ok">Entrada</span>', '+24 L', 'Compra Lácteos del Valle', 'Laura R.'], ['Ayer', 'Torta de zanahoria', '<span class="pill p-warn">Merma</span>', '−2 und', 'Se dañó', 'Camila T.']], { right: [3] })],
      ['Conteo de inventario', () => `${tbl(['Ingrediente', 'Según sistema', 'Contado', 'Diferencia'], [['Café en grano', '7,4 kg', '<input class="input" style="height:34px;width:110px;text-align:right" value="7,1">', '<span class="diff-bad">−0,3 kg</span>'], ['Leche entera', '12 L', '<input class="input" style="height:34px;width:110px;text-align:right" value="12">', '<span class="diff-ok">0</span>'], ['Vasos 12 oz', '240 und', '<input class="input" style="height:34px;width:110px;text-align:right" value="236">', '<span class="diff-bad">−4 und</span>']], { right: [1, 2, 3] })}<div style="display:flex;justify-content:flex-end;margin-top:14px"><button class="btn btn-primary">Guardar conteo</button></div>`],
    ], btnP('Movimiento de stock'));
  }

  function ctacte() {
    tabbed('ctacte', [['Cuentas corrientes', () => stats([['Por cobrar', '$ 642.000'], ['Clientes con cuenta', '6'], ['Vencidas', '1', 'Más de 30 días', 'down']]) +
      tbl(['Cliente', 'Límite', 'Saldo', 'Último abono', 'Estado'], [['Empresa Sofka', 1500000, 380000, '28 nov', 'Al día'], ['Andrea Lopera', 300000, 142000, 'Hoy', 'Al día'], ['Oficina Bancolombia piso 4', 500000, 120000, '25 oct', 'Vencida']].map((r) => [...r.slice(0, 4), `<span class="pill ${r[4] === 'Vencida' ? 'p-bad' : 'p-ok'}">${r[4]}</span>`]), { money: [1, 2] })]], btnP('Registrar abono'));
  }

  function proveedores() {
    const T = window.C.D.tablas.proveedores;
    tabbed('proveedores', [['Proveedores', () => tbl(T.cols, T.rows, { money: T.money })], ['Cuenta corriente', () => tbl(['Fecha', 'Proveedor', 'Concepto', 'Debe', 'Pagado', 'Saldo'], [['1 dic', 'Lácteos del Valle', 'Factura FV-9910', 318400, 0, 318400], ['30 nov', 'Desechables Antioquia', 'Factura FE-772', 412000, 0, 412000], ['28 nov', 'Panadería La Espiga', 'Factura FE-118', 214000, 214000, 0]], { money: [3, 4, 5] })]], btnP('Nuevo proveedor'));
  }

  // ======================= DINERO =======================
  function gastos() {
    const T = window.C.D.tablas.gastos;
    tabbed('gastos', [
      ['Gastos', () => stats([['Gastos del mes', '$ 5.060.600'], ['Por pagar', '$ 804.600', '2 vencen esta semana', 'down'], ['Mayor categoría', 'Arriendo', '63% del total']]) + tbl(T.cols, T.rows, { money: T.money, status: T.status })],
      ['Recurrentes', () => tbl(['Gasto', 'Frecuencia', 'Próximo', 'Valor'], [['Arriendo local', 'Mensual', '25 dic', 3200000], ['Internet', 'Mensual', '5 dic', 119900], ['Nómina', 'Quincenal', '15 dic', 4800000]], { money: [3] })],
      ['Categorías', () => tbl(['Categoría', 'Subcategorías', 'Gastado este mes'], [['Insumos', 'Café, Lácteos, Panadería', 1374400], ['Servicios públicos', 'Energía, Agua, Gas', 486200], ['Arriendo', '—', 3200000]], { money: [2] })],
    ], `<button class="btn btn-primary" id="new-gasto">${window.C.ic('plus', 16)} Nuevo gasto</button>`, () => {
      document.getElementById('new-gasto').onclick = () => modal('Nuevo gasto', `<div style="border:2px dashed var(--brand);background:var(--brand-soft);border-radius:14px;padding:18px;text-align:center"><b>Sube la foto o el PDF de la factura</b><div class="muted">La IA llena proveedor, fecha, productos y valor</div></div>` +
        grid2(field('Proveedor', 'Lácteos del Valle'), field('Fecha', '2 dic 2026'), field('Categoría', 'Insumos · Lácteos'), field('Total', '$ 318.400'), field('Comprobante', 'FV-9910'), field('Vence', '15 dic 2026')) + trow('Ya está pagado', 'Si no, queda como cuenta por pagar', false) + trow('Sacar de la caja', 'Se descuenta del arqueo abierto', false));
    });
  }

  function finanzas() {
    const { cop } = window.C;
    tabbed('finanzas', [
      ['Cuentas bancarias', () => { const T = window.C.D.tablas.finanzas; return tbl(T.cols, T.rows, { money: T.money }); }],
      ['Cuentas por cobrar', () => tbl(['Cliente', 'Concepto', 'Vence', 'Valor'], [['Empresa Sofka', 'Consumo noviembre', '10 dic', 380000], ['Andrea Lopera', 'Cuenta corriente', '15 dic', 142000], ['Oficina Bancolombia piso 4', 'Cuenta corriente', 'Vencida', 120000]], { money: [3] })],
      ['Flujo de caja', () => card('Entradas y salidas por semana (millones)', `<div style="display:flex;gap:16px;margin-bottom:10px"><span class="pill p-ok">Entradas</span><span class="pill p-bad">Salidas</span></div><svg viewBox="0 0 640 220" style="width:100%;height:auto">${[[28.4, 14.2], [31.1, 18.9], [26.8, 12.1], [33.5, 16.4]].map(([a, b], i) => { const x = 60 + i * 150; return `<rect x="${x}" y="${190 - a * 5}" width="40" height="${a * 5}" rx="5" fill="#22C55E"/><rect x="${x + 46}" y="${190 - b * 5}" width="40" height="${b * 5}" rx="5" fill="#FCA5A5"/><text x="${x + 43}" y="210" font-size="12" text-anchor="middle" fill="#6B7280">Semana ${i + 1}</text>`; }).join('')}</svg>`)],
      ['Conciliación bancaria', () => tbl(['Fecha', 'Movimiento en el banco', 'Valor', 'En Clubify', 'Estado'], [['1 dic', 'Abono datáfono Redeban', 2146800, 'Ventas con tarjeta 1 dic', '<span class="pill p-ok">Conciliado</span>'], ['1 dic', 'Transferencia Nequi', 618400, 'Ventas Nequi 1 dic', '<span class="pill p-ok">Conciliado</span>'], ['30 nov', 'Pago PSE EPM', 486200, 'Gasto servicios públicos', '<span class="pill p-ok">Conciliado</span>'], ['30 nov', 'Comisión bancaria', 18900, '—', '<span class="pill p-warn">Sin registrar</span>']], { money: [2] })],
      ['Estado de resultados', () => card('Noviembre 2026', [['Ventas', 132480000, 1], ['Costo de lo vendido', -41068800], ['Utilidad bruta', 91411200, 1], ['Nómina', -28800000], ['Arriendo', -3200000], ['Servicios', -1942000], ['Comisiones y otros', -2310000], ['Utilidad operativa', 55159200, 1]].map(([n, v, b]) => `<div class="mov" style="${b ? 'font-weight:800' : ''}"><span>${n}</span><span class="num ${v < 0 ? 'down' : ''}">${v < 0 ? '−' : ''}${cop(Math.abs(v))}</span></div>`).join(''))],
    ]);
  }

  function indicadores() {
    const { D, cop } = window.C;
    tabbed('indicadores', [
      ['Resumen', () => stats([['Ventas', cop(4402900), '▲ 18%', 'up'], ['Gastos', cop(1056400), '▲ 6%', 'down'], ['Utilidad estimada', cop(3346500), 'Margen 76%', 'up'], ['Sellos entregados', '148', 'En tarjetas de Fidelización']]) +
        `<div class="two">${card('Ventas por hora (miles)', bars(D.ventasHora.map(([h, v]) => [(h > 12 ? h - 12 : h) + (h >= 12 ? 'p' : 'a'), v]), 900))}${card('Más vendidos', `<div class="bars">${D.top.map(([n, q, v]) => `<div class="bar-row"><span>${n}</span><div class="bar-track"><div class="bar-fill" style="width:${v / 7360}%"></div></div><b class="num" style="text-align:right">${cop(v)}</b></div>`).join('')}</div>`)}</div>`],
      ['Ventas', () => card('Ventas por día de la semana (millones)', bars([['Lun', 3.1], ['Mar', 3.7], ['Mié', 3.9], ['Jue', 4.4], ['Vie', 6.2], ['Sáb', 7.1], ['Dom', 5.0]], 8))],
      ['Productos', () => tbl(['Producto', 'Unidades', 'Ventas', 'Margen', '% de la venta'], D.top.map(([n, q, v]) => [n, q, v, '68%', Math.round(v / 44029) + '%']), { money: [2], right: [1, 3, 4] })],
      ['Mesas', () => card('Ocupación y ticket por mesa (mes)', `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:10px">${D.mesas.slice(0, 12).map((m, i) => { const o = [82, 64, 91, 77, 40, 58, 69, 35, 44, 88, 72, 51][i]; return `<div style="border-radius:12px;padding:12px;background:rgba(34,197,94,${o / 110});color:${o > 70 ? '#fff' : 'var(--ink)'}"><b>Mesa ${m.n}</b><div style="font-size:12px">${o}% ocupada</div><div class="num" style="font-size:12px">${cop(28000 + i * 3100)}</div></div>`; }).join('')}</div>`)],
      ['Balance', () => stats([['Ingresos del mes', '$ 132,5 M'], ['Egresos del mes', '$ 77,3 M'], ['Resultado', '$ 55,2 M', '▲ 9% vs octubre', 'up']]) + card('Ingresos contra egresos (millones)', bars([['Jul', 98], ['Ago', 104], ['Sep', 111], ['Oct', 121], ['Nov', 132]], 140))],
      ['Radar de costos', () => tbl(['Insumo', 'Tu precio', 'Precio de mercado', 'Diferencia', 'Sugerencia'], [['Café en grano (kg)', 68000, 61000, '<span class="diff-bad">+11%</span>', 'Cotizar con otro tostador'], ['Leche entera (L)', 4200, 4300, '<span class="diff-ok">−2%</span>', 'Buen precio'], ['Vasos 12 oz (und)', 320, 260, '<span class="diff-bad">+23%</span>', 'Comprar por caja de 1.000']], { money: [1, 2], right: [3] })],
    ], '<button class="btn">Exportar</button>');
  }

  // ======================= OPERACIÓN =======================
  // ======================= ADMINISTRACIÓN =======================
  const ADM = [
    ['adm-mesas', 'table', 'Salones y mesas', 'Dibuja el plano de cada salón'], ['adm-impresion', 'print', 'Impresoras', 'Conectar impresoras y qué imprime cada una'],
    ['adm-usuarios', 'users', 'Usuarios', 'Meseros, cajeros, cocina y su PIN'], ['adm-roles', 'star', 'Roles y permisos', 'Qué puede hacer cada rol'],
    ['adm-cajas', 'cash', 'Caja y turnos', 'Una sola caja, con apertura por turno'], ['adm-medios', 'card', 'Medios de pago', 'Efectivo, datáfono, Nequi, Daviplata'],
    ['adm-comprobantes', 'doc', 'Comprobantes', 'Tickets, POS electrónico y factura'], ['adm-fe', 'doc', 'Factura electrónica DIAN', 'Habilitación, resolución y envío a la DIAN'],
    ['adm-apps', 'bike', 'Integraciones', 'Datáfono, WhatsApp y contabilidad'], ['adm-exports', 'layers', 'Exportaciones', 'Columnas de los reportes en Excel'],
    ['adm-preferencias', 'gear', 'Preferencias', 'Propina, moneda, impuestos, letra'], ['adm-plan', 'heart', 'Plan y módulos', 'Tu suscripción a Clubify'],
  ];
  window.ADM = ADM;
  const EXTRA_TITLES = Object.fromEntries(ADM.map(([id, , t]) => [id, [t, 'Administración']]));

  function admin() {
    // Tarjetas estilo Shopify (opción 2): compactas, ícono verde suave, flecha que se mueve al pasar el cursor.
    window.C.shell('admin', `<div class="admc">${ADM.filter(([id]) => window.ROL.puedeVer(id)).map(([id, i, t, d]) => `<a class="admc-c" href="#/f/${id}"><span class="admc-ic">${window.C.ic(i, 18)}</span><span class="admc-t"><b>${t}</b><small>${d}</small></span><svg class="admc-ar" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a>`).join('')}</div>`);
  }

  const back = '<a class="btn" href="#/f/admin" style="text-decoration:none">← Administración</a>';

  function admMesas() {
    const pos = [[40, 40, 'sq', 1], [180, 40, 'sq', 2], [320, 40, 'sq', 3], [470, 50, 'rd', 4], [600, 50, 'rd', 5], [40, 190, 'sq', 6], [180, 190, 'sq', 7], [320, 190, 'sq', 8], [470, 200, 'rd', 9], [600, 190, 'lg', 10]];
    window.C.shell('adm-mesas', `<div class="salon"><div class="floor" style="position:relative;min-height:420px">
      ${pos.map(([x, y, f, n]) => `<div style="position:absolute;left:${x}px;top:${y}px;width:${f === 'lg' ? 150 : 100}px;height:100px;border:2px ${n === 4 ? 'solid var(--brand)' : 'solid var(--line)'};border-radius:${f === 'rd' ? '50%' : '16px'};background:var(--surface);display:grid;place-items:center;font-weight:800;font-size:20px;cursor:move;${n === 4 ? 'box-shadow:0 0 0 4px rgba(34,197,94,.3)' : ''}">${n}</div>`).join('')}
      <div style="position:absolute;left:40px;top:340px;width:250px;height:50px;border-radius:12px;background:var(--side);color:#fff;display:grid;place-items:center;font-weight:600">Barra</div>
      <div style="position:absolute;right:20px;bottom:16px" class="muted">Arrastra las mesas para ubicarlas</div></div>
      <aside class="order"><div class="order-head"><h3>Mesa 4</h3></div><div style="padding:18px;display:flex;flex-direction:column;gap:12px">${field('Número o nombre', '4')}${field('Puestos', '4')}<div class="field"><label>Forma</label><div class="tabs"><button>Cuadrada</button><button class="on">Redonda</button><button>Rectangular</button></div></div>${field('Salón', 'Salón principal')}<button class="btn" style="color:var(--bad)">Eliminar mesa</button></div></aside></div>`,
      `${back}<button class="btn">+ Salón</button>${btnP('Agregar mesa')}`);
  }

  const simple = (id, html, action = '') => () => { cfg = true; try { window.C.shell(id, html(), `${back}${typeof action === 'function' ? action() : action}`); } finally { cfg = false; } };
  const EXTRA_PAGES = {
    movimientos, facturas, propinas, descuentos, productos, recetas, ingredientes, stock, ctacte, proveedores, gastos, finanzas, indicadores, admin,
    'adm-mesas': admMesas,
    'adm-impresion': simple('adm-impresion', () => tbl(['Área', 'Impresora', 'Conexión', 'Qué imprime', 'Estado'], [['Barra', 'Epson TM-T20III', 'Red · 192.168.1.40', 'Café y bebidas', '<span class="pill p-ok">Conectada</span>'], ['Cocina', 'Epson TM-T88', 'Red · 192.168.1.41', 'Cocina, panadería, postres', '<span class="pill p-ok">Conectada</span>'], ['Caja', 'Xprinter XP-80', 'USB', 'Tickets y facturas', '<span class="pill p-warn">Sin papel</span>']]), () => btnP('Nueva área')),
    'adm-usuarios': simple('adm-usuarios', () => tbl(['Usuario', 'Rol', 'Caja', 'PIN', 'Último ingreso', 'Estado'], [['Jhon Arias', 'Administrador', 'Todas', '••••', 'Hoy', 'Activo'], ['Laura Restrepo', 'Cajera', 'Caja principal', '••••', 'Hoy', 'Activo'], ['Andrés Cárdenas', 'Mesero', '—', '••••', 'Hoy', 'Activo'], ['Camila Torres', 'Mesera', '—', '••••', 'Hoy', 'Activo'], ['Kevin Ospina', 'Domiciliario', '—', '••••', 'Hoy', 'Activo'], ['Cocina 1', 'Cocina', '—', '—', 'Hoy', 'Activo']], { status: 5 }), () => btnP('Nuevo usuario')),
    'adm-roles': simple('adm-roles', () => tbl(['Permiso', 'Administrador', 'Cajero', 'Mesero', 'Cocina'], [['Abrir y cobrar mesas', 1, 1, 1, 0], ['Cambiar precios al vender', 1, 0, 0, 0], ['Cancelar productos confirmados', 1, 1, 0, 0], ['Aplicar descuentos', 1, 1, 0, 0], ['Abrir y cerrar caja', 1, 1, 0, 0], ['Ver monto según sistema en el arqueo', 1, 0, 0, 0], ['Ver costos y márgenes', 1, 0, 0, 0], ['Emitir factura electrónica', 1, 1, 0, 0], ['Cambiar estado en el monitor de cocina', 1, 0, 1, 1], ['Entrar a Administración', 1, 0, 0, 0]].map(([p, ...r]) => [p, ...r.map(check)])), () => btnP('Nuevo rol')),
    'adm-cajas': simple('adm-cajas', () => '<div class="inv-alert info" style="margin-bottom:14px">El negocio maneja una sola caja. Cada turno la abre con su base y la cierra con el arqueo.</div>' + tbl(['Caja', 'Usuarios', 'Estado', 'Arqueo ciego'], [['Caja principal', window.PERFIL ? window.DATA.negocio.usuario : 'Laura R., Jhon A.', '<span class="pill p-ok">Abierta</span>', 'No']]) + '<div style="height:16px"></div>' + tbl(['Turno', 'Horario', 'Caja'], [['Mañana', '7:00 a. m. a 2:00 p. m.', 'Caja principal'], ['Tarde', '2:00 p. m. a 10:00 p. m.', 'Caja principal']])),
    'adm-medios': simple('adm-medios', () => tbl(['Medio de pago', 'Tipo', 'Va a la cuenta', 'Comisión', 'Factura automática', 'Estado'], window.PERFIL ? window.DATA.medios.map((m) => [m === 'Tarjeta' ? 'Tarjeta (datáfono)' : m, { Efectivo: 'Efectivo', Tarjeta: 'Tarjeta', Nequi: 'Billetera', Daviplata: 'Billetera', Transferencia: 'Banco' }[m] || '—', m === 'Efectivo' ? 'Caja' : 'Por configurar', '0%', 'No', 'Activo']) : [['Efectivo', 'Efectivo', 'Caja', '0%', 'No', 'Activo'], ['Tarjeta (datáfono)', 'Tarjeta', 'Bancolombia ****4821', '2,99%', 'Sí', 'Activo'], ['Nequi', 'Billetera', 'Nequi negocio', '0%', 'No', 'Activo'], ['Daviplata', 'Billetera', 'Bancolombia ****4821', '0%', 'No', 'Activo'], ['Transferencia', 'Banco', 'Bancolombia ****4821', '0%', 'Sí', 'Activo'], ['Cuenta corriente', 'Crédito', '—', '0%', 'No', 'Activo']], { status: 5 }), () => btnP('Nuevo medio')),
    'adm-comprobantes': simple('adm-comprobantes', () => tbl(['Comprobante', 'Prefijo', 'Siguiente número', 'Cuándo se usa'], (window.PERFIL ? [['Ticket de venta', 'T', '1', 'Ventas sin factura'], ...(window.PERFIL.dian.fe ? [['POS electrónico', window.PERFIL.dian.prefijo, String(window.PERFIL.dian.desde), 'Consumidor final']] : [])] : [['Ticket de venta', 'T', '4822', 'Ventas sin factura'], ['POS electrónico', 'NUDO', '3382', 'Consumidor final'], ['Factura electrónica', 'NUDO', '3382', 'Clientes con NIT o cédula'], ['Nota crédito', 'NC', '022', 'Devoluciones']]))),
    'adm-fe': simple('adm-fe', () => `<div class="two">${card('Datos del negocio', grid2(field('Razón social', window.PERFIL ? window.DATA.negocio.razon : 'Nudo Coffee SAS'), field('NIT', window.PERFIL ? window.DATA.negocio.nit : '901.555.210-4'), field('Régimen', 'Responsable de IVA'), field('Dirección', window.PERFIL ? `${window.DATA.negocio.dir}, ${window.DATA.negocio.ciudad}` : 'Cra 70 #44-21, Medellín'), field('Correo de facturación', window.PERFIL ? window.DATA.negocio.correo : 'facturas@nudocoffee.co'), field('Impuesto al consumo', '8%')))}${card('Emitir automáticamente según el medio de pago', ['Tarjeta (datáfono)', 'Transferencia', 'Nequi', 'Efectivo'].map((m, i) => trow(m, i < 2 ? 'Sí emite' : 'No emite', i < 2)).join(''))}</div>`),
    'adm-apps': simple('adm-apps', () => `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:16px">${[['Clubify Fidelización', 'Sellos y tarjetas de tus clientes', 1], ['WhatsApp', 'Envío de facturas y avisos', 1], ['Datáfono', 'El cobro con tarjeta se registra solo', 1], ['Programa contable', 'Envía ventas y gastos al contador', 0], ['API', 'Para desarrolladores', 0]].map(([n, d, on]) => `<div class="stat" style="display:flex;flex-direction:column;gap:10px"><div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:15px">${n}</b>${on ? '<span class="pill p-ok">Conectada</span>' : '<span class="pill p-mute">Sin conectar</span>'}</div><div class="muted">${d}</div><button class="btn btn-sm">${on ? 'Configurar' : 'Conectar'}</button></div>`).join('')}</div>`),
    'adm-exports': simple('adm-exports', () => card('Columnas del Excel de ventas', ['Número de venta', 'Fecha y hora', 'Tipo de servicio', 'Mesa', 'Mesero', 'Cliente', 'Medio de pago', 'Propina', 'Descuento', 'Total', 'Factura electrónica', 'Sellos entregados'].map((c, i) => trow(c, '', i !== 8)).join(''))),
    'adm-preferencias': simple('adm-preferencias', () => `<div class="two">${card('Venta', trow('Pedir número de personas al abrir mesa', '', true) + trow('Abrir cajón de dinero al cobrar en efectivo', '', true) + trow('Imprimir precuenta antes de cobrar', '', false) + trow('Carta para comensales (QR)', '', true))}${card('General', grid2(field('Moneda', 'Peso colombiano ($)'), field('Lista de precios por defecto', 'Salón'), field('Tamaño de letra', 'Mediano'), field('Zona horaria', 'Bogotá')))}</div>`),
    'adm-plan': simple('adm-plan', () => `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px">${[['Inicial', 'Caja, ventas y productos', ['1 caja', 'Ventas y reportes', 'Productos'], 0], ['Avanzado', 'Para restaurantes con salón', ['Mesas y comandas', 'Gastos y proveedores', 'Inventario'], 0], ['Pro', 'Control total', ['Turnos de caja', 'Recetas y costos', 'Finanzas'], 1], ['Clubify Total', 'Facturación + Fidelización + IA', ['Todo Pro', 'Tarjetas y sellos', 'Asistente IA'], 0]].map(([n, d, f, cur]) => `<div class="choice ${cur ? 'dark' : ''}" style="padding:22px;gap:12px"><h2 style="font-size:20px">${n}</h2><p>${d}</p><div class="val" style="font-size:20px;font-weight:800">Precio por definir</div><ul style="grid-template-columns:1fr">${f.map((x) => `<li>${x}</li>`).join('')}</ul>${cur ? '<span class="pill p-ok">Tu plan</span>' : '<button class="btn btn-sm">Cambiar</button>'}</div>`).join('')}</div>`),
  };

  window.EXTRA_PAGES = EXTRA_PAGES;
  window.UI = { tbl, stats, card, sw, trow, field, grid2, modal, tabbed, btnP, back };
  window.EXTRA_TITLES = EXTRA_TITLES;
})();
