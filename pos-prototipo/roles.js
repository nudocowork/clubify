// Roles y permisos de Clubify Facturación.
// Regla del producto: CADA función tiene su permiso y el gerente lo activa o desactiva por rol en
// "Roles y permisos". Para conectar una función nueva basta con ponerle data-perm="clave" al botón:
// un observador lo bloquea solo (🔒) cuando el rol en sesión no lo tiene. Las pantallas se ocultan
// del menú según el permiso que las abre (PANTALLA). El gerente siempre tiene todo.
(function () {
  const KEY = 'clubify2-roles-v7';

  // [grupo, clave, texto]. "soloGerente" no se puede delegar.
  const PERMISOS = [
    ['Mesas', 'mesas.ver', 'Ver el salón y las mesas'],
    ['Mesas', 'mesas.abrir', 'Abrir mesas'],
    ['Mesas', 'mesas.tomar', 'Agregar productos a una mesa'],
    ['Mesas', 'mesas.cocina', 'Enviar pedidos a cocina'],
    ['Mesas', 'mesas.precuenta', 'Imprimir precuenta'],
    ['Mesas', 'mesas.dividir', 'Dividir cuentas'],
    ['Mesas', 'mesas.mover', 'Cambiar una cuenta de una mesa a otra'],
    ['Mesas', 'mesas.servicios', 'Agregar servicios por horas (oficinas, coworking)'],
    ['Mesas', 'mesas.cobrar', 'Cobrar y cerrar mesas'],
    ['Mesas', 'mesas.descuento', 'Aplicar descuentos y canjear premios'],
    ['Mesas', 'mesas.eliminar', 'Eliminar productos de una mesa (quedan tachados en el historial)', 'soloGerente'],
    ['Venta', 'cocina', 'Monitor de cocina'],
    ['Caja', 'caja.ver', 'Ver la caja'],
    ['Caja', 'caja.abrir', 'Abrir caja'],
    ['Caja', 'caja.movimientos', 'Registrar ingresos y egresos de caja'],
    ['Caja', 'caja.arqueo', 'Cuadrar caja (arqueo)'],
    ['Caja', 'caja.cierre', 'Hacer el cierre de caja'],
    ['Inventario', 'inv.ver', 'Ver el inventario'],
    ['Inventario', 'inv.crear', 'Crear productos, combos e ingredientes'],
    ['Inventario', 'inv.categorias', 'Crear, renombrar y eliminar categorías de productos'],
    ['Inventario', 'inv.entrada', 'Registrar entradas de mercancía'],
    ['Inventario', 'inv.produccion', 'Registrar producción'],
    ['Inventario', 'inv.editar', 'Editar productos y recetas'],
    ['Inventario', 'inv.ajustar', 'Ajustar existencias'],
    ['Inventario', 'inv.eliminar', 'Eliminar productos del inventario', 'soloGerente'],
    ['Ventas y reportes', 'ventas.ver', 'Ver ventas, propinas y descuentos'],
    ['Ventas y reportes', 'ventas.exportar', 'Exportar a Excel'],
    ['Ventas y reportes', 'ventas.topMeseros', 'Ver el top de ventas de los meseros'],
    ['Ventas y reportes', 'ventas.anular', 'Anular ventas cerradas (genera nota crédito)', 'soloGerente'],
    ['Ventas y reportes', 'reportes', 'Indicadores'],
    ['Ventas y reportes', 'asistente', 'Usar el asistente IA (botón flotante)'],
    ['Ventas y reportes', 'fe.ver', 'Factura electrónica: ver y emitir'],
    ['Ventas y reportes', 'fe.anular', 'Anular o corregir documentos DIAN'],
    ['Personas y dinero', 'clientes', 'Clientes, sellos y cuentas corrientes'],
    ['Personas y dinero', 'gastos', 'Gastos y proveedores'],
    ['Personas y dinero', 'finanzas', 'Finanzas'],
    ['Automatizaciones', 'avisos.ver', 'Ver avisos internos (campanita) y la sección de automatizaciones'],
    ['Automatizaciones', 'automatizaciones', 'Configurar avisos, horarios y números de WhatsApp'],
    ['Administración', 'admin.ver', 'Entrar a Administración (impresoras, DIAN, integraciones…)'],
    ['Administración', 'plano.editar', 'Editar el plano de mesas (agregar, quitar, mover y cambiar tamaños)', 'soloGerente'],
    ['Administración', 'usuarios', 'Crear usuarios y asignar roles', 'soloGerente'],
    ['Administración', 'roles', 'Activar y desactivar permisos', 'soloGerente'],
    ['Administración', 'plan', 'Cambiar el plan de Clubify', 'soloGerente'],
  ];
  // Permiso que abre cada pantalla del menú.
  const PANTALLA = {
    salon: 'mesas.ver', cocina: 'cocina',
    ventas: 'ventas.ver', caja: 'caja.ver', movimientos: 'caja.ver', facturas: 'fe.ver', propinas: 'ventas.ver', descuentos: 'ventas.ver',
    inventario: 'inv.ver', 'ficha-tecnica': 'inv.ver', productos: 'inv.ver', recetas: 'inv.ver', ingredientes: 'inv.ver', stock: 'inv.ver',
    clientes: 'clientes', ctacte: 'clientes', proveedores: 'gastos', gastos: 'gastos', finanzas: 'finanzas', 'top-meseros': 'ventas.topMeseros', indicadores: 'reportes',
    'adm-plan': 'plan', automatizaciones: 'avisos.ver',
  };
  const permDePantalla = (page) => PANTALLA[page] || (page === 'admin' || page.startsWith('adm-') ? 'admin.ver' : null);

  const COLORES = [['#1D4ED8', '#DBEAFE'], ['#C2410C', '#FFEDD5'], ['#7C3AED', '#EDE9FE'], ['#0E7490', '#CFFAFE'], ['#BE185D', '#FCE7F3'], ['#4D7C0F', '#ECFCCB']];
  // Lo que por defecto no ve el mesero (el gerente lo puede encender en Roles y permisos).
  // Agregar productos e inventario es del administrador y el gerente: el mesero no lo tiene por defecto.
  const NO_MESERO = { 'ventas.topMeseros': false, 'inv.crear': false, 'inv.entrada': false, 'inv.produccion': false };
  const todo = (v) => Object.fromEntries(PERMISOS.filter((p) => !p[3]).map((p) => [p[1], v]));
  function seed() {
    const P = window.PERFIL;
    // Negocio nuevo: el gerente, el administrador y los meseros que se crearon en su alta.
    const usuarios = P ? [{ id: 'u1', nombre: `${P.gerente.nombre} ${P.gerente.apellidos || ''}`.trim(), correo: P.gerente.correo || '', rol: 'gerente', pin: P.gerente.pin || '', activo: true },
      ...(P.equipo || []).map((u, i) => ({ id: `u${i + 2}`, nombre: u.nombre, correo: u.correo || '', rol: u.rol, pin: u.pin || '', activo: true }))] : null;
    return {
      sesion: 'u1',
      roles: [
        { id: 'gerente', nombre: 'Gerente', color: '#15803D', bg: '#DCFCE7', desc: 'El dueño. Tiene todos los permisos y es quien activa o desactiva los permisos de los demás roles.', fijo: true },
        { id: 'admin', nombre: 'Administrador', color: '#1D4ED8', bg: '#DBEAFE', desc: 'Maneja el día a día del negocio.' },
        { id: 'mesero', nombre: 'Mesero', color: '#C2410C', bg: '#FFEDD5', desc: 'Atiende el salón y las mesas.' },
      ],
      // Por defecto todos pueden hacer de todo; el gerente apaga lo que quiera. Eliminar productos
      // (de mesas e inventario) no se delega: es solo del gerente.
      permisos: { admin: todo(true), mesero: { ...todo(true), ...NO_MESERO } },
      usuarios: usuarios || [
        { id: 'u1', nombre: 'Jhon Arias', correo: 'gerente@nudocoffee.co', rol: 'gerente', pin: '1234', activo: true },
        { id: 'u2', nombre: 'Sofía Mejía', correo: 'sofia@nudocoffee.co', rol: 'admin', pin: '2222', activo: true },
        { id: 'u3', nombre: 'Laura Restrepo', correo: 'laura@nudocoffee.co', rol: 'mesero', pin: '3333', activo: true },
        { id: 'u4', nombre: 'Andrés Cárdenas', correo: 'andres@nudocoffee.co', rol: 'mesero', pin: '4444', activo: true },
        { id: 'u5', nombre: 'Camila Torres', correo: 'camila@nudocoffee.co', rol: 'mesero', pin: '5555', activo: true },
      ],
    };
  }
  let S;
  try { S = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch (e) { S = seed(); }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* queda en memoria */ } };
  // Permisos nuevos que no estaban guardados: se les pone el valor por defecto de cada rol.
  if (!S.mig2 && S.permisos.mesero) { ['inv.crear', 'inv.entrada', 'inv.produccion'].forEach((k) => (S.permisos.mesero[k] = false)); S.mig2 = true; save(); }
  Object.entries(S.permisos).forEach(([r, ps]) => PERMISOS.filter((p) => !p[3] && ps[p[1]] === undefined).forEach((p) => { ps[p[1]] = r === 'mesero' && p[1] in NO_MESERO ? NO_MESERO[p[1]] : true; }));
  // ?como=gerente (o admin, mesero) en el link entra directo con ese rol.
  const como = new URLSearchParams(location.search).get('como');
  if (como) { const u = S.usuarios.find((x) => x.rol === como && x.activo); if (u) { S.sesion = u.id; save(); } }

  const rol = (id) => S.roles.find((r) => r.id === id) || S.roles[0];
  const yo = () => S.usuarios.find((u) => u.id === S.sesion) || S.usuarios[0];
  const esGerente = () => yo().rol === 'gerente';
  const can = (perm) => {
    if (esGerente()) return true;
    const p = PERMISOS.find((x) => x[1] === perm);
    if (!p || p[3]) return false;
    return !!(S.permisos[yo().rol] || {})[perm];
  };
  const puedeVer = (page) => { const p = permDePantalla(page); return !p || can(p); };
  const inic = (n) => n.split(' ').map((x) => x[0]).slice(0, 2).join('').toUpperCase();
  const pill = (id) => { const r = rol(id); return `<span class="pill" style="background:${r.bg};color:${r.color}">${r.nombre}</span>`; };
  const textoPerm = (perm) => (PERMISOS.find((x) => x[1] === perm) || [, , perm])[2];

  // ---------- Bloqueo automático de cualquier botón con data-perm ----------
  function aplicar(root) {
    if (!root.querySelectorAll) return;
    const els = [...(root.matches && root.matches('[data-perm]') ? [root] : []), ...root.querySelectorAll('[data-perm]')];
    els.forEach((el) => {
      if (can(el.dataset.perm)) return;
      el.disabled = true;
      el.setAttribute('aria-disabled', 'true');
      el.classList.add('perm-off');
      el.title = `Desactivado para el rol ${rol(yo().rol).nombre}: "${textoPerm(el.dataset.perm)}". El gerente lo activa en Roles y permisos.`;
      if (!el.dataset.lock) { el.dataset.lock = '1'; el.insertAdjacentHTML('afterbegin', '<span class="perm-lock" aria-hidden="true">🔒</span>'); }
    });
  }
  new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => n.nodeType === 1 && aplicar(n)))).observe(document.body, { childList: true, subtree: true });
  // Un enlace bloqueado no navega.
  document.addEventListener('click', (e) => { const a = e.target.closest('a.perm-off'); if (a) { e.preventDefault(); window.C.toast(a.title); } }, true);

  // ---------- Modal ----------
  function modal(title, body, foot, onMount, wide) {
    const { $modal, ic } = window.C;
    $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:${wide ? 720 : 560}px" role="dialog" aria-modal="true" aria-labelledby="rl-t">
      <div class="modal-head"><h2 id="rl-t">${title}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
      <div class="inv-mbody">${body}</div><div class="modal-foot"><button class="btn" data-x>Cancelar</button>${foot}</div></div></div>`;
    const close = () => ($modal.innerHTML = '');
    $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = close));
    document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') close(); };
    onMount($modal, close);
  }

  // Acción sensible: si el rol no tiene el permiso, el gerente la autoriza con su PIN en ese equipo.
  function autorizar({ titulo, detalle, perm, body = '', boton = 'Confirmar', antes, peligro }, onOk) {
    const ok = can(perm);
    modal(titulo, `${detalle ? `<p style="margin:0">${detalle}</p>` : ''}${body}
      ${peligro ? '<div class="inv-alert bad"><b>Esta acción no se puede deshacer.</b></div>' : ''}${ok ? `<div class="inv-alert info">Lo haces como <b>${yo().nombre}</b> (${rol(yo().rol).nombre}).</div>`
        : `<div class="role-lock"><b>🔒 Tu rol no tiene este permiso: "${textoPerm(perm)}".</b><span>Estás como ${yo().nombre} (${rol(yo().rol).nombre}). Pídele al gerente que escriba su PIN para autorizarlo.</span>
          <div class="field"><label for="rl-pin">PIN del gerente</label><input class="input num" id="rl-pin" type="password" inputmode="numeric" maxlength="6" placeholder="••••" autocomplete="new-password"></div>
          <small class="muted">PIN de prueba del gerente: 1234</small></div>`}
      <div id="rl-err"></div>`, `<button class="btn btn-primary ${peligro ? 'btn-peligro' : ''}" id="rl-ok">${ok ? boton : 'Autorizar y ' + boton.toLowerCase()}</button>`, ($m, close) => {
      $m.querySelector('#rl-ok').onclick = () => {
        const errEl = $m.querySelector('#rl-err');
        if (antes) { const e = antes($m); if (e) return (errEl.innerHTML = `<div class="inv-alert bad">${e}</div>`); }
        let quien = yo();
        if (!ok) {
          const pin = $m.querySelector('#rl-pin').value.trim();
          quien = S.usuarios.find((u) => u.rol === 'gerente' && u.activo && u.pin === pin);
          if (!quien) return (errEl.innerHTML = '<div class="inv-alert bad">El PIN no corresponde a un gerente. No se hizo ningún cambio.</div>');
        }
        close(); onOk(quien);
      };
    });
  }

  // ---------- Selector "Probar como" (solo prototipo) ----------
  // Selector "Probar como" (opción A: tarjeta de cuenta). Avatar, nombre y rol; al abrir, las personas por rol.
  const selector = () => {
    const u = yo(), r = rol(u.rol);
    return `<div class="acct" title="Solo en el prototipo: cambia de persona para ver los permisos de cada rol">
      <button class="acct-btn" id="role-pick" aria-haspopup="menu" aria-expanded="false" aria-label="Probar como: ${u.nombre}, ${r.nombre}">
        <span class="acct-av" style="background:${r.color}">${inic(u.nombre)}</span>
        <span class="acct-n"><b>${u.nombre}</b><small>${r.nombre} · ${window.C ? window.C.D.negocio.nombre : ''}</small></span>
        <svg class="acct-chev" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>
      </button>
      <div class="acct-menu" id="acct-menu" role="menu" hidden>
        <div class="acct-cap">Probar como</div>
        ${S.roles.map((ro) => { const us = S.usuarios.filter((x) => x.activo && x.rol === ro.id); return us.length ? `<h6>${ro.nombre}</h6>${us.map((x) => `<button class="acct-i ${x.id === S.sesion ? 'on' : ''}" role="menuitemradio" aria-checked="${x.id === S.sesion}" data-acct="${x.id}"><span class="acct-av s" style="background:${ro.color}">${inic(x.nombre)}</span><span class="acct-n"><b>${x.nombre}</b><small>${ro.nombre}</small></span>${x.id === S.sesion ? '<span class="acct-ck">✓</span>' : ''}</button>`).join('')}` : ''; }).join('')}
        <div class="acct-foot">Ves la plataforma con los permisos de esa persona.</div>
      </div></div>`;
  };
  function bindSelector() {
    const b = document.getElementById('role-pick'), m = document.getElementById('acct-menu');
    if (b && m) {
      const abrir = (v) => { m.hidden = !v; b.setAttribute('aria-expanded', String(v)); if (v) (m.querySelector('.acct-i.on') || m.querySelector('.acct-i')).focus(); };
      b.onclick = (e) => { e.stopPropagation(); abrir(m.hidden); };
      m.querySelectorAll('[data-acct]').forEach((x) => (x.onclick = () => {
        abrir(false);
        if (x.dataset.acct === S.sesion) return;
        S.sesion = x.dataset.acct; save(); window.C.toast(`Ahora estás como ${yo().nombre} (${rol(yo().rol).nombre})`); volver();
      }));
      m.onkeydown = (e) => {
        const items = [...m.querySelectorAll('.acct-i')], k = items.indexOf(document.activeElement);
        if (e.key === 'ArrowDown') { e.preventDefault(); items[(k + 1) % items.length].focus(); }
        if (e.key === 'ArrowUp') { e.preventDefault(); items[(k - 1 + items.length) % items.length].focus(); }
        if (e.key === 'Escape') { abrir(false); b.focus(); }
      };
      document.addEventListener('click', (e) => { if (!e.target.closest('.acct')) abrir(false); });
    }
    aplicar(document.body);
  }
  const volver = () => { const page = location.hash.replace(/^#\/?f\//, ''); if (!puedeVer(page)) location.hash = '#/f/' + (['salon', 'cocina', 'inventario'].find(puedeVer) || 'salon'); else window.C.route(); };

  // ---------- Pantallas ----------
  function sinPermiso(page) {
    const p = permDePantalla(page);
    window.C.shell(page, `<div class="card placeholder"><div style="font-size:34px">🔒</div><h2>Esta pantalla está desactivada para tu rol</h2>
      <p>Estás como <b>${yo().nombre}</b> (${rol(yo().rol).nombre}). Falta el permiso "${textoPerm(p)}". El gerente lo puede activar en Roles y permisos.</p></div>`);
  }

  function usuarios() {
    const { shell, ic, $app } = window.C;
    const esG = can('usuarios');
    shell('adm-usuarios', `
      ${esG ? '' : `<div class="role-lock" style="margin-bottom:16px"><b>🔒 Solo el gerente crea usuarios y cambia roles.</b><span>Estás como ${yo().nombre} (${rol(yo().rol).nombre}). Puedes ver el equipo, pero no modificarlo.</span></div>`}
      <div class="card"><div class="table-wrap"><table class="t"><thead><tr><th>Usuario</th><th>Rol</th><th>Correo</th><th>PIN</th><th>Estado</th><th></th></tr></thead><tbody>
        ${S.usuarios.map((u) => `<tr><td><div class="who"><span class="av" style="background:${rol(u.rol).color}">${inic(u.nombre)}</span><b>${u.nombre}</b>${u.id === S.sesion ? ' <span class="pill p-mute">Tú</span>' : ''}</div></td><td>${pill(u.rol)}</td><td>${u.correo}</td><td class="num">••••</td>
          <td>${u.activo ? '<span class="pill p-ok"><span class="dot"></span>Activo</span>' : '<span class="pill p-mute">Inactivo</span>'}</td>
          <td class="r"><button class="btn btn-sm" data-ue="${u.id}" data-perm="usuarios">Editar</button></td></tr>`).join('')}
      </tbody></table></div></div>`,
      `<a class="btn" href="#/f/adm-roles" style="text-decoration:none">Roles y permisos</a><button class="btn btn-primary" id="u-new" data-perm="usuarios">${ic('plus', 16)} Nuevo usuario</button>`);
    if (!esG) return;
    document.getElementById('u-new').onclick = () => formUsuario();
    $app.querySelectorAll('[data-ue]').forEach((b) => (b.onclick = () => formUsuario(S.usuarios.find((u) => u.id === b.dataset.ue))));
  }

  function formUsuario(u) {
    const d = u ? { ...u } : { nombre: '', correo: '', rol: S.roles[S.roles.length - 1].id, activo: true };
    const draw = () => modal(u ? `Editar · ${u.nombre}` : 'Nuevo usuario', `
      <div class="inv-grid"><div class="field"><label for="u-n">Nombre</label><input class="input" id="u-n" value="${d.nombre}" placeholder="Ej.: Sebastián Ríos"></div>
      <div class="field"><label for="u-c">Correo</label><input class="input" id="u-c" value="${d.correo}" placeholder="nombre@negocio.co"></div></div>
      <div class="field"><label>Rol</label><div class="role-choose">${S.roles.map((r) => `<button type="button" class="${d.rol === r.id ? 'on' : ''}" data-r="${r.id}" style="--rc:${r.color}"><b>${r.nombre}</b><small>${r.id === 'gerente' ? 'Todos los permisos' : `${Object.values(S.permisos[r.id] || {}).filter(Boolean).length} de ${PERMISOS.filter((p) => !p[3]).length} permisos activos`}</small></button>`).join('')}</div></div>
      <div class="inv-grid"><div class="field"><label for="u-p">PIN de 4 dígitos ${u ? '(déjalo vacío para no cambiarlo)' : ''}</label><input class="input num" id="u-p" inputmode="numeric" maxlength="4" placeholder="••••" autocomplete="new-password"></div>
      ${u ? `<label class="inv-sc" style="align-self:end;padding-bottom:10px"><input type="checkbox" id="u-a" ${d.activo ? 'checked' : ''}> Usuario activo</label>` : ''}</div>
      <div id="u-err"></div>`, `<button class="btn btn-primary" id="u-ok">${u ? 'Guardar cambios' : 'Crear usuario'}</button>`, ($m, close) => {
        const keep = () => { d.nombre = $m.querySelector('#u-n').value.trim(); d.correo = $m.querySelector('#u-c').value.trim(); };
        $m.querySelectorAll('[data-r]').forEach((b) => (b.onclick = () => { keep(); d.rol = b.dataset.r; draw(); }));
        $m.querySelector('#u-ok').onclick = () => {
          keep();
          const pin = $m.querySelector('#u-p').value.trim(), activo = u ? $m.querySelector('#u-a').checked : true;
          const fail = (t) => ($m.querySelector('#u-err').innerHTML = `<div class="inv-alert bad">${t}</div>`);
          if (!d.nombre) return fail('Escribe el nombre.');
          if (!/^\S+@\S+\.\S+$/.test(d.correo)) return fail('Escribe un correo válido.');
          if (S.usuarios.some((x) => x.correo.toLowerCase() === d.correo.toLowerCase() && (!u || x.id !== u.id))) return fail('Ya hay un usuario con ese correo.');
          if ((!u || pin) && !/^\d{4}$/.test(pin)) return fail('El PIN debe tener 4 números.');
          if (pin && S.usuarios.some((x) => x.pin === pin && (!u || x.id !== u.id))) return fail('Ese PIN ya lo usa otra persona. Elige otro.');
          const otrosG = S.usuarios.filter((x) => x.rol === 'gerente' && x.activo && (!u || x.id !== u.id)).length;
          if (u && u.rol === 'gerente' && (d.rol !== 'gerente' || !activo) && otrosG === 0) return fail('Debe quedar al menos un gerente activo en el negocio.');
          if (u) Object.assign(u, { nombre: d.nombre, correo: d.correo, rol: d.rol, activo, ...(pin ? { pin } : {}) });
          else S.usuarios.push({ id: 'u' + Date.now().toString(36), nombre: d.nombre, correo: d.correo, rol: d.rol, pin, activo: true });
          save(); close(); usuarios();
          window.C.toast(u ? `${d.nombre}: cambios guardados` : `${d.nombre} creado como ${rol(d.rol).nombre}`);
        };
      }, true);
    draw();
  }

  // Matriz editable: el gerente activa o desactiva cada permiso para cada rol.
  let grupoAbierto = null;
  function rolesPage() {
    const { shell, ic, $app, toast } = window.C;
    const esG = can('roles');
    const delegables = PERMISOS.filter((p) => !p[3]);
    const grupos = [...new Set(PERMISOS.map((p) => p[0]))];
    const otros = S.roles.filter((r) => r.id !== 'gerente');
    shell('adm-roles', `
      ${esG ? '<div class="inv-alert info" style="margin-bottom:14px">Toca un interruptor para activar o desactivar ese permiso en ese rol. Los cambios aplican de inmediato a todos los usuarios con ese rol. El gerente siempre tiene todo.</div>'
        : `<div class="role-lock" style="margin-bottom:14px"><b>🔒 Solo el gerente activa y desactiva permisos.</b><span>Estás como ${yo().nombre} (${rol(yo().rol).nombre}).</span></div>`}
      <div class="role-cards">${S.roles.map((r) => { const n = r.id === 'gerente' ? delegables.length : delegables.filter((p) => (S.permisos[r.id] || {})[p[1]]).length; const us = S.usuarios.filter((u) => u.rol === r.id && u.activo).length;
        return `<div class="card role-card" style="border-top:4px solid ${r.color}"><div class="card-body"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px">${pill(r.id)}<span class="muted">${us} ${us === 1 ? 'usuario' : 'usuarios'}</span></div>
          <div class="bar-track" style="margin:12px 0 6px"><div class="bar-fill" style="width:${(n / delegables.length) * 100}%"></div></div><div class="muted" style="font-size:12px">${n} de ${delegables.length} permisos activos</div>
          ${r.id !== 'gerente' && esG ? `<div style="display:flex;gap:6px;margin-top:10px;flex-wrap:wrap"><button class="btn btn-sm" data-all="${r.id}:1">Activar todo</button><button class="btn btn-sm" data-all="${r.id}:0">Desactivar todo</button></div>` : ''}</div></div>`; }).join('')}</div>
      <div class="card" style="margin-top:16px"><div class="table-wrap"><table class="t role-matrix"><thead><tr><th>Permiso</th>${S.roles.map((r) => `<th style="text-align:center">${r.nombre}</th>`).join('')}</tr></thead><tbody>
      ${grupos.map((g) => `<tr><td colspan="${S.roles.length + 1}" class="role-grp">${g}</td></tr>${PERMISOS.filter((p) => p[0] === g).map(([, k, t, solo]) => `<tr><td>${t}${solo ? ' <span class="pill p-mute">Solo gerente</span>' : ''}</td>
        ${S.roles.map((r) => r.id === 'gerente' ? '<td style="text-align:center"><span class="pill p-ok">✓</span></td>' : solo ? '<td style="text-align:center"><span class="muted">—</span></td>'
          : `<td style="text-align:center"><button class="sw ${(S.permisos[r.id] || {})[k] ? 'on' : ''}" data-tg="${r.id}|${k}" ${esG ? '' : 'disabled'} aria-label="${t} para ${r.nombre}" aria-pressed="${!!(S.permisos[r.id] || {})[k]}"></button></td>`).join('')}</tr>`).join('')}`).join('')}
      </tbody></table></div></div>`,
      `${window.UI.back}<a class="btn" href="#/f/adm-usuarios" style="text-decoration:none">Usuarios</a><button class="btn btn-primary" id="rl-new" data-perm="roles">${ic('plus', 16)} Nuevo rol</button>`);
    if (!esG) return;
    $app.querySelectorAll('[data-tg]').forEach((b) => (b.onclick = () => {
      const [r, k] = b.dataset.tg.split('|');
      S.permisos[r] = S.permisos[r] || {};
      S.permisos[r][k] = !S.permisos[r][k]; save();
      b.classList.toggle('on', S.permisos[r][k]); b.setAttribute('aria-pressed', S.permisos[r][k]);
      toast(`${rol(r).nombre}: "${textoPerm(k)}" ${S.permisos[r][k] ? 'activado' : 'desactivado'}`);
    }));
    $app.querySelectorAll('[data-all]').forEach((b) => (b.onclick = () => { const [r, v] = b.dataset.all.split(':'); S.permisos[r] = todo(v === '1'); save(); rolesPage(); toast(`${rol(r).nombre}: ${v === '1' ? 'todos los permisos activados' : 'todos los permisos desactivados'}`); }));
    document.getElementById('rl-new').onclick = () => modal('Nuevo rol', `
      <div class="field"><label for="nr-n">Nombre del rol</label><input class="input" id="nr-n" placeholder="Ej.: Cajero, Cocinero, Domiciliario"></div>
      <div class="field"><label for="nr-c">Empieza con los permisos de</label><select class="select" id="nr-c">${otros.map((r) => `<option value="${r.id}">${r.nombre}</option>`).join('')}<option value="__todo">Todos activados</option><option value="__nada">Ninguno (los activas uno por uno)</option></select></div>
      <div id="nr-err"></div>`, '<button class="btn btn-primary" id="nr-ok">Crear rol</button>', ($m, close) => {
        $m.querySelector('#nr-ok').onclick = () => {
          const n = $m.querySelector('#nr-n').value.trim(), base = $m.querySelector('#nr-c').value;
          if (!n) return ($m.querySelector('#nr-err').innerHTML = '<div class="inv-alert bad">Escribe el nombre del rol.</div>');
          if (S.roles.some((r) => r.nombre.toLowerCase() === n.toLowerCase())) return ($m.querySelector('#nr-err').innerHTML = '<div class="inv-alert bad">Ya existe un rol con ese nombre.</div>');
          const id = 'r' + Date.now().toString(36), [color, bg] = COLORES[S.roles.length % COLORES.length];
          S.roles.push({ id, nombre: n, color, bg, desc: '' });
          S.permisos[id] = base === '__todo' ? todo(true) : base === '__nada' ? todo(false) : { ...S.permisos[base] };
          save(); close(); rolesPage(); toast(`Rol ${n} creado. Ajusta sus permisos en la tabla.`);
        };
      });
  }

  window.ROL = { yo, can, puedeVer, autorizar, selector, bindSelector, sinPermiso, rol, pill, inic, aplicar, ROLES: new Proxy({}, { get: (_, id) => rol(id) }) };
  window.EXTRA_PAGES['adm-usuarios'] = usuarios;
  window.EXTRA_PAGES['adm-roles'] = rolesPage;
  window.EXTRA_TITLES['adm-usuarios'] = ['Usuarios', 'Administración'];
  window.EXTRA_TITLES['adm-roles'] = ['Roles y permisos', 'Administración'];
})();
