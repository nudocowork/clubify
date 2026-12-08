// Empezar desde cero: asistente de alta de Clubify Facturación.
// Facturación no crea negocios, usuarios ni clientes: se enciende (a mano, solo en Colombia) sobre la misma
// cuenta de Clubify Fidelización. El negocio, el dueño, sus usuarios y sus clientes ya existen; el asistente
// solo completa lo que Facturación necesita. Lo que se llena aquí es el "perfil" del negocio (ver negocio.js).
(function () {
  const PASOS = [
    ['negocio', 'Tu negocio', 'Datos para facturar'],
    ['gerente', 'Tu cuenta', 'La misma de Fidelización'],
    ['equipo', 'Equipo', 'Administrador y meseros'],
    ['salon', 'Salones y mesas', 'Cómo es tu local'],
    ['carta', 'Carta', 'Categorías y productos'],
    ['caja', 'Caja y pagos', 'Medios de pago y propina'],
    ['dian', 'Facturación DIAN', 'Resolución y numeración'],
    ['listo', 'Revisar y activar', 'Todo listo para vender'],
  ];
  const MEDIOS = [['Efectivo', 'Efectivo'], ['Tarjeta', 'Tarjeta (datáfono)'], ['Nequi', 'Nequi'], ['Daviplata', 'Daviplata'], ['Transferencia', 'Transferencia']];
  const IMP = [['INC', 'INC 8%'], ['IVA', 'IVA 19%'], ['NA', 'Sin impuesto']];
  const BKEY = 'clubify2-alta-borrador';
  const CHK = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>';
  // La cuenta de Clubify Fidelización de este negocio.
  const F = () => window.cuentaFid(window.NEGOCIO_ID) || { cuenta: {}, usuarios: [], clientes: [] };
  const nuevo = () => {
    const f = F(), c = f.cuenta || {};
    return {
      paso: 0, nombre: f.nombre || '', razon: '', nit: '', ciudad: f.ciudad || '', dir: c.dir || '', tel: c.tel || '', tipo: 'Restaurante', servicios: false,
      gerente: { nombre: c.nombre || '', apellidos: c.apellidos || '', cel: c.cel || '', correo: c.correo || '', pin: '' },
      equipo: [],
      salones: [{ id: 's1', nombre: 'Salón principal', cuadradas: 4, redondas: 2, rect: 1 }],
      categorias: ['Bebidas', 'Comidas', 'Postres'], productos: [{ nombre: '', cat: 'Bebidas', precio: '', imp: 'INC' }],
      medios: ['Efectivo', 'Tarjeta', 'Nequi'], propina: 10, base: '',
      dian: { fe: false, prefijo: '', resol: '', desde: '1', hasta: '', vence: '' },
    };
  };
  let B;
  const cargar = () => { try { B = JSON.parse(localStorage.getItem(BKEY)) || nuevo(); } catch (e) { B = nuevo(); } };
  const guardar = () => { try { localStorage.setItem(BKEY, JSON.stringify(B)); } catch (e) { /* memoria */ } };
  const digitos = (v) => String(v || '').replace(/\D/g, '');
  const num = (v) => parseInt(digitos(v), 10) || 0;
  const esc = (t) => window.C.esc(String(t ?? ''));
  const ic = (n, s) => window.C.ic(n, s);

  // Lo que falta en cada paso para poder seguir.
  function faltas(k) {
    const f = [];
    const id = PASOS[k][0];
    if (id === 'gerente' && digitos(B.gerente.pin).length !== 4) f.push('un PIN de 4 números');
    if (id === 'equipo') {
      const llenos = B.equipo.filter((u) => u.nombre.trim());
      // Nadie se crea dos veces: si ya tiene usuario en Clubify, se agrega desde la lista.
      const ya = (F().usuarios || []).map((u) => u.nombre.trim().toLowerCase());
      llenos.filter((u) => !u.correo && ya.includes(u.nombre.trim().toLowerCase())).forEach((u) => f.push(`que agregues a ${u.nombre} desde la lista (ya tiene usuario)`));
      if (llenos.some((u) => `${B.gerente.nombre} ${B.gerente.apellidos}`.trim().toLowerCase() === u.nombre.trim().toLowerCase())) f.push('no repetir al gerente en el equipo');
      if (llenos.some((u) => digitos(u.pin).length !== 4)) f.push('un PIN de 4 números para cada persona');
      const pins = [B.gerente.pin, ...llenos.map((u) => u.pin)].map(digitos).filter((x) => x.length === 4);
      if (new Set(pins).size !== pins.length) f.push('PIN distintos (cada persona entra con el suyo)');
    }
    if (id === 'salon') {
      if (B.salones.some((s) => !s.nombre.trim())) f.push('el nombre de cada salón');
      if (!B.salones.reduce((a, s) => a + num(s.cuadradas) + num(s.redondas) + num(s.rect), 0)) f.push('al menos una mesa');
      if (B.salones.some((s) => num(s.cuadradas) + num(s.redondas) + num(s.rect) > 15)) f.push('máximo 15 mesas por salón (luego agregas más en Editar plano)');
    }
    if (id === 'carta') {
      const ps = B.productos.filter((p) => p.nombre.trim());
      if (ps.some((p) => !num(p.precio))) f.push('el precio de cada producto');
      const ns = ps.map((p) => p.nombre.trim().toLowerCase()); if (new Set(ns).size !== ns.length) f.push('nombres de producto sin repetir');
    }
    if (id === 'dian' && B.dian.fe) {
      if (!digitos(B.nit)) f.push('el NIT del negocio (paso 1)'); if (!B.dian.prefijo.trim()) f.push('el prefijo'); if (!digitos(B.dian.resol)) f.push('el número de resolución');
      if (!num(B.dian.hasta) || num(B.dian.hasta) <= num(B.dian.desde)) f.push('el rango de numeración (desde y hasta)'); if (!B.dian.vence) f.push('la fecha de vencimiento');
    }
    return f;
  }

  const campo = (lbl, path, val, extra = '') => `<div class="field"><label for="al-${path}">${lbl}</label><input class="input" id="al-${path}" data-b="${path}" value="${esc(val)}" ${extra}></div>`;

  function cuerpo(id) {
    if (id === 'negocio') return `<div class="al-fid">${CHK}<span>Es el mismo negocio de <b>Clubify Fidelización</b>: el nombre y la ciudad vienen de esa cuenta. Aquí solo se completan los datos para facturar.</span></div>
      <div class="al-g2">
        ${campo('Nombre del negocio', 'nombre', B.nombre, 'readonly')}
        ${campo('Razón social', 'razon', B.razon, 'placeholder="Ej. La Gloriosa S.A.S."')}
        ${campo('NIT', 'nit', B.nit, 'inputmode="numeric" placeholder="Sin dígito de verificación"')}
        ${campo('Ciudad', 'ciudad', B.ciudad, 'readonly')}
        ${campo('Dirección', 'dir', B.dir)}
        ${campo('Teléfono', 'tel', B.tel, 'inputmode="tel"')}
        <div class="field"><label for="al-tipo">Tipo de negocio</label><select class="input" id="al-tipo" data-b="tipo">${['Restaurante', 'Café', 'Bar', 'Panadería', 'Heladería', 'Cowork'].map((t) => `<option ${t === B.tipo ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      </div>
      <label class="al-check"><input type="checkbox" data-bc="servicios" ${B.servicios ? 'checked' : ''}> Cobro servicios por hora (oficinas, coworking). Llevan IVA 19% y no generan propina.</label>`;
    if (id === 'gerente') return `<p class="al-ayuda">En Facturación entras con la <b>misma cuenta</b> de Clubify Fidelización y quedas como gerente, con todos los permisos. No se crea otro usuario.</p>
      <div class="al-cuenta"><span class="al-av">${esc((B.gerente.nombre[0] || '') + (B.gerente.apellidos[0] || ''))}</span><span><b>${esc(`${B.gerente.nombre} ${B.gerente.apellidos}`)}</b><small>${esc(B.gerente.correo)} · ${esc(B.gerente.cel)}</small></span><span class="pill p-ok">Cuenta de Clubify</span></div>
      <div class="al-g2">${campo('PIN para la caja *', 'gerente.pin', B.gerente.pin, 'inputmode="numeric" maxlength="4" placeholder="4 números"')}</div>
      <p class="al-nota">El PIN sirve para cambiar de persona rápido en la caja y para autorizar lo que es solo del gerente.</p>`;
    if (id === 'equipo') {
      const ya = F().usuarios || [];
      return `<p class="al-ayuda">Cada persona entra con su PIN y ve solo lo que su rol permite. Puedes hacerlo después en Administración → Usuarios.</p>
      ${ya.length ? `<div class="field"><label>Ya tienen usuario en tu Clubify</label><div class="al-ya">${ya.map((u) => { const dentro = B.equipo.some((x) => x.correo === u.correo); return `<div class="al-ya-r"><span><b>${esc(u.nombre)}</b><small>${esc(u.correo)}</small></span>${dentro ? '<span class="pill p-ok">Agregado</span>' : `<span class="al-ya-b"><button class="btn btn-sm" data-ya="${esc(u.correo)}" data-rol="mesero">Agregar como mesero</button><button class="btn btn-sm btn-ghost" data-ya="${esc(u.correo)}" data-rol="admin">Como administrador</button></span>`}</div>`; }).join('')}</div><small class="muted">Se usa su mismo usuario: en Facturación solo se le da un rol y un PIN.</small></div>` : ''}
      ${B.equipo.length ? '' : '<p class="al-nota">Todavía no agregaste a nadie.</p>'}
      <div class="al-tabla" ${B.equipo.length ? '' : 'hidden'}><div class="al-th"><span>Nombre y apellido</span><span>Rol</span><span>PIN</span><span></span></div>
      ${B.equipo.map((u, i) => `<div class="al-tr"><input class="input" data-b="equipo.${i}.nombre" value="${esc(u.nombre)}" ${u.correo ? 'readonly title="Usuario que ya existe en tu Clubify"' : ''} placeholder="Ej. Laura Restrepo" aria-label="Nombre de la persona ${i + 1}">
        <select class="input" data-b="equipo.${i}.rol" aria-label="Rol de la persona ${i + 1}"><option value="admin" ${u.rol === 'admin' ? 'selected' : ''}>Administrador</option><option value="mesero" ${u.rol === 'mesero' ? 'selected' : ''}>Mesero</option></select>
        <input class="input" data-b="equipo.${i}.pin" value="${esc(u.pin)}" inputmode="numeric" maxlength="4" placeholder="4 números" aria-label="PIN de la persona ${i + 1}">
        <button class="al-x" data-quita="equipo.${i}" aria-label="Quitar persona ${i + 1}">${ic('x', 16)}</button></div>`).join('')}</div>
      <button class="btn btn-sm" data-agrega="equipo">${ic('plus', 15)} Agregar persona nueva</button>
      <p class="al-nota">Por defecto el mesero no crea productos ni ve el top de meseros. Eso se cambia en Roles y permisos.</p>`;
    }
    if (id === 'salon') {
      const total = B.salones.reduce((a, s) => a + num(s.cuadradas) + num(s.redondas) + num(s.rect), 0);
      let n = 0;
      return `<p class="al-ayuda">Cuántas mesas tiene cada espacio. Quedan en filas y luego el gerente las acomoda en <b>Editar plano</b>.</p>
      ${B.salones.map((s, i) => `<div class="al-salon"><div class="al-salon-h"><input class="input" data-b="salones.${i}.nombre" value="${esc(s.nombre)}" aria-label="Nombre del salón ${i + 1}" placeholder="Ej. Terraza">${B.salones.length > 1 ? `<button class="al-x" data-quita="salones.${i}" aria-label="Quitar salón">${ic('x', 16)}</button>` : ''}</div>
        <div class="al-mesas">${[['cuadradas', 'Cuadradas', 'square', '2 puestos'], ['redondas', 'Redondas', 'round', '4 puestos'], ['rect', 'Rectangulares', 'rect', '6 puestos']].map(([k, t, f, p]) => `<div class="al-mc"><span class="al-ico p-mesa v2 ocupada ${f}">${window.mesaTop({ forma: f, w: f === 'rect' ? 118 : 104, h: f === 'rect' ? 140 : f === 'round' ? 104 : 90 }, '')}</span><span><b>${t}</b><small>${p}</small></span>
          <span class="al-step"><button data-mas="salones.${i}.${k}" data-d="-1" aria-label="Menos mesas ${t.toLowerCase()}">−</button><b>${num(s[k])}</b><button data-mas="salones.${i}.${k}" data-d="1" aria-label="Más mesas ${t.toLowerCase()}">+</button></span></div>`).join('')}</div>
        <div class="al-prev" aria-hidden="true">${[...Array(num(s.cuadradas)).fill('square'), ...Array(num(s.redondas)).fill('round'), ...Array(num(s.rect)).fill('rect')].map((f) => `<span class="p-mesa v2 libre ${f}">${window.mesaTop({ forma: f, w: f === 'rect' ? 140 : 100, h: 100 }, `<b>${++n}</b>`)}</span>`).join('')}</div></div>`).join('')}
      <button class="btn btn-sm" data-agrega="salones">${ic('plus', 15)} Agregar salón</button><p class="al-nota">${total} ${total === 1 ? 'mesa' : 'mesas'} en total, numeradas en orden.</p>`;
    }
    if (id === 'carta') return `<p class="al-ayuda">Las categorías ordenan la carta. Escribe tus productos principales; el resto (recetas, inventario, fotos) se completa en Productos. Puedes saltar este paso.</p>
      <div class="field"><label>Categorías</label><div class="al-chips">${B.categorias.map((c, i) => `<span class="al-chip">${esc(c)}<button data-quita="categorias.${i}" aria-label="Quitar ${esc(c)}">${ic('x', 12)}</button></span>`).join('')}
        <input class="input al-chip-in" id="al-cat" placeholder="Nueva categoría + Enter" aria-label="Nueva categoría"></div></div>
      <div class="al-tabla al-prod"><div class="al-th"><span>Producto</span><span>Categoría</span><span>Precio con impuesto</span><span>Impuesto</span><span></span></div>
      ${B.productos.map((p, i) => `<div class="al-tr"><input class="input" data-b="productos.${i}.nombre" value="${esc(p.nombre)}" placeholder="Ej. Limonada de coco" aria-label="Producto ${i + 1}">
        <select class="input" data-b="productos.${i}.cat" aria-label="Categoría del producto ${i + 1}">${B.categorias.map((c) => `<option ${c === p.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <input class="input num" data-b="productos.${i}.precio" value="${esc(p.precio)}" inputmode="numeric" placeholder="$ 0" aria-label="Precio del producto ${i + 1}">
        <select class="input" data-b="productos.${i}.imp" aria-label="Impuesto del producto ${i + 1}">${IMP.map(([k, t]) => `<option value="${k}" ${k === p.imp ? 'selected' : ''}>${t}</option>`).join('')}</select>
        <button class="al-x" data-quita="productos.${i}" aria-label="Quitar producto ${i + 1}">${ic('x', 16)}</button></div>`).join('')}</div>
      <button class="btn btn-sm" data-agrega="productos">${ic('plus', 15)} Agregar producto</button>`;
    if (id === 'caja') return `<div class="field"><label>Medios de pago que recibes</label><div class="al-medios">${MEDIOS.map(([k, t]) => `<label class="al-check box"><input type="checkbox" data-medio="${k}" ${B.medios.includes(k) ? 'checked' : ''} ${k === 'Efectivo' ? 'disabled' : ''}> ${t}</label>`).join('')}</div></div>
      <div class="al-g2"><div class="field"><label>Propina sugerida</label><div class="seg2">${[0, 5, 10].map((x) => `<button class="${+B.propina === x ? 'on' : ''}" data-prop="${x}">${x}%</button>`).join('')}</div><small class="muted">Máximo 10%. Solo sobre productos, nunca sobre servicios.</small></div>
      ${campo('Base de la caja al abrir', 'base', B.base, 'inputmode="numeric" placeholder="$ 0"')}</div>
      <p class="al-nota">Hay una sola caja por negocio. Se abre y se cierra en cada turno con su arqueo.</p>`;
    if (id === 'dian') return `<div class="al-opc">
        <label class="al-radio ${!B.dian.fe ? 'on' : ''}"><input type="radio" name="al-fe" data-fe="0" ${!B.dian.fe ? 'checked' : ''}><span><b>Todavía no facturo electrónicamente</b><small>Vendes con tiquete normal y lo habilitas después en Administración → Factura electrónica DIAN.</small></span></label>
        <label class="al-radio ${B.dian.fe ? 'on' : ''}"><input type="radio" name="al-fe" data-fe="1" ${B.dian.fe ? 'checked' : ''}><span><b>Ya tengo resolución de la DIAN</b><small>La del documento equivalente POS electrónico (formulario 1876 en MUISCA).</small></span></label></div>
      ${B.dian.fe ? `<div class="al-g2">${campo('Prefijo *', 'dian.prefijo', B.dian.prefijo, 'placeholder="Ej. GLP" maxlength="4"')}${campo('Número de resolución *', 'dian.resol', B.dian.resol, 'inputmode="numeric"')}
        ${campo('Desde *', 'dian.desde', B.dian.desde, 'inputmode="numeric"')}${campo('Hasta *', 'dian.hasta', B.dian.hasta, 'inputmode="numeric"')}
        ${campo('Vence *', 'dian.vence', B.dian.vence, 'type="date"')}</div>
        <p class="al-nota">El primer documento sale con el número "Desde". Clubify crea tu cuenta con el proveedor tecnológico y descuenta de tus paquetes de documentos.</p>` : ''}`;
    // Resumen
    const ps = B.productos.filter((p) => p.nombre.trim()), eq = B.equipo.filter((u) => u.nombre.trim());
    const mesas = B.salones.reduce((a, s) => a + num(s.cuadradas) + num(s.redondas) + num(s.rect), 0);
    const fila = (t, v, k) => `<div class="al-res"><span>${t}</span><b>${v}</b>${k === null ? '<span></span>' : `<button class="btn btn-ghost btn-sm" data-ir="${k}">Cambiar</button>`}</div>`;
    return `<p class="al-ayuda">Así va a arrancar Facturación en <b>${esc(B.nombre)}</b>. Se activa sobre su misma cuenta de Clubify: no se crea otro negocio, ni otros usuarios, ni otros clientes. Sus ventas, su caja y su inventario de Facturación empiezan en cero.</p>
      ${fila('Negocio', `${esc(B.nombre)} · ${esc(B.ciudad)}${B.nit ? ` · NIT ${esc(B.nit)}` : ''}`, 0)}
      ${fila('Gerente', `${esc(`${B.gerente.nombre} ${B.gerente.apellidos}`)} (su misma cuenta)`, 1)}
      ${fila('Equipo', eq.length ? eq.map((u) => `${esc(u.nombre)} (${u.rol === 'admin' ? 'administrador' : 'mesero'})`).join(', ') : 'Sin personas todavía', 2)}
      ${fila('Clientes', `${(F().clientes || []).length} de Clubify Fidelización (los mismos, no se copian)`, null)}
      ${fila('Salones', `${B.salones.map((s) => esc(s.nombre)).join(', ')} · ${mesas} mesas`, 3)}
      ${fila('Carta', ps.length ? `${ps.length} productos en ${new Set(ps.map((p) => p.cat)).size} categorías` : 'Vacía (la llenas en Productos)', 4)}
      ${fila('Caja', `${B.medios.join(', ')} · propina ${B.propina}% · base ${window.C.cop(num(B.base))}`, 5)}
      ${fila('DIAN', B.dian.fe ? `POS electrónico ${esc(B.dian.prefijo)} ${esc(B.dian.desde)}–${esc(B.dian.hasta)}` : 'Sin habilitar todavía', 6)}
      <div class="al-cero">${['Ventas: 0', 'Caja: base ' + window.C.cop(num(B.base)), 'Inventario: vacío', 'Consecutivo de venta: 1']
        .map((t) => `<span>${CHK} ${t}</span>`).join('')}</div>`;
  }

  function view() {
    const { $app } = window.C;
    const f = F();
    // Solo se configura si el equipo de Clubify encendió Facturación a este negocio (y está en Colombia).
    if (!f.facturacion) {
      $app.innerHTML = `<div class="alta"><header class="al-top">${window.C.logoHTML()}<span class="sp"></span><a class="btn btn-ghost btn-sm" href="#/master">Master Admin</a></header>
        <main class="al-body" style="grid-template-columns:minmax(0,1fr);max-width:640px"><div class="al-card"><div class="al-h"><h1>Clubify Facturación no está activa</h1></div>
        <p class="al-ayuda">${f.pais && f.pais !== 'Colombia' ? `Por ahora Clubify Facturación solo está disponible en Colombia. ${esc(f.nombre)} está en ${esc(f.pais)}.` : `El equipo de Clubify todavía no la ha activado para ${esc(f.nombre || 'este negocio')}. Todo sigue funcionando en Clubify Fidelización.`}</p></div></main></div>`;
      return;
    }
    cargar();
    const k = Math.min(B.paso, PASOS.length - 1), [id, titulo] = PASOS[k], ult = k === PASOS.length - 1;
    $app.innerHTML = `<div class="alta">
      <header class="al-top">${window.C.logoHTML()}<span class="al-badge">Activar Clubify Facturación · ${esc(f.nombre)}</span><span class="sp"></span><a class="btn btn-ghost btn-sm" href="#/master">Master Admin</a></header>
      <div class="al-body">
        <nav class="al-pasos" aria-label="Pasos">${PASOS.map(([, t, s], i) => `<button class="al-paso ${i === k ? 'on' : ''} ${i < k ? 'ok' : ''}" data-ir="${i}" ${i > k ? 'disabled' : ''}><span class="al-n">${i < k ? CHK : i + 1}</span><span><b>${t}</b><small>${s}</small></span></button>`).join('')}</nav>
        <main class="al-main"><div class="al-card">
          <div class="al-h"><small>Paso ${k + 1} de ${PASOS.length}</small><h1>${titulo}</h1></div>
          <div class="al-c">${cuerpo(id)}</div>
          <div class="al-err" id="al-err" hidden></div>
          <div class="al-foot">${k ? '<button class="btn" id="al-atras">Atrás</button>' : ''}<span class="sp"></span>
            ${id === 'carta' || id === 'equipo' ? '<button class="btn btn-ghost" id="al-saltar">Lo hago después</button>' : ''}
            <button class="btn btn-primary" id="al-sig">${ult ? 'Activar Facturación' : 'Siguiente'}</button></div>
        </div></main></div></div>`;
    bind(k, id);
    // En celular la barra de pasos se desliza hasta el paso actual.
    const pa = document.querySelector('.al-pasos'), on = document.querySelector('.al-paso.on');
    if (pa && on && pa.scrollWidth > pa.clientWidth) pa.scrollLeft = on.offsetLeft - 16;
  }

  const setPath = (path, v) => { const ks = path.split('.'); let o = B; ks.slice(0, -1).forEach((x) => (o = o[x])); o[ks[ks.length - 1]] = v; };
  const getPath = (path) => path.split('.').reduce((o, x) => o[x], B);
  function bind(k, id) {
    const $ = (s) => document.querySelectorAll(s);
    const re = () => { guardar(); view(); };
    $('[data-b]').forEach((e) => {
      const ev = e.tagName === 'SELECT' ? 'change' : 'input';
      e.addEventListener(ev, () => { setPath(e.dataset.b, e.value); guardar(); if (e.tagName === 'SELECT' && /salones|categorias/.test(e.dataset.b)) re(); });
    });
    $('[data-bc]').forEach((e) => (e.onchange = () => { B[e.dataset.bc] = e.checked; guardar(); }));
    $('[data-quita]').forEach((e) => (e.onclick = () => { const p = e.dataset.quita.split('.'), arr = getPath(p.slice(0, -1).join('.')); arr.splice(+p[p.length - 1], 1); if (p[0] === 'categorias') B.productos.forEach((x) => { if (!B.categorias.includes(x.cat)) x.cat = B.categorias[0] || ''; }); re(); }));
    $('[data-agrega]').forEach((e) => (e.onclick = () => {
      const t = e.dataset.agrega;
      if (t === 'equipo') B.equipo.push({ nombre: '', rol: 'mesero', pin: '' });
      if (t === 'salones') B.salones.push({ id: `s${Date.now().toString(36)}`, nombre: '', cuadradas: 2, redondas: 0, rect: 0 });
      if (t === 'productos') B.productos.push({ nombre: '', cat: B.categorias[0] || '', precio: '', imp: 'INC' });
      re();
      const ins = document.querySelectorAll(`[data-b^="${t}."]`); const ult = [...ins].filter((x) => x.tagName === 'INPUT' && !x.readOnly).pop(); if (ult) ult.focus();
    }));
    $('[data-ya]').forEach((e) => (e.onclick = () => { const u = (F().usuarios || []).find((x) => x.correo === e.dataset.ya); if (u && !B.equipo.some((x) => x.correo === u.correo)) B.equipo.push({ nombre: u.nombre, correo: u.correo, rol: e.dataset.rol, pin: '' }); re(); }));
    $('[data-mas]').forEach((e) => (e.onclick = () => { const v = Math.max(0, Math.min(15, num(getPath(e.dataset.mas)) + +e.dataset.d)); setPath(e.dataset.mas, v); re(); }));
    $('[data-medio]').forEach((e) => (e.onchange = () => { const m = e.dataset.medio; B.medios = MEDIOS.map(([x]) => x).filter((x) => x === 'Efectivo' || (x === m ? e.checked : B.medios.includes(x))); guardar(); }));
    $('[data-prop]').forEach((e) => (e.onclick = () => { B.propina = +e.dataset.prop; re(); }));
    $('[data-fe]').forEach((e) => (e.onchange = () => { B.dian.fe = e.dataset.fe === '1'; re(); }));
    const cat = document.getElementById('al-cat');
    if (cat) cat.onkeydown = (ev) => { if (ev.key !== 'Enter') return; ev.preventDefault(); const t = cat.value.trim(); if (t && !B.categorias.some((c) => c.toLowerCase() === t.toLowerCase())) { B.categorias.push(t); re(); document.getElementById('al-cat').focus(); } };
    $('[data-ir]').forEach((e) => (e.onclick = () => { B.paso = +e.dataset.ir; re(); }));
    const at = document.getElementById('al-atras'); if (at) at.onclick = () => { B.paso = k - 1; re(); };
    const sa = document.getElementById('al-saltar'); if (sa) sa.onclick = () => { if (id === 'equipo') B.equipo = []; if (id === 'carta') B.productos = []; B.paso = k + 1; re(); };
    document.getElementById('al-sig').onclick = () => {
      const f = faltas(k), err = document.getElementById('al-err');
      if (f.length) { err.hidden = false; err.textContent = `Para seguir falta ${f.join(', ')}.`; return; }
      if (k < PASOS.length - 1) { B.paso = k + 1; re(); window.scrollTo(0, 0); return; }
      crear();
    };
  }

  function crear() {
    const perfil = {
      id: window.NEGOCIO_ID, nombre: B.nombre.trim(), razon: B.razon.trim(), nit: digitos(B.nit), ciudad: B.ciudad.trim(), dir: B.dir.trim(), tel: B.tel.trim(), tipo: B.tipo, servicios: !!B.servicios,
      gerente: { nombre: B.gerente.nombre.trim(), apellidos: B.gerente.apellidos.trim(), cel: B.gerente.cel.trim(), correo: B.gerente.correo.trim(), pin: digitos(B.gerente.pin) },
      equipo: B.equipo.filter((u) => u.nombre.trim()).map((u) => ({ nombre: u.nombre.trim(), correo: u.correo || '', rol: u.rol, pin: digitos(u.pin) })),
      salones: B.salones.map((s) => ({ id: s.id, nombre: s.nombre.trim(), cuadradas: num(s.cuadradas), redondas: num(s.redondas), rect: num(s.rect) })),
      categorias: B.categorias, productos: B.productos.filter((p) => p.nombre.trim()).map((p) => ({ nombre: p.nombre.trim(), cat: p.cat, precio: num(p.precio), imp: p.imp })),
      medios: B.medios, propina: +B.propina, base: num(B.base), dian: { ...B.dian, desde: num(B.dian.desde) || 1 }, creado: new Date().toISOString(),
    };
    // Lo que Facturación tenga guardado de antes se borra: arranca en cero (Fidelización no se toca).
    ['clubify2-inventario-v4', 'clubify2-roles-v7', 'clubify2-auto-v1', 'clubify2-guia-abierta', 'clubify2-fijados', 'clubify2-plegados', BKEY].forEach((x) => { try { localStorage.removeItem(x); } catch (e) { /* memoria */ } });
    try { localStorage.setItem('clubify2-perfil', JSON.stringify(perfil)); } catch (e) { /* memoria */ }
    window.irNegocio(perfil.id, '#/f/salon');
  }

  window.ALTA = { view, configurado: (id) => id === 'nudo' || !!window.lsRaw.get(`clubify2-${id}::perfil`) };
})();
