// Clubify 2.0 — prototipo visual. Todo es de mentira: no hay backend, solo pantallas navegables.
(function () {
  const D = window.DATA;
  const $app = document.getElementById('app');
  const $modal = document.getElementById('modal-root');
  const $toast = document.getElementById('toast');

  const cop = (v) => '$ ' + Math.round(v).toLocaleString('es-CO');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // Tiempo de mesa: minutos con ′ hasta 59; desde una hora, horas:minutos (60 → 1:00, 90 → 1:30).
  const dur = (m) => (m < 60 ? `${m}′` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`);
  const initials = (n) => n.split(' ').map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  const avColors = ['#10B981', '#F97316', '#7C3AED', '#22C55E', '#A855F7', '#3B82F6', '#EC4899'];
  const avColor = (n) => avColors[[...n].reduce((a, c) => a + c.charCodeAt(0), 0) % avColors.length];

  // ---------- Íconos (trazos simples, 18px) ----------
  const P = {
    grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    download: 'M12 4v11M7 10l5 5 5-5M5 20h14', filter: 'M3 5h18l-7 8v6l-4 2v-8z', table2: 'M3 5h18v14H3zM3 10h18M3 15h18M9 5v14M15 5v14',
    table: 'M3 10h18M6 10v9M18 10v9M5 6h14l2 4H3z',
    counter: 'M3 9h18v3H3zM5 12v8M19 12v8M8 5h8v4H8z',
    bike: 'M5 18a3 3 0 100-6 3 3 0 000 6zM19 18a3 3 0 100-6 3 3 0 000 6zM5 15l4-7h5l3 7M12 8l2-3h3',
    receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3',
    cash: 'M3 7h18v10H3zM12 15a3 3 0 100-6 3 3 0 000 6zM6 10v.01M18 14v.01',
    heart: 'M12 20s-7-4.5-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.5-7 10-7 10z',
    tag: 'M3 12V4h8l10 10-8 8zM7.5 7.5v.01',
    doc: 'M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6',
    box: 'M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10',
    layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
    users: 'M9 11a4 4 0 100-8 4 4 0 000 8zM2 21c0-4 3-6 7-6s7 2 7 6M17 11a3 3 0 100-6M22 21c0-3-2-5-5-5.5',
    wallet: 'M3 7h16a2 2 0 012 2v9a2 2 0 01-2 2H3zM3 7l12-4v4M16 13.5v.01',
    truck: 'M3 6h11v10H3zM14 10h4l3 3v3h-7M7 19a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z',
    chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    bank: 'M3 10l9-6 9 6M5 10v8M9 10v8M15 10v8M19 10v8M3 20h18',
    chef: 'M7 14a4 4 0 01-1-7.9A5 5 0 0116 5a4 4 0 011 8v7H7zM7 17h10',
    gear: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-2.9 1.2V21a2 2 0 01-4 0v-.1a1.7 1.7 0 00-2.9-1.2l-.1.1a2 2 0 11-2.8-2.8l.1-.1A1.7 1.7 0 003 15H3a2 2 0 010-4h.1a1.7 1.7 0 001.2-2.9l-.1-.1a2 2 0 112.8-2.8l.1.1A1.7 1.7 0 009 4.1V3a2 2 0 014 0v.1a1.7 1.7 0 002.9 1.2l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 001.2 2.9H21a2 2 0 010 4h-.1a1.7 1.7 0 00-1.5 1z',
    search: 'M11 18a7 7 0 100-14 7 7 0 000 14zM21 21l-4.3-4.3',
    plus: 'M12 5v14M5 12h14',
    trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
    x: 'M6 6l12 12M18 6L6 18',
    eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 100-6 3 3 0 000 6z',
    arrow: 'M5 12h14M13 6l6 6-6 6',
    star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
    card: 'M3 6h18v12H3zM3 10h18M7 15h4',
    phone: 'M8 3h8v18H8zM11 18h2',
    clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2',
    bell: 'M6 16V11a6 6 0 0112 0v5l2 2H4zM10 21h4',
    send: 'M4 12l16-8-6 16-3-7z',
    print: 'M7 8V3h10v5M7 17H4v-7h16v7h-3M7 14h10v7H7z',
    logout: 'M15 4h4v16h-4M10 16l4-4-4-4M14 12H4',
  };
  const ic = (name, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${P[name]}"/></svg>`;

  const logoMark = (size = 34) => `<svg width="${size}" height="${size}" viewBox="0 0 280 280" aria-hidden="true"><defs><linearGradient id="lg${size}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4FE83F"/><stop offset="1" stop-color="#00B23A"/></linearGradient></defs><rect width="280" height="280" rx="62" fill="url(#lg${size})"/><path d="M190 87a85 85 0 1 0 0 106" fill="none" stroke="#fff" stroke-width="34" stroke-linecap="round"/></svg>`;
  const logo = (dark = false) => `<div style="display:flex;align-items:center;gap:10px">${logoMark(38)}<span style="font-weight:800;font-size:26px;letter-spacing:-.02em;color:${dark ? '#fff' : 'var(--ink)'}">Clubify</span></div>`;

  function toast(msg) {
    $toast.textContent = msg;
    $toast.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => ($toast.hidden = true), 2600);
  }

  const pillFor = (estado) => {
    const map = {
      Cerrada: 'p-ok', Abierta: 'p-info', Eliminada: 'p-bad', Pagando: 'p-warn',
      Activo: 'p-ok', Inactivo: 'p-mute', Pagado: 'p-ok', 'A pagar': 'p-warn',
      OK: 'p-ok', Bajo: 'p-bad', Aceptada: 'p-ok', 'En validación': 'p-warn', 'Con notificación': 'p-warn', Rechazada: 'p-bad', Validado: 'p-ok', 'En contingencia': 'p-info',
      Fiel: 'p-ok', Habitual: 'p-info', Nuevo: 'p-violet', Dormido: 'p-mute',
      'En preparación': 'p-warn', Listo: 'p-ok', Entregado: 'p-mute',
    };
    return `<span class="pill ${map[estado] || 'p-mute'}"><span class="dot"></span>${esc(estado)}</span>`;
  };

  // ======================= LOGIN =======================
  function viewLogin() {
    $app.innerHTML = `
      <div class="login">
        <section class="login-left">
          <form class="login-card" id="login-form">
            <div class="login-card-head">${logo()}</div>
            <div class="login-card-body">
              <div class="field"><label for="u">Usuario</label><input class="input" id="u" value="admin@nudocoffee" autocomplete="username"></div>
              <div class="field"><label for="p">Contraseña</label>
                <div class="pwd"><input class="input" id="p" type="password" value="••••••••••" autocomplete="current-password"><button type="button" aria-label="Ver contraseña">${ic('eye')}</button></div>
              </div>
              <button class="btn btn-primary btn-block" type="submit">Ingresar</button>
            </div>
          </form>
          <div class="login-links">
            ¿No puedes ingresar? <a href="#/login">Recuperar contraseña</a><br>
            ¿Nuevo en Clubify? <a href="#/login">Crea tu cuenta</a>
          </div>
        </section>
        <section class="login-right" aria-label="Novedades de Clubify">
          <span class="badge-new">${ic('star', 14)} Nuevo · <b>Clubify Facturación</b></span>
          <h2 class="hero-title">Cobra, factura<br><span>y fideliza</span></h2>
          <p class="hero-sub">Cada venta en tu caja suma <u>sellos</u> en la tarjeta de tu cliente. Todo en una sola plataforma.</p>
          <div class="mock-stage">
            <div class="mock mock-ticket">
              <span class="mock-tag">+1 sello ☕</span>
              <h5>Mesa 4 · Salón principal</h5>
              <div class="mock-row"><span>2× Cappuccino grande</span><span class="num">$ 23.000</span></div>
              <div class="mock-row"><span>1× Croissant de jamón</span><span class="num">$ 14.900</span></div>
              <div class="mock-row"><span>1× Torta de zanahoria</span><span class="num">$ 13.800</span></div>
              <div class="mock-pts"><span>Tarjeta de Martina</span><span>☕ 10 de 10</span></div>
              <div class="mock-fe"><span>Factura electrónica DIAN</span><span>✓ Aceptada</span></div>
            </div>
            <div class="mock mock-sales">
              <div class="muted" style="font-size:11px">Ventas de hoy</div>
              <div class="big num">$ 4.402.900</div>
              <div style="color:var(--ok);font-weight:600;font-size:11px">● 18% más que el martes pasado</div>
              <svg viewBox="0 0 150 40" style="margin-top:8px;width:100%"><path d="M0 34 L20 30 L40 32 L60 24 L80 26 L100 16 L120 14 L150 4" fill="none" stroke="#22C55E" stroke-width="2.5"/><path d="M0 34 L20 30 L40 32 L60 24 L80 26 L100 16 L120 14 L150 4 L150 40 L0 40Z" fill="#22C55E" opacity=".12"/></svg>
            </div>
            <div class="mock mock-back">
              <div style="display:flex;gap:10px;align-items:center"><span class="av">M</span><div><b>¡Martina volvió!</b><div class="muted" style="font-size:11px">Visita 14 · cliente fiel</div></div></div>
              <div class="mock-pts" style="margin-top:10px"><span>Ganó un cappuccino gratis</span><span>✓</span></div>
            </div>
          </div>
          <p class="hero-foot">Actívalo en <b>Fidelización › Tarjetas</b></p>
        </section>
      </div>`;
    document.getElementById('login-form').addEventListener('submit', (e) => { e.preventDefault(); location.hash = '#/inicio'; });
  }

  // ======================= SELECTOR =======================
  function viewInicio() {
    const n = D.negocio;
    $app.innerHTML = `
      <header class="topbar-simple">
        ${logo()}
        <div class="biz"><div class="biz-av">N</div><div><b>${n.nombre}</b><small>${n.sede} · ${n.usuario}</small></div>
          <a class="btn btn-ghost btn-sm" href="#/login" aria-label="Salir">${ic('logout')}</a></div>
      </header>
      <main class="chooser">
        <h1>Hola, Jhon. ¿Qué quieres abrir?</h1>
        <p>Las dos herramientas comparten tus clientes: cada cobro en Facturación suma un sello en la tarjeta del cliente.</p>
        <div class="choices">
          <a class="choice" href="#/fidelizacion" style="text-decoration:none">
            <div class="choice-ico">${ic('heart', 28)}</div>
            <h2><small>Clubify</small>Fidelización</h2>
            <p>Tarjetas en Apple y Google Wallet, sellos, premios y mensajes para que tus clientes vuelvan.</p>
            <ul><li>Tarjetas de fidelización</li><li>Sellos y premios</li><li>Notificaciones push</li><li>Reseñas de Google</li><li>Menú digital y QR</li><li>Automatizaciones</li></ul>
            <div class="choice-go"><span>1.284 clientes con tarjeta</span>${ic('arrow')}</div>
          </a>
          <a class="choice dark" href="#/f/salon" style="text-decoration:none">
            <div class="choice-ico">${ic('receipt', 28)}</div>
            <h2><small>Clubify · Nuevo</small>Facturación</h2>
            <p>El punto de venta de tu negocio: mesas, caja, inventario y factura electrónica DIAN.</p>
            <ul><li>Mesas y comandas</li><li>Caja y arqueos</li><li>Factura electrónica</li><li>Productos e inventario</li><li>Monitor de cocina</li><li>Reportes y finanzas</li></ul>
            <div class="choice-go"><span>Caja principal abierta</span>${ic('arrow')}</div>
          </a>
        </div>
        <p class="muted" style="margin-top:28px;text-align:center">Equipo de Clubify: <a href="#/master" style="color:var(--brand-700);font-weight:600">entrar al Master Admin</a></p>
      </main>
      <span class="proto-tag">PROTOTIPO VISUAL</span>`;
  }

  function viewFidelizacion() {
    $app.innerHTML = `
      <header class="topbar-simple">${logo()}<a class="btn" href="#/inicio">Volver al inicio</a></header>
      <div class="placeholder">
        <div class="choice-ico" style="margin:0 auto">${ic('heart', 28)}</div>
        <h2>Clubify Fidelización</h2>
        <p>Aquí entra el panel de fidelización que ya tiene Clubify: tarjetas, clientes, sellos, push y automatizaciones.<br>Lo rediseñamos con este mismo estilo cuando termines de aprobar Facturación.</p>
        <p style="margin-top:20px"><a class="btn btn-dark" href="#/f/salon">Ir a Clubify Facturación</a></p>
      </div>
      <span class="proto-tag">PROTOTIPO VISUAL</span>`;
  }

  // ======================= FACTURACIÓN: SHELL =======================
  // Orden de secciones tomado del manual de Fudo; los nombres van en el lenguaje de Clubify.
  const NAV = [
    { s: 'Restaurante', items: [['salon', 'Salón y mesas', 'table']] },
    { s: 'Ventas', items: [['ventas', 'Ventas', 'receipt'], ['top-meseros', 'Top de meseros', 'star'], ['caja', 'Caja y arqueos', 'cash'], ['movimientos', 'Movimientos de caja', 'layers'], ['facturas', 'Factura electrónica', 'doc'], ['propinas', 'Propinas', 'heart'], ['descuentos', 'Descuentos', 'tag']] },
    { s: 'Productos', items: [['inventario', 'Inventario', 'box'], ['ficha-tecnica', 'Ficha técnica', 'doc']] },
    { s: 'Personas', items: [['clientes', 'Clientes', 'users'], ['ctacte', 'Cuentas corrientes', 'card'], ['proveedores', 'Proveedores', 'truck']] },
    { s: 'Dinero', items: [['gastos', 'Gastos', 'wallet'], ['finanzas', 'Finanzas', 'bank'], ['indicadores', 'Indicadores', 'chart']] },
    { s: 'Operación', items: [['cocina', 'Monitor de cocina', 'chef'], ['automatizaciones', 'Automatizaciones', 'bell'], ['admin', 'Administración', 'gear']] },
  ];
  const TITLES = Object.assign(Object.fromEntries(NAV.flatMap((g) => g.items.map((i) => [i[0], [i[1], g.s]]))), window.EXTRA_TITLES || {});

  // Preferencias del menú lateral (por persona en este navegador).
  const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* sin almacenamiento */ } };
  const sideFijados = () => lsGet('clubify2-fijados', ['salon', 'caja', 'inventario']);
  const sidePlegados = () => lsGet('clubify2-plegados', []);
  function bindSide() {
    const pb = document.getElementById('sx-prod-btn'), pm = document.getElementById('sx-prod-menu');
    if (pb && pm) {
      const abrir = (v) => { pm.hidden = !v; pb.setAttribute('aria-expanded', String(v)); pb.closest('.side').classList.toggle('sx-open', v); };
      pb.onclick = (e) => { e.stopPropagation(); abrir(pm.hidden); };
      pm.onkeydown = (e) => { if (e.key === 'Escape') { abrir(false); pb.focus(); } };
      pm.querySelectorAll('a').forEach((a) => (a.onclick = () => abrir(false)));
      document.addEventListener('click', (e) => { if (!e.target.closest('.sx-prod')) abrir(false); });
    }
    const q = document.getElementById('sx-q');
    if (!q) return;
    const filtrar = () => {
      const t = q.value.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      let hay = 0;
      $app.querySelectorAll('.sx-g').forEach((g) => {
        if (g.classList.contains('sx-fij')) { g.hidden = !!t; return; }
        let n = 0;
        g.querySelectorAll('.sx-row').forEach((r) => { const ok = !t || r.dataset.q.normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(t); r.hidden = !ok; if (ok) n++; });
        g.hidden = !n; hay += n;
        if (t) g.querySelector('.sx-items').hidden = false;
      });
      $app.querySelector('.sx-none').hidden = !t || hay > 0;
    };
    q.oninput = filtrar;
    q.onkeydown = (e) => {
      if (e.key === 'Enter') { const a = $app.querySelector('.sx-g:not(.sx-fij):not([hidden]) .sx-row:not([hidden]) a'); if (a) { location.hash = a.getAttribute('href'); q.blur(); } }
      if (e.key === 'Escape') { q.value = ''; filtrar(); q.blur(); }
    };
    $app.querySelectorAll('[data-fold]').forEach((b) => (b.onclick = () => {
      const k = b.dataset.fold, p = sidePlegados(), abierto = !p.includes(k);
      lsSet('clubify2-plegados', abierto ? [...p, k] : p.filter((x) => x !== k));
      b.setAttribute('aria-expanded', String(!abierto)); b.nextElementSibling.hidden = abierto;
    }));
    $app.querySelectorAll('[data-pin]').forEach((b) => (b.onclick = (e) => {
      e.preventDefault(); e.stopPropagation();
      const id = b.dataset.pin, f = sideFijados(), ya = f.includes(id);
      lsSet('clubify2-fijados', ya ? f.filter((x) => x !== id) : [...f, id]);
      toast(ya ? 'Quitado de fijados' : 'Fijado arriba en el menú'); route();
    }));
  }
  if (!window.__sxCtrlK) {
    window.__sxCtrlK = true;
    document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { const q = document.getElementById('sx-q'); if (q) { e.preventDefault(); q.focus(); q.select(); } } });
  }

  const VTABS = [['ventas', 'Historial'], ['movimientos', 'Movimientos de caja'], ['caja', 'Arqueos de caja'], ['propinas', 'Propinas'], ['descuentos', 'Descuentos']];
  const ventasTabs = (page) => `<nav class="vt-bar" aria-label="Ventas">${VTABS.filter(([id]) => window.ROL.puedeVer(id)).map(([id, t]) => `<a href="#/f/${id}" class="${id === page ? 'on' : ''}">${t}${id === 'caja' ? `<span class="vt-pill ${D.arqueo.cerrada ? 'cerr' : ''}">${D.arqueo.cerrada ? 'Cerrado' : 'Abierto'}</span>` : ''}</a>`).join('')}</nav>`;
  function shell(page, body, actions = '') {
    if (VTABS.some(([id]) => id === page)) body = ventasTabs(page) + body;
    const [title, section] = TITLES[page] || ['', ''];
    const R = window.ROL, u = R.yo();
    // Menú lateral (opción 3, estilo Linear/Slack): buscador con Ctrl K, páginas fijadas con ★ y grupos plegables.
    // Menú lateral = opción 5 (como Teams/Toast): riel angosto con el nombre de cada sección bajo su ícono;
    // al pasar el cursor (o con el teclado) se abre el menú con las páginas de esa sección.
    const grupos = NAV.map((g) => ({ ...g, items: g.items.filter(([id]) => R.puedeVer(id)) })).filter((g) => g.items.length);
    const esOn = (id) => id === page || (id === 'admin' && page.startsWith('adm-'));
    const ICON_SEC = { Restaurante: 'table', Ventas: 'receipt', Productos: 'box', Personas: 'users', Dinero: 'bank', 'Operación': 'gear' };
    // El número del salón son las mesas ocupadas en este momento.
    const ocupadas = D.mesas.filter((m) => m.estado === 'ocupada').length;
    const cuenta = (it) => (it[0] === 'salon' ? ocupadas : it[3] || 0);
    const nav = grupos.map((g) => {
      const on = g.items.some(([id]) => esOn(id)), total = g.items.reduce((a, it) => a + cuenta(it), 0);
      return `<div class="rx-sec"><a class="rx-btn ${on ? 'on' : ''}" href="#/f/${g.items[0][0]}" aria-haspopup="true" ${on ? 'aria-current="true"' : ''}>${total ? `<span class="rx-b">${total}</span>` : ''}${ic(ICON_SEC[g.s] || 'grid', 22)}<span>${g.s}</span></a>
        <div class="rx-fly" role="menu" aria-label="${g.s}"><h6>${g.s}</h6>${g.items.map((it) => [...it.slice(0, 3), cuenta(it)]).map(([id, label, icon, count]) => `<a role="menuitem" class="${esOn(id) ? 'on' : ''}" href="#/f/${id}">${ic(icon, 16)}<span>${label}</span>${count ? `<em>${count}</em>` : ''}${id === 'automatizaciones' && !window.AUTO.activo() ? '<em class="warn">No contratado</em>' : ''}</a>`).join('')}</div></div>`;
    }).join('');
    $app.innerHTML = `
      <div class="shell shell-rx">
        <aside class="rx" aria-label="Menú principal">
          <div class="rx-sec rx-logo"><a class="rx-btn" href="#/f/salon" title="Clubify Facturación · cambiar de producto" aria-haspopup="true">${logoMark(34)}</a>
            <div class="rx-fly" role="menu" aria-label="Cambiar de producto"><h6>${esc(D.negocio.nombre)}</h6>
              <a role="menuitem" href="#/fidelizacion">${ic('heart', 16)}<span>Clubify Fidelización</span></a>
              <a role="menuitem" class="on" href="#/f/salon">${ic('cash', 16)}<span>Clubify Facturación</span></a></div></div>
          ${nav}
        </aside>
        <div class="main">
          <header class="top">
            <div><div class="crumb">${section} <span class="proto-mini">Prototipo visual</span></div><h1>${title}</h1></div>
            <div class="spacer"></div>
            <label class="search">${ic('search', 16)}<input placeholder="Buscar mesa, producto o cliente" aria-label="Buscar"><kbd>Ctrl K</kbd></label>
            <a class="cash-pill" href="#/f/caja" style="text-decoration:none" title="Caja principal abierta"><span class="dot"></span>Caja <span class="cp-l">principal </span>abierta</a>
            ${actions}
            ${window.AUTO.campana()}
            ${R.selector()}
          </header>
          <main class="content">${body}</main>
        </div>
      </div>`;
    bindSide();
    // Celular y tablet vertical: el riel pasa a ser una barra abajo; tocar una sección abre sus páginas.
    $app.querySelectorAll('.rx-sec > .rx-btn').forEach((b) => (b.onclick = (e) => {
      if (!window.matchMedia('(max-width: 900px)').matches) return;
      e.preventDefault();
      const sec = b.parentElement, abierta = sec.classList.contains('open');
      $app.querySelectorAll('.rx-sec.open').forEach((x) => x.classList.remove('open'));
      if (!abierta) sec.classList.add('open');
    }));
    $app.querySelectorAll('.rx-fly a').forEach((a) => (a.onclick = () => $app.querySelectorAll('.rx-sec.open').forEach((x) => x.classList.remove('open'))));
    R.bindSelector();
    window.AUTO.bindCampana();
    if (window.IA) window.IA.pintar();
  }

  // ---------- Salón ----------
  // amarillo/rojo: límites del semáforo de tiempo en minutos. yo: mesero con sesión abierta.
  const state = { enMesa: false, cat: 'Café', busca: '', salon: 'principal', mesa: 4, amarillo: 30, rojo: 60, vista: 'todas', yo: 'Laura', cajon: false, tip: 10, fe: true, canje: true, metodo: 'Efectivo' };
  // Negocio nuevo: arranca en su primer salón, su primera mesa y su primer medio de pago.
  if (window.PERFIL) Object.assign(state, { salon: (D.salones[0] || {}).id, mesa: (D.mesas[0] || {}).n, cat: (D.carta[0] || [''])[0], tip: D.propinaSugerida, metodo: D.medios[0] });

  // ---------- Pedidos, montos y registro de ventas ----------
  // Cada mesa tiene su pedido en D.pedidos. Todos los montos se calculan de ahí; nada es fijo.
  const ped = (n = state.mesa) => D.pedidos[n] || (D.pedidos[n] = { cliente: null, items: [] });
  const vivos = (n) => {
    // El descuento de la mesa entra como una línea negativa calculada (por % o valor fijo).
    const P = ped(n), its = P.items.filter((i) => !i.eliminado && i.q > 0), d = P.descuento;
    if (!d || !its.length) return its;
    const base = its.reduce((a, i) => a + i.q * i.precio, 0), v = d.tipo === '%' ? Math.round((base * d.valor) / 100) : Math.min(d.valor, base);
    return v > 0 ? [...its, { q: 1, nombre: d.tipo === '%' ? `Descuento ${d.valor}%` : 'Descuento', precio: -v, descuento: true }] : its;
  };
  const mesaTotal = (n) => vivos(n).reduce((a, i) => a + i.q * i.precio, 0);
  // Lo que falta por cobrar (si la cuenta se está pagando en partes iguales, descuenta lo ya cobrado).
  const falta = (n) => mesaTotal(n) - (ped(n).partes ? ped(n).partes.cobrado : 0);
  // Cada mesa abierta tiene su número de venta desde que se abre (misma serie que las ventas cobradas).
  const ventaIdDe = (n) => { const P = ped(n); if (!P.ventaId) P.ventaId = D.consecutivos.venta++; return P.ventaId; };
  const clienteDe = (n = state.mesa) => (ped(n).cliente ? D.clientes.find((c) => c.nombre === ped(n).cliente) : null);
  // Precio de un producto: el del inventario si lo maneja; si no, la lista de precios de la carta.
  const precioDe = (nombre) => (window.INV && window.INV.precio(nombre)) || D.precios[nombre] || 0;

  // Cuenta doble (opción del sistema): servicios por hora sin propina y productos con propina.
  const dobleCuenta = () => !!D.config.serviciosYProductos;
  const esServicio = (i) => dobleCuenta() && i.clase === 'servicio';
  function orderTotals(n = state.mesa) {
    // Lo eliminado queda en la mesa como historial, pero no suma ni se cobra.
    const items = vivos(n), sub = mesaTotal(n);
    const subS = items.filter(esServicio).reduce((a, i) => a + i.q * i.precio, 0);
    return { items, sub, subS, subP: sub - subS, imp: window.TICKETS.impuestos(items) };
  }

  // Registra una venta cobrada: lista de ventas, caja (según el medio) e inventario.
  const MEDIO_CAJA = { Efectivo: 'Efectivo', Tarjeta: 'Tarjeta (datáfono)', Nequi: 'Nequi', Daviplata: 'Daviplata', Transferencia: 'Transferencia', Mixto: 'Tarjeta (datáfono)' };
  function registrarVenta({ id: idMesa = null, tipo, mesa, mesero, cliente, medio, total, fe, lineas, propina = 0, pagos = null, propinaMedios = null, personas = 1, minutos = 0, html = '', doc = '', descuento = 0, items = null, creadaPor = '' }) {
    const id = idMesa || D.consecutivos.venta++;
    D.ventas.unshift({ id, hora: new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' }), tipo, mesa: mesa ? `Mesa ${mesa}` : '—', mesero, cliente: cliente || '—', pago: medio, total, propina, estado: 'Cerrada', fe });
    // Cada medio de pago suma en su línea de la caja (pago mixto incluido).
    (pagos || [{ medio, monto: total }]).forEach((x) => { const k = MEDIO_CAJA[x.medio] || 'Efectivo'; D.arqueo.ventas[k] = (D.arqueo.ventas[k] || 0) + x.monto; });
    const ahora = new Date();
    Object.assign(D.ventas[0], { cierre: ahora.getTime(), inicio: ahora.getTime() - (minutos || 0) * 60000, personas, html, doc, descuento, items: items || null, creadaPor: creadaPor || mesero, cerradaPor: window.ROL.yo().nombre });
    if (pagos) D.ventas[0].pagos = pagos;
    if (propinaMedios) D.ventas[0].propinaMedios = propinaMedios;
    const avisos = window.INV && lineas ? window.INV.descontar(lineas) : [];
    return { id, avisos };
  }


  let numerosListos = false;
  const numerarAbiertas = () => { if (numerosListos) return; numerosListos = true; D.mesas.filter((m) => m.estado === 'ocupada').sort((a, b) => b.min - a.min).forEach((m) => ventaIdDe(m.n)); };
  function viewSalon() {
    numerarAbiertas();
    const yoU = window.ROL.yo(); state.yo = yoU.nombre.split(' ')[0];
    if (yoU.rol !== 'mesero') state.vista = 'todas';
    if (!D.salones.some((z) => z.id === state.salon)) state.salon = D.salones[0].id;
    const mesas = D.mesas.filter((m) => m.salon === state.salon);
    // Si la mesa elegida ya no existe (el gerente cambió el plano), se elige otra del espacio.
    if (!D.mesas.some((m) => m.n === state.mesa)) { state.mesa = (mesas[0] || D.mesas[0] || {}).n; state.enMesa = false; }
    const sel = D.mesas.find((m) => m.n === state.mesa);
    const tabs = D.salones.map((s) => `<button class="${s.id === state.salon ? 'on' : ''}" data-salon="${s.id}">${s.nombre}</button>`).join('');
    const semaforo = (min) => (min >= state.rojo ? 'rojo' : min >= state.amarillo ? 'amarillo' : 'verde');
    const tiles = mesas.map((m) => {
      const ajena = state.vista === 'mias' && m.mesero && m.mesero !== state.yo;
      // Todas las mesas ocupadas se ven iguales; lo único con color es el reloj (semáforo de tiempo).
      const cls = m.estado === 'libre' ? 'libre' : ajena ? 'ajena' : 'ocupada';
      const w = m.mesero && D.meseros[m.mesero];
      const label = m.estado === 'libre' ? 'Libre' : ajena ? `De ${m.mesero}` : `${m.personas} pers`;
      return `<button class="p-mesa v2 ${m.forma} ${cls} ${m.n === state.mesa ? 'sel' : ''}" data-mesa="${m.n}" style="left:${m.x / 7.2}%;top:${m.y / 4.6}%;width:${m.w / 7.2}%;height:${m.h / 4.6}%" aria-label="Mesa ${m.n}, ${label}">
        ${w ? `<span class="p-badge" style="background:${w[1]}" title="${m.mesero}">${w[0]}</span>` : ''}
        ${m.min && !ajena ? `<span class="p-reloj ${semaforo(m.min)}">${ic('clock', 11)}${dur(m.min)}</span>` : ''}
        ${m.cuenta && !ajena ? `<span class="p-cuenta" title="Pidió la cuenta">$</span>` : ''}
        ${window.mesaTop(m, `<b>${m.n}</b><span class="p-lbl">${label}</span>${m.estado === 'ocupada' && !ajena ? `<span class="p-amt num">${cop(falta(m.n))}</span>` : ''}`)}
      </button>`;
    }).join('');
    const muros = (D.muros[state.salon] || []).map(([t, x, y, w, h, k]) => `<div class="p-muro ${k}" style="left:${x / 7.2}%;top:${y / 4.6}%;width:${w / 7.2}%;height:${h / 4.6}%">${k === 'win' ? '' : t}</div>`).join('');
    const cocinaTxt = { 'sin-enviar': ['Hay productos sin enviar', 'p-bad'], enviado: ['Enviado, esperando', 'p-warn'], despachado: ['Cocina despachó todo', 'p-ok'] };

    // ADICIONAR (como Fudo): buscador de productos y servicios en el panel de la mesa, botón + con la carta completa.
    const adicionar = () => {
      const inv = window.INV ? window.INV.catalogo() : [];
      const todos = [...new Set([...D.carta.flatMap(([, l]) => l), ...inv.map((p) => p.nombre)])].filter((n) => !(window.INV && window.INV.inactivo(n)));
      const q = state.busca.trim().toLowerCase();
      const agotado = (n) => { const iv = inv.find((p) => p.nombre === n); return iv && iv.agotado; };
      const btnP = (n) => `<button class="add-res" data-add="${esc(n)}" data-perm="mesas.tomar" ${agotado(n) ? 'disabled' : ''}><span>${esc(n)}${agotado(n) ? ' <small class="bad">Agotado</small>' : ''}</span><b class="num">${cop(precioDe(n))}</b></button>`;
      const btnS = (x, k) => `<button class="add-res" data-svc="${k}" data-perm="mesas.servicios"><span>${esc(x.nombre)} <small>por horas</small></span><b class="num">${cop(x.precio)}</b></button>`;
      let lista;
      if (q) {
        const prods = todos.filter((n) => n.toLowerCase().includes(q)).slice(0, 6);
        const svcs = dobleCuenta() ? D.servicios.map((x, k) => [x, k]).filter(([x]) => x.nombre.toLowerCase().includes(q)) : [];
        lista = prods.length || svcs.length ? `<div class="add-list">${svcs.map(([x, k]) => btnS(x, k)).join('')}${prods.map(btnP).join('')}</div>` : `<p class="muted add-none">No hay productos con "${esc(state.busca)}". Toca + para ver la carta.</p>`;
      } else {
        lista = ''; // sin botones de sugerencias: se busca o se abre la carta con +
      }
      return `<div class="add-box"><div class="add-h">Adicionar</div>
        <div class="add-bar"><button class="add-plus" id="add-plus" data-perm="mesas.tomar" aria-label="Ver la carta completa" title="Ver la carta completa">${ic('plus', 18)}</button><input class="input" id="add-q" value="${esc(state.busca)}" placeholder="Buscar producto..." autocomplete="off" aria-label="Buscar producto para agregar"></div>
        ${lista}</div>`;
    };

    let panel;
    if (!mesas.length) {
      panel = `<aside class="order ${state.cajon ? 'open' : ''}"><div class="order-empty">${ic('table', 30)}<b>Este espacio no tiene mesas</b>${window.ROL.can('plano.editar') ? 'Agrégalas en Editar plano.' : 'El gerente las agrega en Editar plano.'}</div></aside>`;
    } else if (sel && sel.estado === 'ocupada') {
      const c = clienteDe(), P = ped();
      const { sub, imp } = orderTotals();
      panel = `
        <aside class="order ${state.cajon ? 'open' : ''}">
          <div class="order-head">
            <h3 class="mesa-bar">Mesa ${sel.n}<span style="display:flex;gap:8px;align-items:center"><span class="mesa-venta">Venta ${ventaIdDe(sel.n)}</span>${sel.cuenta ? pillFor('Pagando') : ''}<button class="btn btn-ghost btn-sm order-close" data-close aria-label="Cerrar">${ic('x')}</button></span></h3>
            <div class="mesa-info"><b>${sel.personas} ${sel.personas === 1 ? 'persona' : 'personas'}</b>, ${esc(sel.mesero || 'sin mesero')}, <span class="mesa-t ${semaforo(sel.min)}">hace ${sel.min < 60 ? sel.min + ' min' : dur(sel.min)}</span> · <span class="muted">${cocinaTxt[sel.cocina] ? cocinaTxt[sel.cocina][0] : ''}</span>${P.etiqueta ? ` <span class="pill p-info">${esc(P.etiqueta)}</span>` : ''}</div>
            ${P.comentario ? `<div class="mesa-com">${esc(P.comentario)}</div>` : ''}
            <div class="mesa-cli">${c ? `<span class="av">${initials(c.nombre)}</span><b>${esc(c.nombre)}</b>${c.fe ? '<span class="pill p-info">FE</span>' : ''}<button class="btn btn-sm btn-ghost" data-cli-set>Cambiar</button>` : `<span class="av sin">?</span><span class="muted">Sin nombre</span><button class="btn btn-sm btn-ghost" data-cli-set>Asignar cliente</button>`}</div>
          </div>
          ${adicionar()}
          <div class="order-scroll">
          <div class="order-items">
            ${P.movida ? `<div class="mv-hist">⇄ ${P.movida[P.movida.length - 1]}</div>` : ''}
            ${P.items.length ? '' : '<p class="muted" style="margin:14px 0">La mesa no tiene productos. Búscalos arriba o toca + para ver la carta.</p>'}
            ${(() => {
              const conK = P.items.map((i, k) => [i, k]);
              const bloque = (lista) => lista.map(([i, k]) => i.eliminado
              ? `<div class="item item-x item-gone"><span class="q">${esServicio(i) ? `${String(i.q).replace(".", ",")}h` : i.q}</span><div><div class="nm">${i.nombre}</div><div class="gone-by">Eliminado por ${i.eliminado.por} · ${i.eliminado.hora}${i.eliminado.motivo ? ' · ' + i.eliminado.motivo : ''}</div></div><b class="num">${cop(i.q * i.precio)}</b><span></span></div>`
              : `<div class="item item-x ${i.pendiente ? 'pend' : ''}"><span class="q">${esServicio(i) ? `${String(i.q).replace(".", ",")}h` : i.q}</span><div><div class="nm">${i.nombre}</div>${i.premio ? `<div class="mod premio-tag">🎁 Premio Clubify · ${i.premio}</div>` : i.mod ? `<div class="mod">${i.mod}</div>` : ''}</div><b class="num">${cop(i.q * i.precio)}</b><button class="item-del" data-del="${k}" data-perm="mesas.eliminar" title="Eliminar de la mesa" aria-label="Eliminar ${i.nombre}">${ic('trash', 15)}</button></div>`).join('');
              const dLinea = vivos(sel.n).find((i) => i.descuento);
              const dHTML = dLinea ? `<div class="item item-x item-desc"><span class="q">%</span><div><div class="nm">${dLinea.nombre}</div>${P.descuento.motivo ? `<div class="mod">${esc(P.descuento.motivo)}</div>` : ''}</div><b class="num">− ${cop(-dLinea.precio)}</b><button class="item-del" id="desc-del" data-perm="mesas.descuento" aria-label="Quitar descuento">${ic('x', 15)}</button></div>` : '';
              if (!dobleCuenta()) return bloque(conK) + dHTML;
              const sv = conK.filter(([i]) => esServicio(i)), pr = conK.filter(([i]) => !esServicio(i));
              // Sin servicios en la mesa: lista simple, sin secciones (como Fudo).
              if (!sv.length) return bloque(pr) + dHTML;
              return `<div class="sec-h"><b>Servicios</b><span class="pill p-mute">Sin propina</span></div>${sv.length ? bloque(sv) : '<p class="muted sec-empty">Sin servicios. Búscalos arriba (ej.: Oficina, Sala).</p>'}
                <div class="sec-h"><b>Productos</b><span class="pill p-mute">Con propina</span></div>${pr.length ? bloque(pr) : '<p class="muted sec-empty">Sin productos.</p>'}${dHTML}`;
            })()}
          </div>
          <div class="order-foot fudo">
            ${P.pagos ? P.pagos.map((x) => `<div class="row pagado"><span>✓ Cobrado · ${esc(x.desc)} · ${x.medio}</span><span class="num">${cop(x.monto)}</span></div>`).join('') : ''}
            <div class="tot-bar"><span>${P.partes ? `Falta (${P.partes.n - P.partes.pagadas} de ${P.partes.n})` : P.pagos ? 'Falta:' : 'Total:'}</span><b class="num">${cop(P.partes ? sub - P.partes.cobrado : sub)}</b></div>
            <div class="acts acts-fudo"><button class="btn" id="desc" data-perm="mesas.descuento">% ${P.descuento ? 'Cambiar descuento' : 'Aplicar descuento'}</button><button class="btn btn-dark" id="pay" data-perm="mesas.cobrar">Cerrar mesa ${sel.n}</button></div>
            <div class="mini-acts"><button id="send-kitchen" data-perm="mesas.cocina" title="Enviar a cocina">${ic('send', 15)}<span>Cocina</span></button><button id="precuenta" data-perm="mesas.precuenta" title="Precuenta">${ic('print', 15)}<span>Precuenta</span></button><button id="scan" class="${P.tarjeta ? 'on' : ''}" data-perm="mesas.descuento" title="Sellos: escanear la tarjeta Clubify">${ic('card', 15)}<span>${P.tarjeta ? '✓ Sellos' : 'Sellos'}</span></button></div>
          </div>
          </div>
        </aside>`;
    } else {
      // Mesa libre: formulario de apertura igual al de Fudo (personas, etiqueta, cliente, mesero, comentario).
      const f = state.abrir && state.abrir.n === (sel && sel.n) ? state.abrir : (state.abrir = { n: sel && sel.n, pers: '', etiqueta: '', mesero: yoU.rol === 'mesero' ? state.yo : '', comentario: '' });
      panel = `<aside class="order ${state.cajon ? 'open' : ''}"><div class="open-head">Mesa ${sel ? sel.n : ''}<button class="btn btn-ghost btn-sm order-close" data-close aria-label="Cerrar">${ic('x')}</button></div>
        <div class="open-form">
          <label for="pers">Personas <i>*</i></label><div class="open-step"><button class="btn btn-ghost" data-pers="-1" aria-label="Una persona menos">−</button><input class="input num" id="pers" inputmode="numeric" value="${f.pers}" autocomplete="off"><button class="btn btn-ghost" data-pers="1" aria-label="Una persona más">+</button></div>
          <label for="op-et">Etiqueta de venta</label><select class="select" id="op-et"><option value=""></option>${D.etiquetas.map((e) => `<option ${e === f.etiqueta ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select>
          <label>Cliente</label><button class="open-cli" data-cli-open>${state.abrirCli ? `<b>${esc(state.abrirCli.nombre)}</b>${state.abrirCli.fe ? '<span class="pill p-info">Factura electrónica</span>' : ''}` : '<span class="muted">Buscar o crear cliente</span>'}</button>
          <label for="op-me">Mesero</label><select class="select" id="op-me"><option value=""></option>${Object.keys(D.meseros).map((m) => `<option ${m === f.mesero ? 'selected' : ''}>${m}</option>`).join('')}</select>
          <label for="op-co">Comentario</label><textarea class="input" id="op-co" rows="3">${esc(f.comentario)}</textarea>
        </div>
        <div class="open-foot"><button class="btn btn-primary" id="op-ok" data-open="${sel ? sel.n : ''}" data-perm="mesas.abrir" ${+f.pers > 0 ? '' : 'disabled'}>Abrir mesa</button></div></aside>`;
    }

    const ocup = D.mesas.filter((m) => m.estado === 'ocupada');
    // Dentro de una mesa ocupada, la izquierda muestra la carta para agregar productos.
    const enMesa = false; // el plano queda fijo; todo lo de la mesa va en el panel derecho
    const carta = () => {
      const inv = window.INV ? window.INV.catalogo() : [];
      const cats = [...D.carta.map(([c]) => c)];
      inv.forEach((p) => { if (!D.carta.some(([, l]) => l.includes(p.nombre)) && !cats.includes(p.cat)) cats.push(p.cat); });
      if (dobleCuenta()) cats.unshift('Servicios');
      if (!cats.includes(state.cat)) state.cat = cats[0];
      const q = (state.buscaC || '').trim().toLowerCase();
      const deCat = (c) => [...(D.carta.find(([x]) => x === c) || [, []])[1], ...inv.filter((p) => p.cat === c && !D.carta.some(([, l]) => l.includes(p.nombre))).map((p) => p.nombre)].filter((n) => !(window.INV && window.INV.inactivo(n)));
      const nombres = q ? [...new Set([...D.carta.flatMap(([, l]) => l), ...inv.map((p) => p.nombre)])].filter((n) => n.toLowerCase().includes(q)) : state.cat === 'Servicios' ? [] : deCat(state.cat);
      const tile = (n) => { const iv = inv.find((p) => p.nombre === n); return `<button class="cat-item ${iv && iv.agotado ? 'off' : ''}" data-add="${esc(n)}" data-perm="mesas.tomar" ${iv && iv.agotado ? 'disabled' : ''}><b>${esc(n)}</b><span class="num">${cop(precioDe(n))}</span>${iv && iv.etiqueta ? `<small class="${iv.agotado ? 'bad' : ''}">${iv.etiqueta}</small>` : ''}</button>`; };
      const servicios = D.servicios.map((x, k) => `<button class="cat-item svc" data-svc="${k}" data-perm="mesas.servicios"><b>${esc(x.nombre)}</b><span class="num">${cop(x.precio)}</span><small>Por horas · sin propina</small></button>`).join('');
      return `<section class="floor cat-wrap">
        <div class="toolbar" style="margin-bottom:12px"><div class="tabs cat-tabs">${cats.map((c) => `<button class="${!q && c === state.cat ? 'on' : ''}" data-cat="${c}">${c}</button>`).join('')}</div><div class="spacer"></div>
          <label class="search" style="display:flex;background:var(--surface)">${ic('search', 16)}<input id="cat-q" value="${esc(state.buscaC || '')}" placeholder="Buscar producto" aria-label="Buscar producto"></label></div>
        <div class="cat-grid">${!q && state.cat === 'Servicios' ? servicios : nombres.length ? nombres.map(tile).join('') : `<p class="muted">No hay productos con "${esc(state.buscaC || '')}".</p>`}</div>
      </section>`;
    };
    shell('salon', `
      <div class="salon salon2 ${enMesa ? 'en-mesa' : ''}">
      <div class="salon-izq">
      <div class="toolbar salon-tb">
        ${enMesa ? `<button class="btn" data-volver>← Volver al salón</button><b class="mesa-tit">Mesa ${sel.n}${clienteDe() ? ' · ' + clienteDe().nombre : ''}</b>` : `<div class="tabs">${tabs}</div>
        <div class="tabs"><button class="${state.vista === 'todas' ? 'on' : ''}" data-vista="todas">Todas las mesas</button>${yoU.rol === 'mesero' ? `<button class="${state.vista === 'mias' ? 'on' : ''}" data-vista="mias">Mis mesas (${state.yo})</button>` : ''}</div>${window.ROL.can('plano.editar') ? '<a class="btn btn-sm" href="#/f/adm-mesas" style="text-decoration:none">Editar plano</a>' : ''}`}
        <div class="spacer"></div>
        ${enMesa ? '' : `<div class="p-leg" aria-label="Leyenda del plano">
          <span><i class="lg-oc"></i>Ocupada</span><span><i class="lg-li"></i>Libre</span>${yoU.rol === 'mesero' ? '<span><i class="lg-aj"></i>De otro mesero</span>' : ''}
          <span class="lg-sep" aria-hidden="true"></span>
          <span title="Reloj: semáforo de tiempo"><em class="lg-dot verde"></em>&lt; ${dur(state.amarillo)}</span><span><em class="lg-dot amarillo"></em>${dur(state.amarillo)}</span><span><em class="lg-dot rojo"></em>${dur(state.rojo)}</span>
        </div>`}
      </div>
        ${enMesa ? carta() : `<section class="floor p-floor-wrap">
          <div class="p-floor">${muros}${tiles}</div>
        </section>`}
      </div>
        ${panel}
      </div>`);

    $app.querySelectorAll('[data-salon]').forEach((b) => b.onclick = () => { state.salon = b.dataset.salon; const pm = D.mesas.find((m) => m.salon === state.salon); if (pm) state.mesa = pm.n; viewSalon(); });
    $app.querySelectorAll('[data-close]').forEach((b) => b.onclick = () => { state.cajon = false; viewSalon(); });
    $app.querySelectorAll('[data-vista]').forEach((b) => b.onclick = () => { state.vista = b.dataset.vista; viewSalon(); });
    $app.querySelectorAll('[data-thr]').forEach((s) => s.onchange = () => { state[s.dataset.thr] = +s.value; viewSalon(); });
    $app.querySelectorAll('[data-mesa]').forEach((b) => b.onclick = () => { if (+b.dataset.mesa !== state.mesa) state.abrirCli = null; state.mesa = +b.dataset.mesa; const m = D.mesas.find((x) => x.n === state.mesa); state.cajon = true; if (m) state.busca = ''; viewSalon(); });
    $app.querySelectorAll('[data-volver]').forEach((b) => b.onclick = () => { state.enMesa = false; state.cajon = false; viewSalon(); });
    const aq = document.getElementById('add-q');
    if (aq) {
      aq.oninput = () => { state.busca = aq.value; const pos = aq.selectionStart; viewSalon(); const n = document.getElementById('add-q'); n.focus(); n.setSelectionRange(pos, pos); };
      aq.onkeydown = (e) => {
        if (e.key === 'Escape') { state.busca = ''; viewSalon(); }
        if (e.key === 'Enter' && state.busca.trim()) { const f = $app.querySelector('.add-list [data-add]:not([disabled]), .add-list [data-svc]:not([disabled])'); if (f) f.click(); }
      };
      if (state.buscaFoco) { state.buscaFoco = false; aq.focus(); }
    }
    const agregar = (n) => {
      if (ped().partes) return toast('Esta cuenta se está cobrando en partes iguales: termina de cobrarla antes de agregar productos');
      const linea = ped().items.find((i) => i.nombre === n && i.pendiente && !i.eliminado);
      if (linea) linea.q++; else ped().items.push({ q: 1, nombre: n, precio: precioDe(n), pendiente: true });
      sel.cocina = 'sin-enviar'; toast(`${n} agregado a la mesa ${state.mesa} · ${cop(precioDe(n))}`);
    };
    // Carta completa en una ventana: se pueden agregar varios productos seguidos sin cerrarla.
    const cartaModal = () => {
      $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal carta-modal" role="dialog" aria-modal="true" aria-labelledby="cm-t">
        <div class="modal-head"><h2 id="cm-t">Carta · mesa ${state.mesa}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
        <div class="inv-mbody">${carta()}</div>
        <div class="modal-foot"><span class="muted" style="margin-right:auto">${vivos(state.mesa).length} productos · ${cop(mesaTotal(state.mesa))}</span><button class="btn btn-primary" data-x>Listo</button></div></div></div>`;
      const cerrar = () => { $modal.innerHTML = ''; state.buscaC = ''; };
      $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = cerrar));
      document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') cerrar(); };
      $modal.querySelectorAll('[data-cat]').forEach((b) => (b.onclick = () => { state.cat = b.dataset.cat; state.buscaC = ''; cartaModal(); }));
      const cq = document.getElementById('cat-q');
      cq.oninput = () => { state.buscaC = cq.value; const pos = cq.selectionStart; cartaModal(); const n = document.getElementById('cat-q'); n.focus(); n.setSelectionRange(pos, pos); };
      $modal.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => { agregar(b.dataset.add); viewSalon(); cartaModal(); }));
      $modal.querySelectorAll('[data-svc]').forEach((b) => (b.onclick = () => { state.buscaC = ''; pedirHoras(b.dataset.svc); }));
    };
    const ap = document.getElementById('add-plus'); if (ap) ap.onclick = cartaModal;
    $app.querySelectorAll('[data-add]').forEach((b) => b.onclick = () => { agregar(b.dataset.add); state.busca = ''; state.buscaFoco = true; viewSalon(); });
    $app.querySelectorAll('[data-svc]').forEach((b) => b.onclick = () => { state.busca = ''; pedirHoras(b.dataset.svc); });
    function pedirHoras(svc) {
      if (ped().partes) return toast('Esta cuenta se está cobrando en partes iguales: termina de cobrarla antes de agregar servicios');
      const b = { dataset: { svc: String(svc) } };
      $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:480px" role="dialog" aria-modal="true" aria-labelledby="sv-t">
        <div class="modal-head"><h2 id="sv-t">Agregar servicio · mesa ${state.mesa}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
        <div class="inv-mbody"><div class="field"><label for="sv-s">Servicio</label><select class="select" id="sv-s">${D.servicios.map((x, k) => `<option value="${k}" ${String(k) === b.dataset.svc ? 'selected' : ''}>${x.nombre} · ${cop(x.precio)}</option>`).join('')}</select></div>
          <div class="field"><label for="sv-h">Horas (o unidades)</label><input class="input num" id="sv-h" inputmode="decimal" value="1"></div>
          <div class="inv-alert info" id="sv-tot"></div></div>
        <div class="modal-foot"><button class="btn" data-x>Cancelar</button><button class="btn btn-primary" id="sv-ok">Agregar a la cuenta</button></div></div></div>`;
      const close = () => ($modal.innerHTML = ''), horas = () => parseFloat(document.getElementById('sv-h').value.replace(',', '.'));
      const upd = () => { const x = D.servicios[+document.getElementById('sv-s').value], h = horas(); document.getElementById('sv-tot').innerHTML = h > 0 ? `${String(h).replace('.', ',')} × ${cop(x.precio)} = <b>${cop(Math.round(h * x.precio))}</b> · IVA 19% incluido · sin propina` : 'Escribe las horas (puede ser 1,5).'; };
      $modal.querySelectorAll('[data-x]').forEach((x) => (x.onclick = close));
      document.getElementById('sv-s').onchange = upd; document.getElementById('sv-h').oninput = upd; upd();
      document.getElementById('sv-ok').onclick = () => {
        const x = D.servicios[+document.getElementById('sv-s').value], h = horas();
        if (!(h > 0)) return upd();
        const ya = ped().items.find((i) => i.nombre === x.nombre && !i.eliminado);
        if (ya) ya.q = Math.round((ya.q + h) * 100) / 100; else ped().items.push({ q: h, nombre: x.nombre, precio: x.precio, clase: 'servicio', imp: { tipo: 'IVA', tarifa: 19 } });
        close(); viewSalon(); toast(`${x.nombre}: ${String(h).replace('.', ',')} h agregadas a la mesa ${state.mesa}`);
      };
    }
    $app.querySelectorAll('[data-cli-open]').forEach((b) => b.onclick = () => window.CLI.elegir({ titulo: `Cliente para la mesa ${state.mesa}`, actual: state.abrirCli && state.abrirCli.nombre }, (c) => { state.abrirCli = c; viewSalon(); }));
    $app.querySelectorAll('[data-cli-set]').forEach((b) => b.onclick = () => window.CLI.elegir({ titulo: `Cliente de la mesa ${state.mesa}`, actual: ped().cliente }, (c) => { ped().cliente = c ? c.nombre : null; viewSalon(); toast(c ? `Cuenta de la mesa ${state.mesa} a nombre de ${c.nombre}` : `Mesa ${state.mesa} sin nombre`); }));
    // Formulario de apertura: lo escrito se conserva aunque se elija un cliente o se cambie de pantalla.
    const fa = state.abrir, $pers = document.getElementById('pers');
    if ($pers && fa) {
      const okBtn = document.getElementById('op-ok');
      const sync = () => { fa.pers = $pers.value.replace(/\D/g, ''); if (window.ROL.can('mesas.abrir')) okBtn.disabled = !(+fa.pers > 0); };
      $pers.oninput = sync;
      $pers.onkeydown = (e) => { if (e.key === 'Enter' && !okBtn.disabled) okBtn.click(); };
      $app.querySelectorAll('[data-pers]').forEach((b) => (b.onclick = () => { $pers.value = Math.min(99, Math.max(1, (+$pers.value || 0) + +b.dataset.pers)); sync(); }));
      document.getElementById('op-et').onchange = (e) => (fa.etiqueta = e.target.value);
      document.getElementById('op-me').onchange = (e) => (fa.mesero = e.target.value);
      document.getElementById('op-co').oninput = (e) => (fa.comentario = e.target.value);
      if (!fa.pers) setTimeout(() => $pers.focus(), 0);
    }
    $app.querySelectorAll('[data-open]').forEach((b) => b.onclick = () => {
      const f = state.abrir && state.abrir.n === sel.n ? state.abrir : {};
      const pers = Math.max(1, parseInt(f.pers, 10) || 2);
      const cli = state.abrirCli; state.abrirCli = null; state.abrir = null;
      Object.assign(sel, { estado: 'ocupada', personas: pers, min: 0, mesero: f.mesero || state.yo, cocina: 'despachado', cuenta: false });
      D.pedidos[sel.n] = { cliente: cli ? cli.nombre : null, items: [], etiqueta: f.etiqueta || '', comentario: (f.comentario || '').trim() };
      viewSalon(); toast(`Mesa ${sel.n} abierta · ${pers} ${pers === 1 ? 'persona' : 'personas'} · ${cli ? cli.nombre : 'sin nombre'}`);
    });
    $app.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => {
      if (!window.ROL.can('mesas.eliminar')) return;
      const it = ped().items[+b.dataset.del];
      $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:520px" role="dialog" aria-modal="true" aria-labelledby="del-t">
        <div class="modal-head"><h2 id="del-t">Eliminar de la mesa ${state.mesa}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
        <div class="inv-mbody"><p style="margin:0"><b>${it.q} × ${it.nombre}</b> · ${cop(it.q * it.precio)}</p>
          <div class="inv-alert info">Queda tachado en la mesa como historial, con tu nombre y la hora. Deja de sumar en la cuenta.</div>
          <div class="field"><label for="del-m">Motivo (opcional)</label><select class="select" id="del-m"><option value="">Sin motivo</option><option>El cliente cambió de opinión</option><option>Error al tomar el pedido</option><option>Producto agotado</option><option>Demora en la cocina</option><option>Cortesía</option></select></div></div>
        <div class="modal-foot"><button class="btn" data-x>Cancelar</button><button class="btn btn-primary" id="del-ok" style="background:var(--bad);border-color:var(--bad)">${ic('trash', 16)} Eliminar</button></div></div></div>`;
      const close = () => ($modal.innerHTML = '');
      $modal.querySelectorAll('[data-x]').forEach((x) => (x.onclick = close));
      document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') close(); };
      document.getElementById('del-ok').onclick = () => {
        it.eliminado = { por: window.ROL.yo().nombre, hora: new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' }), motivo: document.getElementById('del-m').value };
        close(); viewSalon(); toast(`${it.nombre} eliminado de la mesa ${state.mesa} · queda tachado en el historial`);
      };
    });
    // Documentos impresos (tickets.js): comanda por área, precuenta y, al cobrar, el documento DIAN.
    const NOMBRE = { Laura: 'Laura Restrepo', 'Andrés': 'Andrés Cárdenas', Camila: 'Camila Torres' };
    const mesaSel = () => { const m = D.mesas.find((x) => x.n === state.mesa); return { ...m, mesero: NOMBRE[m.mesero] || m.mesero }; };
    const ventaN = () => ventaIdDe(state.mesa);
    const sk = document.getElementById('send-kitchen'); if (sk) sk.onclick = () => {
      const nuevos = ped().items.filter((i) => i.pendiente && !i.eliminado);
      if (!nuevos.length) return toast('No hay productos nuevos para enviar: todo ya está en cocina');
      const m = mesaSel(), areas = [...new Set(nuevos.map((i) => window.TICKETS.area(i.nombre)))];
      window.TICKETS.preview({
        titulo: `Comandas · mesa ${state.mesa}`, nota: 'Solo salen los productos nuevos (los que dicen "sin enviar"). Cada área imprime en su impresora.',
        docs: areas.map((a) => ({ etiqueta: a, html: window.TICKETS.comanda({ venta: ventaN(), fecha: new Date(), mesa: m.n, salon: 'Salón', personas: m.personas, mesero: m.mesero, area: a, items: nuevos.filter((i) => window.TICKETS.area(i.nombre) === a) }) })),
        confirmar: `${ic('send', 16)} Enviar a ${areas.join(' y ')}`,
        alConfirmar: () => { nuevos.forEach((i) => (i.pendiente = false)); sel.cocina = 'enviado'; viewSalon(); toast(`Comanda enviada a ${areas.join(' y ')}`); },
      });
    };
    const pc = document.getElementById('precuenta'); if (pc) pc.onclick = () => {
      const m = mesaSel(), c = clienteDe();
      window.TICKETS.preview({ titulo: `Precuenta · mesa ${state.mesa}`, docs: [{ etiqueta: 'Precuenta', html: window.TICKETS.precuenta({ id: 1500 + state.mesa, fecha: new Date(), mesa: m.n, personas: m.personas, mesero: m.mesero, items: vivos(), propinaPct: 10 }) }] });
    };
    const pay = document.getElementById('pay'); if (pay) pay.onclick = openPay;
    const scan = document.getElementById('scan'); if (scan) scan.onclick = escanearTarjeta;
    const mv = document.getElementById('mover'); if (mv) mv.onclick = cambiarMesa;
    const dv = document.getElementById('dividir'); if (dv) dv.onclick = dividirCuenta;
    const ds = document.getElementById('desc'); if (ds) ds.onclick = aplicarDescuento;
    const dd = document.getElementById('desc-del'); if (dd) dd.onclick = () => { delete ped().descuento; viewSalon(); toast(`Descuento quitado de la mesa ${state.mesa}`); };
    // Automatizaciones: avisa las mesas que pasaron el tiempo límite.
    setTimeout(() => window.AUTO.revisarMesas(D.mesas), 400);
  }

  // ---------- Cambiar la cuenta a otra mesa ----------
  // Pasa la cuenta completa (productos, servicios, cliente, tiempo y mesero) a una mesa libre de cualquier salón.
  function cambiarMesa() {
    const origen = D.mesas.find((m) => m.n === state.mesa);
    const libres = D.mesas.filter((m) => m.estado === 'libre');
    const cerrar = () => ($modal.innerHTML = '');
    $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:560px" role="dialog" aria-modal="true" aria-labelledby="mv-t">
      <div class="modal-head"><h2 id="mv-t">Cambiar la mesa ${origen.n} a otra mesa</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
      <div class="inv-mbody"><p class="muted" style="margin:0">Se mueve toda la cuenta: productos, servicios, cliente, mesero y el tiempo que lleva abierta. La mesa ${origen.n} queda libre.</p>
        ${libres.length ? D.salones.map((sa) => { const ls = libres.filter((m) => m.salon === sa.id); return ls.length ? `<div class="inv-sub" style="margin:6px 0 0">${sa.nombre}</div><div class="mv-grid">${ls.map((m) => `<button class="mv-mesa ${m.forma === 'round' ? 'round' : ''}" data-dest="${m.n}"><b>${m.n}</b><small>Libre</small></button>`).join('')}</div>` : ''; }).join('')
          : '<div class="inv-alert info">No hay mesas libres en este momento.</div>'}</div>
      <div class="modal-foot"><button class="btn" data-x>Cancelar</button></div></div></div>`;
    $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = cerrar));
    document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') cerrar(); };
    $modal.querySelectorAll('[data-dest]').forEach((b) => (b.onclick = () => {
      const destino = D.mesas.find((m) => m.n === +b.dataset.dest);
      ['estado', 'personas', 'min', 'mesero', 'cocina', 'cuenta'].forEach((k) => { destino[k] = origen[k]; });
      D.pedidos[destino.n] = D.pedidos[origen.n];
      D.pedidos[destino.n].movida = [...(D.pedidos[destino.n].movida || []), `De mesa ${origen.n} a mesa ${destino.n} · ${window.ROL.yo().nombre} · ${new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' })}`];
      D.pedidos[origen.n] = { cliente: null, items: [] };
      Object.assign(origen, { estado: 'libre', personas: 0, min: 0, cuenta: false }); delete origen.mesero; delete origen.cocina;
      state.mesa = destino.n; state.salon = destino.salon;
      cerrar(); viewSalon(); toast(`Cuenta movida de la mesa ${origen.n} a la mesa ${destino.n}`);
    }));
  }

  // ---------- Tarjeta Clubify (wallet) ----------
  // El cliente muestra su tarjeta y se escanea el código de barras. Clubify Fidelización registra el
  // sello y, solo si el cliente tiene un premio, lo autoriza: se elige el producto que se regala y
  // entra a la cuenta a $ 0 (sí se descuenta del inventario al cobrar).
  function escanearTarjeta() {
    const P = ped();
    // Cámara: lee el código de barras o QR de la tarjeta en la wallet (BarcodeDetector del navegador; si no existe, ZXing).
    let cam = null, camTimer = null, camReader = null;
    const pararCam = () => { clearInterval(camTimer); camTimer = null; if (camReader) { try { camReader.reset(); } catch (e) { /* ya cerrado */ } camReader = null; } if (cam) { cam.getTracks().forEach((t) => t.stop()); cam = null; } };
    const cerrar = () => { pararCam(); $modal.innerHTML = ''; };
    const pantalla = (cuerpo, pie = '<button class="btn btn-primary" data-x>Listo</button>') => {
      pararCam();
      $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:560px" role="dialog" aria-modal="true" aria-labelledby="sc-t">
        <div class="modal-head"><h2 id="sc-t">Tarjeta Clubify · mesa ${state.mesa}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
        <div class="inv-mbody">${cuerpo}</div><div class="modal-foot">${pie}</div></div></div>`;
      $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = cerrar));
      document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') cerrar(); };
    };
    const leer = (codigo) => {
      let k = String(codigo).trim().toUpperCase().replace(/\s+/g, '');
      if (/^\d+$/.test(k)) k = 'CLB-' + k;
      if (/^CLB\d+$/.test(k)) k = 'CLB-' + k.slice(3);
      const t = D.wallet[k];
      if (!t) return pantalla(`<div class="inv-alert bad"><b>Código no reconocido.</b> Pide al cliente que abra su tarjeta Clubify en la wallet y vuelve a escanear.</div>`, '<button class="btn" data-x>Cerrar</button><button class="btn btn-primary" id="sc-otra">Escanear de nuevo</button>'), (document.getElementById('sc-otra').onclick = inicio);
      if (P.tarjeta === k) return pantalla(`<div class="inv-alert info">Esta tarjeta ya se escaneó en esta cuenta. El sello de esta visita ya quedó registrado.</div>`);
      P.tarjeta = k;
      const base = `<div class="wallet-ok">${ic('card', 22)}<div><b>Tarjeta de ${t.nombre}</b><small>Clubify Fidelización registró el sello de esta visita.</small></div></div>`;
      if (!t.premio) { pantalla(base + '<p class="muted" style="margin:0">No tiene premios por canjear.</p>'); viewSalon(); return; }
      const inv = window.INV ? window.INV.catalogo() : [];
      pantalla(base + `<div class="premio-box"><b>🎁 Clubify autorizó un premio: ${t.premio.nombre}</b><small>Elige el producto que se le regala. Entra a la cuenta en $ 0 y se descuenta del inventario.</small>
          <div class="cat-grid" style="margin-top:6px">${t.premio.opciones.map((n) => { const iv = inv.find((p) => p.nombre === n); return `<button class="cat-item ${iv && iv.agotado ? 'off' : ''}" data-premio="${esc(n)}" ${iv && iv.agotado ? 'disabled' : ''}><b>${esc(n)}</b><span class="num">$ 0 <s class="muted" style="font-weight:500">${cop(precioDe(n))}</s></span>${iv && iv.etiqueta ? `<small>${iv.etiqueta}</small>` : ''}</button>`; }).join('')}</div></div>`,
        '<button class="btn" data-x>Ahora no</button>');
      $modal.querySelectorAll('[data-premio]').forEach((b) => (b.onclick = () => {
        const n = b.dataset.premio;
        P.items.push({ q: 1, nombre: n, precio: 0, premio: t.premio.nombre, pendiente: true });
        t.premio = null; // Clubify marca el premio como canjeado.
        cerrar(); const m = D.mesas.find((x) => x.n === state.mesa); m.cocina = 'sin-enviar'; viewSalon();
        toast(`🎁 ${n} agregado como premio de ${t.nombre} · $ 0`);
      }));
      viewSalon();
    };
    const inicio = () => {
      pantalla(`<p style="margin:0">Pide al cliente que abra su tarjeta Clubify en Apple Wallet o Google Wallet y escanea el código con la cámara o con el lector de código de barras.</p>
        <button class="sc-cam-btn" id="sc-cam">${ic('card', 20)}<span><b>Escanear con la cámara</b><small>El cliente acerca el celular con su tarjeta a la cámara</small></span></button>
        <div class="sc-cam" id="sc-cam-box" hidden><video id="sc-video" playsinline muted></video><div class="sc-frame" aria-hidden="true"><i></i></div><p class="sc-cam-txt" id="sc-cam-txt">Abriendo la cámara…</p><button class="btn btn-sm" id="sc-cam-stop">Cerrar cámara</button></div>
        <div class="field"><label for="sc-c">O con el lector / escribiendo el código</label><input class="input num" id="sc-c" placeholder="Pasa el lector o escribe el código" autocomplete="off"><small class="muted" style="font-size:12px">El lector USB o Bluetooth escribe el código aquí y lo valida solo.</small></div>
        <div class="muted" style="font-size:12px">Para probar el prototipo: ${Object.keys(D.wallet).map((k) => `<button class="btn btn-sm btn-ghost" data-demo="${k}">${k}</button>`).join(' ')}</div>`,
        '<button class="btn" data-x>Cancelar</button><button class="btn btn-primary" id="sc-ok">Validar tarjeta</button>');
      const inp = document.getElementById('sc-c'); inp.focus();
      // Los lectores de código de barras escriben el código y envían Enter.
      inp.onkeydown = (e) => { if (e.key === 'Enter') leer(inp.value); };
      document.getElementById('sc-ok').onclick = () => leer(inp.value);
      $modal.querySelectorAll('[data-demo]').forEach((b) => (b.onclick = () => leer(b.dataset.demo)));
      const box = document.getElementById('sc-cam-box'), txt = document.getElementById('sc-cam-txt'), video = document.getElementById('sc-video');
      const fallo = (m) => { pararCam(); txt.innerHTML = m; box.classList.add('err'); };
      document.getElementById('sc-cam-stop').onclick = () => { pararCam(); box.hidden = true; document.getElementById('sc-cam').hidden = false; inp.focus(); };
      document.getElementById('sc-cam').onclick = async () => {
        document.getElementById('sc-cam').hidden = true; box.hidden = false; box.classList.remove('err'); txt.textContent = 'Abriendo la cámara…';
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return fallo('Este navegador no permite usar la cámara. Usa el lector o escribe el código.');
        try {
          cam = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false });
        } catch (e) {
          return fallo(e && e.name === 'NotAllowedError' ? 'No se dio permiso para usar la cámara. Actívalo en el candado de la barra de direcciones y vuelve a intentar.' : 'No se encontró una cámara en este equipo. Usa el lector o escribe el código.');
        }
        video.srcObject = cam; await video.play().catch(() => {});
        txt.textContent = 'Muestra el código de la tarjeta dentro del recuadro';
        let leido = false; // la cámara puede detectar el mismo código dos veces seguidas: solo cuenta la primera
        const listo = (valor) => { if (!valor || leido) return; leido = true; pararCam(); toast('Código leído con la cámara'); leer(valor); };
        if ('BarcodeDetector' in window) {
          let det;
          try { det = new window.BarcodeDetector({ formats: ['qr_code', 'pdf417', 'aztec', 'code_128', 'code_39', 'ean_13'] }); } catch (e) { det = new window.BarcodeDetector(); }
          camTimer = setInterval(async () => { if (!cam || video.readyState < 2) return; try { const r = await det.detect(video); if (r.length) listo(r[0].rawValue); } catch (e) { /* sigue intentando */ } }, 250);
          return;
        }
        // Navegadores sin BarcodeDetector (Safari, Firefox): se usa ZXing.
        try {
          if (!window.ZXing) await new Promise((ok, mal) => { const sc = document.createElement('script'); sc.src = 'https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js'; sc.onload = ok; sc.onerror = mal; document.head.appendChild(sc); });
          camReader = new window.ZXing.BrowserMultiFormatReader();
          camReader.decodeFromStream(cam, video, (res) => { if (res) listo(res.getText()); });
        } catch (e) { fallo('No se pudo cargar el lector de la cámara. Usa el lector o escribe el código.'); }
      };
    };
    inicio();
  }

  // ---------- Modal de cobro ----------
  // Cuenta dividida: cantidades proporcionales (partes iguales) con 4 decimales.
  const escalar = (lineas, f) => lineas.map((i) => ({ ...i, q: i.q * f })).filter((i) => i.q > 0);
  const fmtQ = (q) => (Number.isInteger(q) ? q : String(+q.toFixed(2)).replace('.', ','));
  // opts (cuenta dividida): lineas a cobrar, titulo, invLineas (lo que se descuenta del inventario) y
  // alCobrar() que actualiza la mesa y dice si ya quedó todo pagado.
  function openPay(opts = {}) {
    const P0 = ped();
    const lineas = opts.lineas || (P0.partes ? escalar(vivos(state.mesa), 1 - P0.partes.f) : orderTotals().items);
    if (!lineas.length) return toast('La mesa no tiene productos para cobrar');
    const restoPartes = !opts.lineas && P0.partes;
    // En partes iguales, lo que falta es exacto: total de la mesa menos lo ya cobrado en partes.
    const subFijo = opts.sub !== undefined ? opts.sub : restoPartes ? mesaTotal(state.mesa) - P0.partes.cobrado : null;
    const sub = subFijo !== null ? subFijo : Math.round(lineas.reduce((a, i) => a + i.q * i.precio, 0));
    const subS = Math.min(sub, Math.round(lineas.filter(esServicio).reduce((a, i) => a + i.q * i.precio, 0))), subP = sub - subS;
    const c = clienteDe();
    state.fe = c ? !!c.fe : false;
    const feDatos = c ? { tipoDoc: c.tipoDoc || 'CC', doc: c.doc || '', correo: c.correo || '' } : {};
    let recordar = true;
    // Como Fudo: la propina y el pago se registran por medio de pago. Propina sugerida 10% sobre productos.
    const MEDIOS = D.medios || ['Efectivo', 'Tarjeta', 'Nequi', 'Daviplata', 'Transferencia'];
    const sugerida = (pct) => Math.round((subP * pct) / 100);
    let propinas = sugerida(state.tip) > 0 ? [{ medio: MEDIOS[0], monto: sugerida(state.tip) }] : [];
    let pagos = null, pagoManual = false, cierreParcial = false;
    const tipTot = () => propinas.reduce((a, x) => a + (+x.monto || 0), 0);
    const totalC = () => sub + tipTot();
    const ajustarPago = () => { if (!pagos) pagos = [{ medio: state.metodo && MEDIOS.includes(state.metodo) ? state.metodo : 'Efectivo', monto: totalC() }]; else if (!pagoManual && pagos.length === 1) pagos[0].monto = totalC(); };
    const fila = (tipo, x, k) => `<div class="fp-row"><select class="fp-in" data-${tipo}m="${k}" aria-label="Medio de pago">${MEDIOS.map((m) => `<option ${m === x.medio ? 'selected' : ''}>${m}</option>`).join('')}</select><span class="fp-sig">$</span><input class="fp-in num" data-${tipo}v="${k}" inputmode="numeric" value="${x.monto}" aria-label="Monto"><button class="fp-x" data-${tipo}x="${k}" aria-label="Quitar">✕</button></div>`;
    const render = () => {
      ajustarPago();
      // Propina voluntaria solo sobre productos (los servicios por horas no llevan propina).
      // Los premios de Clubify ya están en la cuenta a $ 0, así que no suman ni generan propina.
      const tip = tipTot(), total = totalC();
      const pagado = pagos.reduce((a, x) => a + (+x.monto || 0), 0), dif = pagado - total;
      const pct = subP > 0 ? Math.round((tip / subP) * 1000) / 10 : 0;
      // Negocio que todavía no factura electrónicamente: vende con tiquete normal, sin documentos DIAN.
      const sinFE = !!window.PERFIL && !(window.PERFIL.dian || {}).fe;
      const fe = !sinFE && state.fe && !!c, faltanDatos = fe && (!c.doc || !c.correo);
      $modal.innerHTML = `
        <div class="overlay" id="ov">
          <div class="modal fp" role="dialog" aria-modal="true" aria-labelledby="pay-title">
            <div class="fp-head"><h2 id="pay-title">Cerrar mesa ${state.mesa}${opts.titulo ? ` · ${opts.titulo}` : restoPartes ? ` · ${P0.partes.n - P0.partes.pagadas} partes que faltan` : ''}</h2><button class="fp-close" id="close" aria-label="Cerrar">✕</button></div>
            <div class="fp-body">
              <section class="fp-izq">
                <div class="fp-sec">Adiciones</div>
                <div class="fp-items">${lineas.map((i) => `<div class="fp-it ${i.descuento ? 'desc' : ''}"><span>${i.descuento ? '' : esServicio(i) ? fmtQ(i.q) + 'h' : fmtQ(i.q)}</span><b>${i.nombre}${i.premio ? ' <small>(premio)</small>' : ''}</b><span class="num">${i.q * i.precio < 0 ? '−' : ''}${cop(Math.abs(i.q * i.precio))}</span></div>`).join('')}</div>
                <div class="fp-sub"><span>Subtotal</span><b class="num">${cop(sub)}</b></div>
                <div class="fp-sub fp-prop"><span>Propina ${pct.toString().replace('.', ',')} %${dobleCuenta() && subS ? ' <small>(solo productos)</small>' : ''}</span><span class="num">${cop(tip)}</span></div>
                <div class="fp-total"><span>Total:</span><b class="num">${cop(total)}</b></div>
              </section>
              <section class="fp-der">
                <div class="fp-sec">Propina<span class="fp-chips">${[0, 5, 10].map((x) => `<button data-tp="${x}" class="${pct === x ? 'on' : ''}">${x}%</button>`).join('')}</span><button class="fp-add" id="fp-addp" aria-label="Agregar propina por otro medio" title="Agregar otro medio">+</button></div>
                <div class="fp-rows">${propinas.length ? propinas.map((x, k) => fila('p', x, k)).join('') : '<p class="fp-empty">Sin propina.</p>'}</div>
                <div class="fp-sec">Pago<button class="fp-add" id="fp-addg" aria-label="Agregar otro medio de pago" title="Agregar otro medio de pago">+</button></div>
                <div class="fp-rows">${pagos.map((x, k) => fila('g', x, k)).join('')}</div>
                ${sinFE ? '<div class="fp-fe"><div><b>Tiquete de venta</b><small>El negocio aún no factura electrónicamente (se habilita en Administración → Factura electrónica DIAN)</small></div></div>' : `<div class="fp-fe"><div><b>Factura electrónica DIAN</b><small>${!c ? 'Sin cliente: sale POS electrónico (consumidor final)' : fe ? `Se envía a ${c.correo || 'su correo'}` : 'Sale POS electrónico'}</small></div><button class="sw ${fe ? 'on' : ''}" data-sw="fe" aria-label="Factura electrónica" ${c ? '' : 'disabled'}></button></div>`}
                ${faltanDatos ? `<div class="cli-fe-box"><b>Datos para la factura de ${c.nombre}</b>${window.CLI.feCampos(feDatos, 'pf')}<label class="inv-sc"><input type="checkbox" id="pf-rec" ${recordar ? 'checked' : ''}> Recordar que siempre pide factura electrónica</label><div id="pf-err"></div></div>` : ''}
                <div class="fp-vuelto ${dif < 0 || (dif > 0 && !pagos.some((x) => x.medio === 'Efectivo')) ? 'falta' : ''}"><span>${dif < 0 ? 'Falta:' : 'Vuelto:'}${dif > 0 && !pagos.some((x) => x.medio === 'Efectivo') ? '<small>Solo el efectivo da vuelto: ajusta el monto</small>' : ''}</span><b class="num">${cop(Math.abs(dif))}</b></div>
              </section>
            </div>
            <div class="fp-foot">${opts.lineas || restoPartes ? '' : `<button class="btn fp-sec-btn" id="partial" data-perm="mesas.dividir">${ic('layers', 16)} Dividir cuenta</button><button class="btn fp-sec-btn" id="fp-mover" data-perm="mesas.mover">⇄ Cambiar de mesa</button>`}<span class="sp"></span><button class="btn" id="fp-cancel">Cancelar</button><button class="btn fp-ok" id="confirm" data-perm="mesas.cobrar" ${dif < 0 || (dif > 0 && !pagos.some((x) => x.medio === 'Efectivo')) ? 'disabled' : ''}>Cerrar mesa ${state.mesa}</button></div>
          </div>
        </div>`;
      const close = () => ($modal.innerHTML = '');
      document.getElementById('close').onclick = close;
      document.getElementById('fp-cancel').onclick = close;
      document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') close(); };
      const guardarDatos = () => { if (document.getElementById('pf-doc')) { Object.assign(feDatos, window.CLI.leerFE($modal, 'pf')); recordar = document.getElementById('pf-rec').checked; } };
      const re = (foco) => { guardarDatos(); const pos = foco && foco.selectionStart; const sel = foco && `[${[...foco.attributes].find((a) => a.name.startsWith('data-')).name}="${foco.getAttribute([...foco.attributes].find((a) => a.name.startsWith('data-')).name)}"]`; render(); if (sel) { const n = $modal.querySelector(sel); if (n) { n.focus(); try { n.setSelectionRange(pos, pos); } catch (e) { /* select */ } } } };
      $modal.querySelectorAll('[data-tp]').forEach((b) => (b.onclick = () => { state.tip = +b.dataset.tp; const v = sugerida(state.tip); propinas = v > 0 ? [{ medio: propinas[0] ? propinas[0].medio : 'Efectivo', monto: v }] : []; re(); }));
      document.getElementById('fp-addp').onclick = () => { propinas.push({ medio: 'Tarjeta', monto: 0 }); re(); };
      document.getElementById('fp-addg').onclick = () => { const falta = Math.max(0, totalC() - pagos.reduce((a, x) => a + (+x.monto || 0), 0)); pagos.push({ medio: pagos.some((x) => x.medio === 'Tarjeta') ? 'Nequi' : 'Tarjeta', monto: falta }); pagoManual = true; re(); };
      $modal.querySelectorAll('[data-pm]').forEach((e) => (e.onchange = () => { propinas[+e.dataset.pm].medio = e.value; re(); }));
      $modal.querySelectorAll('[data-gm]').forEach((e) => (e.onchange = () => { pagos[+e.dataset.gm].medio = e.value; state.metodo = pagos[0].medio; re(); }));
      $modal.querySelectorAll('[data-pv]').forEach((e) => (e.oninput = () => { propinas[+e.dataset.pv].monto = parseInt(e.value.replace(/\D/g, ''), 10) || 0; re(e); }));
      $modal.querySelectorAll('[data-gv]').forEach((e) => (e.oninput = () => { pagos[+e.dataset.gv].monto = parseInt(e.value.replace(/\D/g, ''), 10) || 0; pagoManual = true; re(e); }));
      $modal.querySelectorAll('[data-px]').forEach((b) => (b.onclick = () => { propinas.splice(+b.dataset.px, 1); re(); }));
      $modal.querySelectorAll('[data-gx]').forEach((b) => (b.onclick = () => { if (pagos.length === 1) return toast('Debe quedar al menos un medio de pago'); pagos.splice(+b.dataset.gx, 1); if (pagos.length === 1) pagoManual = false; re(); }));
      $modal.querySelectorAll('[data-sw]').forEach((b) => b.onclick = () => { guardarDatos(); state[b.dataset.sw] = !state[b.dataset.sw]; render(); });
      const pt = document.getElementById('partial'); if (pt) pt.onclick = () => { close(); dividirCuenta(); };
      const fm = document.getElementById('fp-mover'); if (fm) fm.onclick = () => { close(); cambiarMesa(); };
      // Lo que se registra al confirmar: medio (o "Mixto"), el detalle por medio y el vuelto en efectivo.
      var medioTxt = pagos.length > 1 ? 'Mixto' : pagos[0].medio;
      var pagosCaja = (() => { let vuelto = Math.max(0, dif); return pagos.map((x) => { let m = +x.monto || 0; if (x.medio === 'Efectivo' && vuelto) { const r = Math.min(vuelto, m); m -= r; vuelto -= r; } return { medio: x.medio, monto: m }; }); })();
      var sinEfectivoConVuelto = dif > 0 && !pagos.some((x) => x.medio === 'Efectivo');
      document.getElementById('confirm').onclick = () => {
        if (dif < 0) return toast(`Falta ${cop(-dif)} por pagar: revisa los montos de pago`);
        if (sinEfectivoConVuelto) return toast('Solo el efectivo da vuelto: el pago con tarjeta, Nequi, Daviplata o transferencia debe ser exacto');
        if (!sinFE && D.feDocs.disponibles <= 0) return toast('No quedan documentos electrónicos: compra un paquete en Factura electrónica DIAN → Paquetes de documentos');
        if (faltanDatos) {
          guardarDatos();
          const e = window.CLI.datosFE(c, feDatos);
          if (e) return (document.getElementById('pf-err').innerHTML = `<div class="inv-alert bad">${e}</div>`);
          if (!recordar) c.fe = false;
        }
        close();
        const items = lineas;
        const m0 = D.mesas.find((x) => x.n === state.mesa), m = { ...m0, mesero: { Laura: 'Laura Restrepo', 'Andrés': 'Andrés Cárdenas', Camila: 'Camila Torres' }[m0.mesero] || m0.mesero };
        if (sinFE && !D.consecutivos.tiquete) D.consecutivos.tiquete = 1;
        const numero = sinFE ? D.consecutivos.tiquete++ : fe ? D.consecutivos.factura++ : D.consecutivos.pos++;
        if (!sinFE) D.feDocs.disponibles--;
        const html = window.TICKETS.documento({ tipo: sinFE ? 'tiquete' : fe ? 'factura' : 'pos', numero, fecha: new Date(), items, propina: tip, medio: pagos.length > 1 ? pagos.map((x) => `${x.medio} ${cop(x.monto)}`).join(' + ') : medioTxt, mesa: m.n, mesero: m.mesero, cliente: fe ? { nombre: c.nombre, tipoDoc: c.tipoDoc || 'CC', doc: c.doc, correo: c.correo } : null });
        // Inventario: en partes iguales se descuenta todo al cobrar la última parte.
        const inv = opts.invLineas !== undefined ? opts.invLineas : restoPartes ? vivos(m0.n).map((i) => [i.nombre, i.q]) : lineas.map((i) => [i.nombre, i.q]);
        const r = registrarVenta({ id: opts.alCobrar ? null : ventaIdDe(m.n), tipo: 'Salón', mesa: m.n, mesero: m0.mesero, cliente: c && c.nombre, medio: medioTxt, total, fe, lineas: inv, propina: tip, pagos: pagosCaja, propinaMedios: propinas.filter((x) => +x.monto > 0), personas: m0.personas, minutos: m0.min, html, items: lineas.map((i) => ({ q: i.q, nombre: i.nombre, precio: i.precio, premio: i.premio, descuento: i.descuento })), creadaPor: m0.mesero, doc: sinFE ? `T${numero}` : `${fe ? 'NUDF' : (window.PERFIL ? window.PERFIL.dian.prefijo : 'NUDP')}${numero}`, descuento: lineas.filter((i) => i.descuento).reduce((a, i) => a - i.q * i.precio, 0) });
        // Historial del cliente en la base del negocio (los sellos los lleva Clubify Fidelización).
        if (c) c.gastado += sub;
        const docTxt = sinFE ? `Tiquete ${numero}` : `${fe ? 'Factura NUDF' : `POS ${window.PERFIL ? window.PERFIL.dian.prefijo : 'NUDP'}`}${numero}`;
        const docPrev = () => window.TICKETS.preview({
          titulo: sinFE ? 'Tiquete de venta' : fe ? 'Factura electrónica · validada por la DIAN' : 'POS electrónico · validado por la DIAN',
          nota: `Venta #${r.id} registrada${opts.titulo ? ` (${opts.titulo})` : ''}. ${sinFE ? 'Tiquete sin validez de factura electrónica.' : fe ? `Se envió a ${c.correo}.` : 'Documento equivalente POS.'}${r.avisos.length ? ' ' + r.avisos.join(' ') : ''}`,
          docs: [{ etiqueta: fe ? 'Factura' : 'POS', html }],
          extra: c ? `<button class="btn" data-send="Enviado por WhatsApp a ${c.nombre}">WhatsApp</button><button class="btn" data-send="Enviado al correo de ${c.nombre}">Correo</button>` : '',
        });
        if (opts.alCobrar) {
          P0.pagos = [...(P0.pagos || []), { desc: opts.titulo, monto: total, medio: medioTxt, doc: docTxt }];
          if (!opts.alCobrar(sub)) {
            viewSalon(); docPrev();
            return toast(`Mesa ${m0.n}: cobrado ${cop(total)} (${opts.titulo}) · ${docTxt}. Falta ${cop(P0.partes ? mesaTotal(m0.n) - P0.partes.cobrado : mesaTotal(m0.n))}`);
          }
        }
        if (c) { c.compras++; c.visitas++; c.ultima = 'Hoy'; }
        // La mesa queda libre.
        Object.assign(m0, { estado: 'libre', min: 0, personas: 0, cuenta: false }); delete m0.cocina; delete m0.mesero;
        D.pedidos[m0.n] = { cliente: null, items: [] };
        state.cajon = false; state.enMesa = false;
        viewSalon(); docPrev();
        toast(`Mesa ${m0.n} cobrada${P0.pagos ? ' completa' : ''} · ${cop(total)} · ${docTxt}`);
      };
    };
    render();
  }

  // ---------- Aplicar descuento (como Fudo) ----------
  function aplicarDescuento() {
    const P = ped(), base = P.items.filter((i) => !i.eliminado && i.q > 0).reduce((a, i) => a + i.q * i.precio, 0);
    if (!base) return toast('La mesa no tiene productos para descontar');
    const d = { tipo: '%', valor: '', motivo: '', ...(P.descuento || {}) };
    const cerrar = () => ($modal.innerHTML = '');
    const draw = () => {
      const v = d.tipo === '%' ? Math.round((base * (+d.valor || 0)) / 100) : Math.min(+d.valor || 0, base);
      $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal fudo-m" style="max-width:480px" role="dialog" aria-modal="true" aria-labelledby="dc-t">
        <div class="modal-head fudo-h"><h2 id="dc-t">Aplicar descuento · mesa ${state.mesa}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
        <div class="inv-mbody">
          <div class="tabs" style="align-self:flex-start"><button class="${d.tipo === '%' ? 'on' : ''}" data-dt="%">Porcentaje (%)</button><button class="${d.tipo === '$' ? 'on' : ''}" data-dt="$">Valor ($)</button></div>
          <div class="field"><label for="dc-v">${d.tipo === '%' ? 'Porcentaje de descuento' : 'Valor del descuento'}</label><input class="input num" id="dc-v" inputmode="decimal" value="${d.valor}" placeholder="${d.tipo === '%' ? 'Ej.: 10' : 'Ej.: 5000'}"></div>
          <div class="pz-chips">${(d.tipo === '%' ? [5, 10, 15, 20, 50] : [2000, 5000, 10000]).map((x) => `<button data-dq="${x}">${d.tipo === '%' ? x + '%' : cop(x)}</button>`).join('')}</div>
          <div class="field"><label for="dc-m">Motivo (opcional)</label><select class="select" id="dc-m"><option value="">Sin motivo</option>${['Cliente frecuente', 'Cortesía de la casa', 'Demora en el servicio', 'Empleado', 'Promoción'].map((m) => `<option ${m === d.motivo ? 'selected' : ''}>${m}</option>`).join('')}</select></div>
          <div class="inv-alert info">Total de la mesa ${cop(base)} · descuento <b>− ${cop(v)}</b> · queda <b>${cop(base - v)}</b></div><div id="dc-err"></div></div>
        <div class="modal-foot"><button class="btn" data-x>Cancelar</button><button class="btn btn-primary" id="dc-ok" data-perm="mesas.descuento">Aplicar descuento</button></div></div></div>`;
      $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = cerrar));
      document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') cerrar(); };
      $modal.querySelectorAll('[data-dt]').forEach((b) => (b.onclick = () => { d.tipo = b.dataset.dt; d.valor = ''; draw(); }));
      $modal.querySelectorAll('[data-dq]').forEach((b) => (b.onclick = () => { d.valor = b.dataset.dq; draw(); }));
      const inp = document.getElementById('dc-v');
      inp.oninput = () => { d.valor = inp.value.replace(',', '.'); const pos = inp.selectionStart; draw(); const n = document.getElementById('dc-v'); n.focus(); n.setSelectionRange(pos, pos); };
      document.getElementById('dc-m').onchange = (e) => (d.motivo = e.target.value);
      document.getElementById('dc-ok').onclick = () => {
        const val = parseFloat(d.valor);
        const err = (t) => (document.getElementById('dc-err').innerHTML = `<div class="inv-alert bad">${t}</div>`);
        if (!(val > 0)) return err('Escribe el descuento.');
        if (d.tipo === '%' && val > 100) return err('El porcentaje no puede pasar de 100%.');
        if (d.tipo === '$' && val > base) return err(`El descuento no puede ser mayor que el total (${cop(base)}).`);
        P.descuento = { tipo: d.tipo, valor: val, motivo: d.motivo, por: window.ROL.yo().nombre };
        cerrar(); viewSalon(); toast(`Descuento de ${d.tipo === '%' ? val + '%' : cop(val)} aplicado a la mesa ${state.mesa}`);
      };
    };
    draw();
    setTimeout(() => { const i = document.getElementById('dc-v'); if (i) i.focus(); }, 0);
  }

  // ---------- Dividir cuenta (como Fudo) ----------
  // Por productos: se eligen los productos (y cantidades) que paga cada persona; salen de la cuenta.
  // En partes iguales: la cuenta se divide en N partes; cada parte lleva su documento DIAN y la mesa
  // se libera al cobrar la última. Mientras se cobra por partes no se agregan productos.
  function dividirCuenta() {
    const P = ped(), mesa = D.mesas.find((m) => m.n === state.mesa);
    const lista = P.items.map((i, k) => [i, k]).filter(([i]) => !i.eliminado && i.q > 0);
    if (!lista.length) return toast('La mesa no tiene productos para dividir');
    const sel = {};
    let modo = P.partes ? 'partes' : 'productos', n = P.partes ? P.partes.n : Math.max(2, mesa.personas || 2);
    const cerrar = () => ($modal.innerHTML = '');
    const draw = () => {
      const total = mesaTotal(state.mesa);
      const elegidas = lista.filter(([, k]) => sel[k] > 0).map(([i, k]) => ({ ...i, q: sel[k] }));
      const totSel = Math.round(elegidas.reduce((a, i) => a + i.q * i.precio, 0));
      const pagadas = P.partes ? P.partes.pagadas : 0, ultima = pagadas === n - 1;
      const cobrado = P.partes ? P.partes.cobrado : 0, base = Math.round(total / n);
      const parteLineas = escalar(vivos(state.mesa), ultima && P.partes ? 1 - P.partes.f : 1 / n);
      // Todas las partes iguales; la última cobra exactamente lo que falta (sin diferencias de redondeo).
      const parte = ultima ? total - cobrado : base;
      const paso = (i) => (esServicio(i) ? 0.5 : 1);
      $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:620px" role="dialog" aria-modal="true" aria-labelledby="dv-t">
        <div class="modal-head"><h2 id="dv-t">Dividir cuenta · mesa ${state.mesa}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
        <div class="inv-mbody">
          <div class="tabs dv-tabs"><button class="${modo === 'productos' ? 'on' : ''}" data-modo="productos" ${P.partes ? 'disabled title="Ya empezaste a cobrar en partes iguales"' : ''}>Por productos</button><button class="${modo === 'partes' ? 'on' : ''}" data-modo="partes">En partes iguales</button></div>
          ${modo === 'productos' ? `<p class="muted" style="margin:0">Elige lo que paga esta persona. Lo cobrado sale de la cuenta y el resto sigue abierto en la mesa.</p>
            <div class="dv-list">${lista.map(([i, k]) => `<div class="dv-row ${sel[k] ? 'on' : ''}"><div class="dv-nm"><b>${esc(i.nombre)}</b><small>${esServicio(i) ? fmtQ(i.q) + ' h' : i.q + ' en la cuenta'} · ${cop(i.precio)} c/u</small></div>
              <div class="dv-step"><button class="btn btn-ghost" data-menos="${k}" aria-label="Menos ${esc(i.nombre)}">−</button><b class="num">${fmtQ(sel[k] || 0)}</b><button class="btn btn-ghost" data-mas="${k}" aria-label="Más ${esc(i.nombre)}">+</button><button class="btn btn-sm btn-ghost" data-todo="${k}">Todo</button></div>
              <span class="num dv-amt">${cop((sel[k] || 0) * i.precio)}</span></div>`).join('')}</div>
            <div class="dv-sum"><span>Paga esta persona</span><b class="num">${cop(totSel)}</b></div><div class="dv-sum muted"><span>Queda en la mesa</span><span class="num">${cop(total - totSel)}</span></div>`
          : `${P.partes ? `<div class="inv-alert info">Van <b>${pagadas} de ${n}</b> partes cobradas. Faltan ${cop(total - cobrado)}.</div>` : `<div class="dv-n"><span>Dividir entre</span><div class="dv-step"><button class="btn btn-ghost" data-n="-1" aria-label="Menos partes">−</button><b class="num">${n}</b><button class="btn btn-ghost" data-n="1" aria-label="Más partes">+</button></div><span>partes</span></div>`}
            <div class="dv-partes">${Array.from({ length: n }, (_, j) => `<div class="dv-parte ${j < pagadas ? 'pag' : j === pagadas ? 'sig' : ''}"><small>Parte ${j + 1}</small><b class="num">${j < pagadas ? '✓ Pagada' : cop(j === n - 1 ? total - base * (n - 1) : base)}</b></div>`).join('')}</div>
            <p class="muted" style="margin:0;font-size:12px">Cada parte sale con su propio documento DIAN (POS o factura). La propina se calcula sobre la parte de productos.</p>`}
        </div>
        <div class="modal-foot"><button class="btn" data-x>Cancelar</button>${modo === 'productos'
          ? `<button class="btn btn-primary" id="dv-ok" data-perm="mesas.cobrar" ${totSel > 0 ? '' : 'disabled'}>Cobrar ${cop(totSel)}</button>`
          : `<button class="btn btn-primary" id="dv-ok" data-perm="mesas.cobrar">Cobrar parte ${pagadas + 1} de ${n} · ${cop(parte)}</button>`}</div></div></div>`;
      $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = cerrar));
      document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') cerrar(); };
      $modal.querySelectorAll('[data-modo]').forEach((b) => (b.onclick = () => { modo = b.dataset.modo; draw(); }));
      const it = (k) => P.items[+k];
      $modal.querySelectorAll('[data-mas]').forEach((b) => (b.onclick = () => { const i = it(b.dataset.mas); sel[b.dataset.mas] = Math.min(i.q, (sel[b.dataset.mas] || 0) + paso(i)); draw(); }));
      $modal.querySelectorAll('[data-menos]').forEach((b) => (b.onclick = () => { const i = it(b.dataset.menos); sel[b.dataset.menos] = Math.max(0, (sel[b.dataset.menos] || 0) - paso(i)); draw(); }));
      $modal.querySelectorAll('[data-todo]').forEach((b) => (b.onclick = () => { sel[b.dataset.todo] = sel[b.dataset.todo] === it(b.dataset.todo).q ? 0 : it(b.dataset.todo).q; draw(); }));
      $modal.querySelectorAll('[data-n]').forEach((b) => (b.onclick = () => { n = Math.min(20, Math.max(2, n + +b.dataset.n)); draw(); }));
      const ok = document.getElementById('dv-ok'); if (ok) ok.onclick = () => {
        if (modo === 'productos') {
          const pares = lista.filter(([, k]) => sel[k] > 0).map(([, k]) => [k, sel[k]]);
          openPay({ lineas: elegidas, titulo: 'cuenta dividida por productos', invLineas: elegidas.map((i) => [i.nombre, i.q]),
            alCobrar: () => { pares.forEach(([k, q]) => { P.items[k].q = Math.round((P.items[k].q - q) * 100) / 100; }); P.items = P.items.filter((i) => i.eliminado || i.q > 0); return !vivos(state.mesa).length; } });
        } else {
          const nn = n, esUltima = ultima;
          openPay({ lineas: parteLineas, sub: parte, titulo: `parte ${pagadas + 1} de ${nn}`, invLineas: esUltima ? vivos(state.mesa).map((i) => [i.nombre, i.q]) : null,
            alCobrar: (sub) => { P.partes = P.partes || { n: nn, pagadas: 0, f: 0, cobrado: 0 }; P.partes.pagadas++; P.partes.cobrado += sub; P.partes.f = P.partes.pagadas / nn; return P.partes.pagadas >= nn; } });
        }
      };
    };
    draw();
  }

  // ---------- Ventas ----------
  // ---------- Ventas · Historial (igual a Fudo) ----------
  const vf = { estado: '', mesero: '', cliente: '', medio: '', mesa: '', fact: '', turno: '', masInfo: false, sel: null, abiertos: false };
  const dd = (n) => String(n).padStart(2, '0');
  const fechaHora = (t) => { const d = new Date(t); return `${dd(d.getDate())}/${dd(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)} ${dd(d.getHours())}:${dd(d.getMinutes())}:${dd(d.getSeconds())}`; };
  // Hora de las ventas de ejemplo ("6:42 p. m.") a fecha de hoy.
  const deHora = (h) => { const m = String(h).match(/(\d+):(\d+)\s*(a|p)/i); const d = new Date(); if (!m) return d.getTime(); let hh = +m[1] % 12; if (m[3].toLowerCase() === 'p') hh += 12; d.setHours(hh, +m[2], (+m[2] * 7) % 60, 0); return d.getTime(); };
  function filasVentas() {
    const cerradas = D.ventas.filter((v) => v.estado === 'Cerrada' || v.estado === 'Eliminada').map((v, k) => {
      // Ventas de ejemplo: cerradas antes de ahora, cada una unos 22 minutos antes que la siguiente.
      const cierre = v.cierre || Math.min(deHora(v.hora), Date.now() - (75 + k * 22) * 60000), inicio = v.inicio || cierre - (18 + ((v.id * 7) % 50)) * 60000;
      return { id: v.id, inicio, cierre, estado: v.estado === 'Eliminada' ? 'Anulada' : 'Cerrada', mesa: String(v.mesa).replace('Mesa ', ''), mesero: v.mesero, cliente: v.cliente === '—' ? '' : v.cliente, medio: v.pago, fact: v.estado === 'Eliminada' ? 'No facturado' : 'Facturado', doc: v.doc || `${v.fe ? 'NUDF' : 'NUDP'}${3381 - k}`, fe: v.fe, total: v.total, propina: v.propina || 0, descuento: v.descuento || 0, personas: v.personas || 2, v };
    });
    // Las mesas abiertas aparecen como "En curso" (no facturadas todavía).
    const enCurso = D.mesas.filter((m) => m.estado === 'ocupada').map((m) => ({ n: m.n, id: ventaIdDe(m.n), inicio: Date.now() - (m.min || 0) * 60000, cierre: null, estado: 'En curso', mesa: String(m.n), mesero: m.mesero || '—', cliente: clienteDe(m.n) ? clienteDe(m.n).nombre : '', medio: '', fact: 'No facturado', total: falta(m.n), propina: 0, descuento: 0, personas: m.personas || 1 }));
    return [...enCurso, ...cerradas].sort((a, b) => b.id - a.id);
  }
  // Panel derecho de Ventas (como Fudo): detalle de la venta seleccionada.
  function itemsDe(r) {
    if (r.estado === 'En curso') return vivos(r.n);
    if (r.v && r.v.items) return r.v.items;
    // Ventas de ejemplo sin detalle guardado: se arma con la carta hasta completar el valor.
    let resto = r.total - r.propina; const out = [];
    Object.entries(D.precios).sort((a, b) => b[1] - a[1]).forEach(([n, p]) => { const q = Math.floor(resto / p); if (q > 0 && out.length < 4) { const qq = Math.min(q, 2); out.push({ q: qq, nombre: n, precio: p }); resto -= qq * p; } });
    if (resto > 0) out.push({ q: 1, nombre: 'Otros productos', precio: resto });
    return out;
  }
  function detalleVenta(r) {
    if (!r) return `<aside class="vt-det vt-vacio"><p>‹ Selecciona un ítem del listado</p></aside>`;
    const cur = r.estado === 'En curso', anu = r.estado === 'Anulada', its = itemsDe(r);
    const sub = its.reduce((a, i) => a + i.q * i.precio, 0);
    const dato = (k, v) => (v ? `<div class="vd-r"><span>${k}</span><b>${esc(String(v))}</b></div>` : '');
    const btn = (id, icono, t, perm, off) => `<button class="vd-b" id="${id}" title="${t}" aria-label="${t}" ${perm ? `data-perm="${perm}"` : ''} ${off ? 'disabled' : ''}>${icono}</button>`;
    return `<aside class="vt-det"><div class="vd-head"><b>Venta ${r.id}</b><span class="sp"></span>
        ${cur ? btn('vd-cobrar', ic('cash', 18), 'Cerrar mesa (cobrar)', 'mesas.cobrar') + btn('vd-pre', ic('print', 18), 'Precuenta', 'mesas.precuenta') + btn('vd-mesa', ic('table', 18), 'Ir a la mesa', '')
          : btn('vd-doc', ic('doc', 18), `Ver ${r.fe ? 'factura' : 'POS'} ${r.doc}`, '', anu) + btn('vd-anular', ic('trash', 18), anu ? 'Venta anulada' : 'Anular venta', 'ventas.anular', anu)}
        <button class="vd-b vd-x" id="vd-x" title="Cerrar detalle" aria-label="Cerrar detalle">${ic('x', 18)}</button></div>
      <div class="vd-scroll"><div class="vd-datos">
        ${dato('Hora inicio', fechaHora(r.inicio))}${dato('Hora de cierre', r.cierre ? fechaHora(r.cierre) : 'En curso')}${dato('Creada por', r.v ? r.v.creadaPor || r.mesero : r.mesero)}${cur ? '' : dato('Cerrada por', r.v ? r.v.cerradaPor || r.mesero : r.mesero)}
        ${dato('Tipo', 'Mesas')}${dato('Estado', anu ? `Anulada${r.v && r.v.motivo ? ' · ' + r.v.motivo : ''}` : r.estado)}${dato('Mesa', r.mesa)}${dato('Personas', r.personas)}${dato('Mesero', r.mesero)}${dato('Cliente', r.cliente)}
        ${cur ? '' : dato('Medio de pago', r.v && r.v.pagos ? r.v.pagos.map((x) => `${x.medio} ${cop(x.monto)}`).join(' + ') : r.medio)}${cur ? '' : dato('Documento', `${r.fe ? 'Factura electrónica' : 'POS electrónico'} ${r.doc}`)}</div>
        <div class="vd-sec">Adiciones</div>
        ${its.map((i) => `<div class="vd-it ${i.descuento ? 'desc' : ''}"><span>${i.descuento ? '' : fmtQ(i.q)}</span><b>${esc(i.nombre)}${i.premio ? ' <small>(premio)</small>' : ''}</b><span class="num">${i.q * i.precio < 0 ? '−' : ''}${cop(Math.abs(i.q * i.precio))}</span></div>`).join('')}
        <div class="vd-tot"><div><span>Subtotal</span><span class="num">${cop(sub)}</span></div>${r.propina ? `<div><span>Propina</span><span class="num">${cop(r.propina)}</span></div>` : ''}<div class="g"><span>Total</span><b class="num">${cop(cur ? sub : r.total)}</b></div></div>
      </div></aside>`;
  }
  function viewVentas() {
    numerarAbiertas();
    const todas = filasVentas();
    const turnoDe = (t) => (new Date(t).getHours() < 14 ? 'Mañana' : 'Tarde');
    const lista = todas.filter((r) => (!vf.estado || r.estado === vf.estado) && (!vf.mesero || r.mesero === vf.mesero) && (!vf.cliente || r.cliente === vf.cliente) && (!vf.medio || (r.medio || '').includes(vf.medio)) && (!vf.mesa || r.mesa === vf.mesa) && (!vf.fact || r.fact === vf.fact) && (!vf.turno || turnoDe(r.inicio) === vf.turno));
    const val = lista.filter((r) => r.estado !== 'Anulada');
    const total = val.reduce((a, r) => a + r.total, 0), pers = val.reduce((a, r) => a + r.personas, 0), prop = val.reduce((a, r) => a + r.propina, 0), desc = val.reduce((a, r) => a + r.descuento, 0);
    const opts = (k) => [...new Set(todas.map((r) => r[k]).filter((x) => x && x !== '—'))].sort((a, b) => String(a).localeCompare(String(b), 'es', { numeric: true }));
    const sel = (k, t, valores) => `<label class="vt-f ${vf[k] ? 'on' : ''}"><select data-vf="${k}" aria-label="${t}"><option value="">${t}</option>${valores.map((x) => `<option ${String(x) === vf[k] ? 'selected' : ''}>${esc(String(x))}</option>`).join('')}</select></label>`;
    const hoy = new Date(), man = new Date(hoy.getTime() + 864e5);
    const porMedio = {}; val.filter((r) => r.v).forEach((r) => (r.v.pagos || [{ medio: r.medio, monto: r.total }]).forEach((x) => (porMedio[x.medio] = (porMedio[x.medio] || 0) + x.monto)));
    const MES = ['ene.', 'feb.', 'mar.', 'abr.', 'may.', 'jun.', 'jul.', 'ago.', 'sep.', 'oct.', 'nov.', 'dic.'];
    shell('ventas', `<div class="vt-split"><div class="vt-izq">
      <div class="vt-acts"><button class="btn" id="vt-cerrar" data-perm="caja.cierre">${D.arqueo.cerrada ? 'Caja cerrada' : 'Cerrar caja'}</button><button class="btn vt-ico" id="vt-exp" data-perm="ventas.exportar" title="Exportar a Excel" aria-label="Exportar a Excel">${ic('doc', 17)}</button></div>
      <div class="vt-filtros ${vf.abiertos ? 'abierto' : ''}">
        <button class="vt-ftog" id="vt-ftog" aria-expanded="${vf.abiertos}">${ic('filter', 16)} Filtros${['estado', 'mesero', 'cliente', 'medio', 'mesa', 'fact', 'turno'].filter((k) => vf[k]).length ? ` · ${['estado', 'mesero', 'cliente', 'medio', 'mesa', 'fact', 'turno'].filter((k) => vf[k]).length}` : ''} <span>${vf.abiertos ? '▴' : '▾'}</span></button>
        <div class="vt-fila"><span class="vt-ic" aria-hidden="true">${ic('table2', 17)}</span>
          <label class="vt-f"><select aria-label="Fecha de referencia"><option>Hora inicio</option><option>Hora cierre</option></select></label>
          ${sel('turno', 'Turno', ['Mañana', 'Tarde'])}
          <label class="vt-f"><select aria-label="Periodo"><option>Diario</option><option>Semanal</option><option>Mensual</option></select></label>
          <label class="vt-f sm"><select aria-label="Día"><option>${hoy.getDate()}</option></select></label>
          <label class="vt-f sm"><select aria-label="Mes"><option>${MES[hoy.getMonth()]}</option></select></label>
          <label class="vt-f sm"><select aria-label="Año"><option>${hoy.getFullYear()}</option></select></label></div>
        <div class="vt-fila"><span class="vt-ic" aria-hidden="true">${ic('filter', 17)}</span>
          ${sel('estado', 'Estado de venta', ['En curso', 'Cerrada', 'Anulada'])}${sel('mesero', 'Cam / Rep', opts('mesero'))}${sel('cliente', 'Cliente', opts('cliente'))}${sel('medio', 'Medio de pago', ['Efectivo', 'Tarjeta', 'Nequi', 'Daviplata', 'Transferencia', 'Mixto'])}${sel('mesa', 'Mesa', opts('mesa'))}${sel('fact', 'Facturación', ['Facturado', 'No facturado'])}
          ${['estado', 'mesero', 'cliente', 'medio', 'mesa', 'fact', 'turno'].some((k) => vf[k]) ? '<button class="btn btn-sm btn-ghost" id="vt-limpiar">Quitar filtros</button>' : ''}</div>
        <div class="vt-res"><div class="vt-rango">Del ${dd(hoy.getDate())}/${dd(hoy.getMonth() + 1)}/${String(hoy.getFullYear()).slice(2)} 00:00 hs al ${dd(man.getDate())}/${dd(man.getMonth() + 1)}/${String(man.getFullYear()).slice(2)} 00:00 hs<br>${lista.length} registros</div>
          <div class="vt-k"><span>Ventas</span><b>${val.length}</b></div><div class="vt-k"><span>Promedio por venta</span><b class="num">${cop(val.length ? total / val.length : 0)}</b></div><div class="vt-k"><span>Personas</span><b>${pers}</b></div><div class="vt-k"><span>Promedio por persona</span><b class="num">${cop(pers ? total / pers : 0)}</b></div><div class="vt-k"><span>Total</span><b class="num">${cop(total)}</b></div></div>
        <button class="vt-mas" id="vt-mas" aria-expanded="${vf.masInfo}">${vf.masInfo ? 'Menos info ▴' : 'Más info ▾'}</button>
        ${vf.masInfo ? `<div class="vt-info"><div><span>Total sin propina</span><b class="num">${cop(total - prop)}</b></div><div><span>Propinas</span><b class="num">${cop(prop)}</b></div><div><span>Descuentos</span><b class="num">${cop(desc)}</b></div>${Object.entries(porMedio).map(([m, v]) => `<div><span>${esc(m)}</span><b class="num">${cop(v)}</b></div>`).join('')}<div><span>En curso (sin cobrar)</span><b class="num">${cop(val.filter((r) => r.estado === 'En curso').reduce((a, r) => a + r.total, 0))}</b></div></div>` : ''}
      </div>
      <div class="vt-tabla"><table class="vt-t"><thead><tr><th>ID / Etiqueta</th><th>Hora inicio</th><th>Hora cierre</th><th>Estado</th><th>Mesa</th><th>Cam / Rep</th><th>Cliente</th><th>Facturación</th><th class="r">Total</th><th aria-label="Documento"></th></tr></thead>
        <tbody>${lista.length ? lista.map((r) => `<tr class="vt-${r.estado === 'En curso' ? 'cur' : r.estado === 'Anulada' ? 'anu' : 'ok'} ${r.id === vf.sel ? 'vt-sel' : ''}" data-vrow="${r.id}" tabindex="0"><td><b>${r.id}</b></td><td>${fechaHora(r.inicio).replace(' ', '<br>')}</td><td>${r.cierre ? fechaHora(r.cierre).replace(' ', '<br>') : ''}</td>
          <td>${r.estado === 'En curso' ? '<span class="vt-encurso">En curso</span>' : r.estado === 'Anulada' ? '<span class="vt-anul">Anulada</span>' : '<span class="vt-cerr">Cerrada</span>'}</td><td>${r.mesa}</td><td>${esc(r.mesero)}</td><td>${esc(r.cliente)}</td>
          <td>${r.fact === 'Facturado' ? `Facturado <small class="muted">${r.fe ? 'Factura' : 'POS'}</small>` : '<span class="vt-nofac">No facturado</span>'}</td><td class="r num"><b>${cop(r.total)}</b></td>
          <td class="vt-doc" data-nosel>${r.fact === 'Facturado' ? `<button data-vdoc="${r.id}" data-modo="desc" title="Descargar ${r.doc}" aria-label="Descargar documento ${r.doc}">${ic('download', 16)}</button><button data-vdoc="${r.id}" data-modo="imp" title="Imprimir ${r.doc}" aria-label="Imprimir documento ${r.doc}">${ic('print', 16)}</button>` : ''}</td></tr>`).join('') : '<tr><td colspan="10" class="muted" style="padding:24px;text-align:center">No hay ventas con estos filtros.</td></tr>'}</tbody></table></div>
      </div>${detalleVenta(lista.find((r) => r.id === vf.sel))}</div>`);
    $app.querySelectorAll('[data-vf]').forEach((s) => (s.onchange = () => { vf[s.dataset.vf] = s.value; viewVentas(); }));
    const lim = document.getElementById('vt-limpiar'); if (lim) lim.onclick = () => { Object.keys(vf).forEach((k) => { if (k !== 'masInfo' && k !== 'sel') vf[k] = ''; }); viewVentas(); };
    document.getElementById('vt-ftog').onclick = () => { vf.abiertos = !vf.abiertos; viewVentas(); };
    document.getElementById('vt-mas').onclick = () => { vf.masInfo = !vf.masInfo; viewVentas(); };
    $app.querySelectorAll('[data-vrow]').forEach((tr) => {
      const elegir = () => { vf.sel = vf.sel === +tr.dataset.vrow ? null : +tr.dataset.vrow; const top = $app.querySelector('.vt-izq').scrollTop; viewVentas(); $app.querySelector('.vt-izq').scrollTop = top; };
      tr.onclick = (e) => { if (!e.target.closest('[data-nosel]')) elegir(); };
      tr.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); elegir(); } };
    });
    const r = lista.find((x) => x.id === vf.sel);
    const ab = (id, fn) => { const b = document.getElementById(id); if (b) b.onclick = fn; };
    ab('vd-x', () => { vf.sel = null; viewVentas(); });
    ab('vd-doc', () => $app.querySelector(`[data-vdoc="${r.id}"]`).click());
    ab('vd-cobrar', () => { state.salon = D.mesas.find((m) => m.n === r.n).salon; state.mesa = r.n; state.cajon = true; location.hash = '#/f/salon'; setTimeout(() => { const b = document.getElementById('pay'); if (b) b.click(); }, 80); });
    ab('vd-mesa', () => { state.salon = D.mesas.find((m) => m.n === r.n).salon; state.mesa = r.n; state.cajon = true; location.hash = '#/f/salon'; });
    ab('vd-pre', () => { const m = D.mesas.find((x) => x.n === r.n); window.TICKETS.preview({ titulo: `Precuenta · mesa ${r.n}`, docs: [{ etiqueta: 'Precuenta', html: window.TICKETS.precuenta({ id: r.id, fecha: new Date(), mesa: r.n, personas: m.personas, mesero: m.mesero, items: vivos(r.n), propinaPct: 10 }) }] }); });
    ab('vd-anular', () => {
      if (!window.ROL.can('ventas.anular')) return;
      $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:480px" role="dialog" aria-modal="true" aria-labelledby="an-t"><div class="modal-head"><h2 id="an-t">Anular venta ${r.id}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
        <div class="inv-mbody"><p style="margin:0">Se anula la venta de ${cop(r.total)} (mesa ${r.mesa}). Se genera una <b>nota crédito</b> en la DIAN que anula el documento ${r.doc}, y el dinero sale de la caja.</p>
        <div class="field"><label for="an-m">Motivo</label><select class="select" id="an-m"><option>Error al cobrar</option><option>Devolución al cliente</option><option>Venta duplicada</option><option>Otro</option></select></div></div>
        <div class="modal-foot"><button class="btn" data-x>Cancelar</button><button class="btn btn-primary" id="an-ok" style="background:var(--bad);border-color:var(--bad)">Anular y generar nota crédito</button></div></div></div>`;
      const cerrar = () => ($modal.innerHTML = '');
      $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = cerrar));
      document.getElementById('an-ok').onclick = () => {
        const v = r.v; v.estado = 'Eliminada'; v.motivo = document.getElementById('an-m').value; v.anuladaPor = window.ROL.yo().nombre;
        (v.pagos || [{ medio: v.pago, monto: v.total }]).forEach((x) => { const k = MEDIO_CAJA[x.medio] || 'Efectivo'; D.arqueo.ventas[k] = (D.arqueo.ventas[k] || 0) - x.monto; });
        if (D.feDocs.disponibles > 0) D.feDocs.disponibles--;
        cerrar(); viewVentas(); toast(`Venta ${r.id} anulada · nota crédito generada · ${cop(r.total)} salió de la caja`);
      };
    });
    document.getElementById('vt-cerrar').onclick = () => { location.hash = '#/f/caja'; setTimeout(() => { const b = document.getElementById('close-cash'); if (b) b.click(); }, 60); };
    document.getElementById('vt-exp').onclick = () => toast(`Exportación lista: ${lista.length} ventas en Excel`);
    $app.querySelectorAll('[data-vdoc]').forEach((b) => (b.onclick = () => {
      const r = lista.find((x) => String(x.id) === b.dataset.vdoc);
      const html = r.v && r.v.html ? r.v.html : window.TICKETS.documento({ tipo: r.fe ? 'factura' : 'pos', numero: r.doc.replace(/\D/g, ''), fecha: new Date(r.cierre), items: [{ q: 1, nombre: `Consumo mesa ${r.mesa}`, precio: r.total - r.propina }], propina: r.propina, medio: r.medio, mesa: r.mesa, mesero: r.mesero, cliente: r.fe && r.cliente ? { nombre: r.cliente, tipoDoc: 'CC', doc: '—', correo: '' } : null });
      window.TICKETS.preview({ titulo: `${r.fe ? 'Factura electrónica' : 'POS electrónico'} ${r.doc} · venta ${r.id}`, nota: b.dataset.modo === 'imp' ? 'Toca Imprimir para sacarlo en la impresora de la caja.' : 'Documento validado por la DIAN.', docs: [{ etiqueta: r.fe ? 'Factura' : 'POS', html }] });
    }));
  }

  // ---------- Caja ----------
  // Resumen completo del cierre (para la pantalla y el WhatsApp de Automatizaciones).
  function resumenCaja(comentario = '') {
    const a = D.arqueo, mov = a.movimientos.reduce((t, m) => t + m.v, 0);
    const medios = Object.keys(a.ventas).map((k) => ({ m: k, sistema: a.ventas[k] + (k === 'Efectivo' ? a.inicial + mov : 0), contado: a.contado[k] ?? 0 }));
    const difs = medios.map((m) => m.contado - m.sistema);
    const abiertas = D.mesas.filter((m) => m.estado === 'ocupada');
    const hoy = D.ventas.filter((v) => v.estado === 'Cerrada');
    return {
      caja: a.caja, abre: a.abre, desde: a.desde, cierra: window.ROL.yo().nombre, hora: new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' }),
      fecha: new Date().toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' }),
      medios, mov, movimientos: a.movimientos, base: a.inicial, ventasEfectivo: a.ventas.Efectivo || 0, esperadoEfectivo: (a.ventas.Efectivo || 0) + a.inicial + mov,
      vendido: Object.values(a.ventas).reduce((t, v) => t + v, 0), propinas: hoy.reduce((t, v) => t + (v.propina || 0), 0),
      totSistema: medios.reduce((t, m) => t + m.sistema, 0), totContado: medios.reduce((t, m) => t + m.contado, 0),
      sobrante: difs.filter((d) => d > 0).reduce((t, d) => t + d, 0), faltante: -difs.filter((d) => d < 0).reduce((t, d) => t + d, 0),
      abiertas: { n: abiertas.length, total: abiertas.reduce((t, m) => t + falta(m.n), 0), lista: abiertas.map((m) => 'mesa ' + m.n).join(', ') },
      docs: D.feDocs.disponibles, top: rankingMeseros('hoy').slice(0, 3), comentario: comentario.trim(),
    };
  }
  function viewCaja() {
    const a = D.arqueo;
    // Según sistema = ventas del medio; en efectivo además base + ingresos − egresos de caja.
    const mov = a.movimientos.reduce((t, m) => t + m.v, 0);
    a.medios = Object.keys(a.ventas).map((k) => ({ m: k, sistema: a.ventas[k] + (k === 'Efectivo' ? a.inicial + mov : 0), contado: a.contado[k] ?? 0 }));
    const totSis = a.medios.reduce((s, m) => s + m.sistema, 0);
    const totCon = a.medios.reduce((s, m) => s + m.contado, 0);
    const diff = totCon - totSis;
    const diffCell = (d) => d === 0 ? '<span class="diff-ok">$ 0</span>' : `<span class="${d > 0 ? 'diff-ok' : 'diff-bad'} num">${d > 0 ? '+' : '−'}${cop(Math.abs(d))}</span>`;
    shell('caja', `
      <div class="stats">
        <div class="stat"><div class="lbl">Caja</div><div class="val" style="font-size:18px">${a.caja}</div><div class="delta up">● Abierta desde ${a.desde}</div></div>
        <div class="stat"><div class="lbl">Abrió</div><div class="val" style="font-size:18px">${a.abre}</div><div class="delta muted">Base ${cop(a.inicial)}</div></div>
        <div class="stat"><div class="lbl">Según sistema</div><div class="val num">${cop(totSis)}</div><div class="delta muted">Incluye ${cop(D.ventas.filter((v) => v.estado === 'Cerrada').reduce((t, v) => t + (v.propina || 0), 0))} de propinas</div></div>
        <div class="stat"><div class="lbl">Diferencia</div><div class="val num" style="color:${diff < 0 ? 'var(--bad)' : 'var(--ok)'}">${diff < 0 ? '−' : '+'}${cop(Math.abs(diff))}</div><div class="delta muted">${diff < 0 ? 'Falta dinero' : 'Sobra dinero'}</div></div>
      </div>
      <div class="two">
        <div class="card"><div class="card-head"><h3>Cerrar arqueo</h3>${a.cerrada ? `<span class="pill p-ok">Cerrada · ${a.cerrada.hora}</span>` : '<span class="pill p-warn">Cuenta el dinero real</span>'}</div>
          ${a.cerrada ? `<div class="inv-alert ok" style="margin:14px 18px 0">Caja cerrada por <b>${esc(a.cerrada.por)}</b> a las ${a.cerrada.hora} · ${a.cerrada.wa.length ? `Resumen enviado por WhatsApp a ${a.cerrada.wa.map(esc).join(', ')}.` : 'No se envió WhatsApp (Automatizaciones apagado o sin números).'} <a href="#/f/automatizaciones" style="font-weight:600">Ver el mensaje</a></div>` : ''}
          <div class="card-body">
            <div class="arqueo-row h"><span>Medio de pago</span><span style="text-align:right">Según sistema</span><span style="text-align:right">Contado</span><span style="text-align:right">Diferencia</span></div>
            ${a.medios.map((m) => `<div class="arqueo-row"><b>${m.m}</b><span class="num" style="text-align:right">${cop(m.sistema)}</span><input class="input num" value="${cop(m.contado)}" aria-label="Contado ${m.m}" data-perm="caja.arqueo" data-cont="${m.m}">${diffCell(m.contado - m.sistema)}</div>`).join('')}
            <div class="arqueo-row" style="border-bottom:0"><b>Total</b><b class="num" style="text-align:right">${cop(totSis)}</b><b class="num" style="text-align:right">${cop(totCon)}</b>${diffCell(diff)}</div>
            <div class="field" style="margin-top:8px"><label for="com">Comentario</label><input class="input" id="com" value="${esc(a.comentario || '')}" placeholder="Ej.: faltan $ 3.500 de vueltas mal dadas"></div>
            <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:16px"><button class="btn" data-perm="caja.arqueo">${ic('print', 16)} Imprimir</button>${a.cerrada ? '<button class="btn" id="reopen-cash" data-perm="caja.abrir">Abrir la caja de nuevo</button>' : '<button class="btn btn-primary" id="close-cash" data-perm="caja.cierre">Finalizar arqueo</button>'}</div>
          </div></div>
        <div style="display:flex;flex-direction:column;gap:20px">
          <div class="card"><div class="card-head"><h3>Movimientos de caja</h3><button class="btn btn-sm" data-perm="caja.movimientos">${ic('plus', 14)} Movimiento</button></div>
            <div class="card-body" style="padding-top:6px;padding-bottom:6px">${a.movimientos.map((m) => `<div class="mov"><div><b>${m.d}</b><div class="muted" style="font-size:12px">${m.t} · ${m.h}</div></div><b class="num ${m.v < 0 ? 'down' : 'up'}">${m.v < 0 ? '−' : '+'}${cop(Math.abs(m.v))}</b></div>`).join('')}</div></div>
          <div class="card"><div class="card-head"><h3>Arqueos anteriores</h3></div>
            <div class="table-wrap"><table class="t"><thead><tr><th>Fecha</th><th>Usuario</th><th class="r">Total</th><th class="r">Diferencia</th></tr></thead>
            <tbody>${a.historial.map((h) => `<tr><td>${h.f}</td><td>${h.usuario}</td><td class="r num">${cop(h.total)}</td><td class="r">${diffCell(h.diff)}</td></tr>`).join('')}</tbody></table></div></div>
        </div>
      </div>`);
    $app.querySelectorAll('[data-cont]').forEach((inp) => inp.onchange = () => { const v = parseInt(inp.value.replace(/[^\d]/g, ''), 10); a.contado[inp.dataset.cont] = Number.isFinite(v) ? v : 0; viewCaja(); });
    const com = document.getElementById('com'); com.oninput = () => (a.comentario = com.value);
    const ro = document.getElementById('reopen-cash'); if (ro) ro.onclick = () => { a.cerrada = null; viewCaja(); toast('Caja abierta de nuevo'); };
    const cc = document.getElementById('close-cash'); if (cc) cc.onclick = () => {
      // Antes de cerrar se muestra el resumen tal como llegará por WhatsApp.
      const r = resumenCaja(a.comentario || ''), dest = window.AUTO.destinosCierre(), texto = window.AUTO.textoCierre(r);
      const neto = r.sobrante - r.faltante;
      $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:640px" role="dialog" aria-modal="true" aria-labelledby="cc-t">
        <div class="modal-head"><h2 id="cc-t">Finalizar arqueo · ${esc(a.caja)}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
        <div class="inv-mbody">
          <div class="cc-res"><div><small>Sobrante</small><b class="up num">+${cop(r.sobrante)}</b></div><div><small>Faltante</small><b class="down num">−${cop(r.faltante)}</b></div><div><small>Neto</small><b class="num ${neto < 0 ? 'down' : 'up'}">${neto < 0 ? '−' : '+'}${cop(Math.abs(neto))}</b></div></div>
          ${r.abiertas.n ? `<div class="inv-alert bad">Quedan <b>${r.abiertas.n} mesas abiertas</b> sin cobrar por ${cop(r.abiertas.total)}. Puedes cerrar igual: quedan anotadas en el resumen.</div>` : ''}
          <div class="field"><label>${dest.length ? `Este mensaje llega por WhatsApp a <b>${dest.map((d) => esc(d.nombre) + ' ' + d.numero).join(', ')}</b>` : 'No se enviará WhatsApp: el aviso de cierre está apagado o sin números (Automatizaciones).'}</label></div>
          <div class="wa"><div class="wa-h">${ic('phone', 14)} WhatsApp · Clubify</div><div class="wa-b">${window.AUTO.waTxt(texto)}</div></div>
        </div>
        <div class="modal-foot"><button class="btn" data-x>Volver a revisar</button><button class="btn btn-primary" id="cc-ok" data-perm="caja.cierre">${dest.length ? 'Cerrar caja y enviar resumen' : 'Cerrar caja'}</button></div></div></div>`;
      const close = () => ($modal.innerHTML = '');
      $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = close));
      document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') close(); };
      document.getElementById('cc-ok').onclick = () => {
        const enviados = window.AUTO.enviarCierre(r);
        a.cerrada = { por: r.cierra, hora: r.hora, wa: enviados.map((d) => d.nombre) };
        a.historial.unshift({ f: 'Hoy', caja: a.caja, usuario: r.cierra.split(' ')[0] + ' ' + (r.cierra.split(' ')[1] || '')[0] + '.', total: r.totContado, diff: r.totContado - r.totSistema });
        close(); viewCaja();
        toast(enviados.length ? `Caja cerrada · resumen enviado por WhatsApp a ${enviados.map((d) => d.nombre).join(', ')}` : 'Caja cerrada');
      };
    };
  }

  // ---------- Top de meseros (solo gerente y administrador por defecto: permiso ventas.topMeseros) ----------
  // Hoy sale de las ventas cerradas del día; semana y mes suman el acumulado anterior + hoy.
  // Vendido = total cobrado sin propina. Ticket promedio = vendido / ventas.
  let topPeriodo = 'hoy';
  function rankingMeseros(periodo) {
    const r = {};
    const fila = (n) => (r[n] = r[n] || { nombre: n, ventas: 0, vendido: 0, propinas: 0, mesas: 0 });
    if (periodo !== 'hoy') Object.entries(D.topMeseros[periodo]).forEach(([n, [v, t, p, m]]) => Object.assign(fila(n), { ventas: v, vendido: t, propinas: p, mesas: m }));
    const mesasHoy = {};
    D.ventas.filter((v) => v.estado === 'Cerrada' && v.mesero && v.mesero !== '—').forEach((v) => {
      const f = fila(v.mesero); f.ventas++; f.vendido += v.total - (v.propina || 0); f.propinas += v.propina || 0;
      if (v.mesa !== '—') (mesasHoy[v.mesero] = mesasHoy[v.mesero] || new Set()).add(v.mesa + v.id);
    });
    Object.entries(mesasHoy).forEach(([n, set]) => (fila(n).mesas += set.size));
    const lista = Object.values(r).sort((a, b) => b.vendido - a.vendido);
    const total = lista.reduce((a, x) => a + x.vendido, 0) || 1;
    lista.forEach((x) => { x.ticket = x.ventas ? Math.round(x.vendido / x.ventas) : 0; x.pct = Math.round((x.vendido / total) * 1000) / 10; x.enCurso = D.mesas.filter((m) => m.estado === 'ocupada' && m.mesero === x.nombre).reduce((a, m) => a + falta(m.n), 0); });
    return lista;
  }
  function viewTopMeseros() {
    const lista = rankingMeseros(topPeriodo), max = lista[0] ? lista[0].vendido : 1;
    const nombreP = { hoy: 'hoy', semana: 'esta semana', mes: 'este mes' }[topPeriodo];
    const medalla = ['🥇', '🥈', '🥉'];
    const av = (n) => `<span class="top-av" style="background:${(D.meseros[n] || [, avColor(n)])[1]}">${(D.meseros[n] || [initials(n)])[0]}</span>`;
    shell('top-meseros', `
      <div class="toolbar"><div class="tabs">${[['hoy', 'Hoy'], ['semana', 'Esta semana'], ['mes', 'Este mes']].map(([k, t]) => `<button class="${k === topPeriodo ? 'on' : ''}" data-tp="${k}">${t}</button>`).join('')}</div><div class="spacer"></div>
        <span class="pill p-mute">🔒 Lo ven el gerente y el administrador</span></div>
      ${lista.length ? `<div class="top-podio">${lista.slice(0, 3).map((x, i) => `<div class="top-card p${i + 1}"><div class="top-medal">${medalla[i]}</div>${av(x.nombre)}<b>${esc(x.nombre)}</b><div class="top-val num">${cop(x.vendido)}</div><small>${x.ventas} ventas · ticket ${cop(x.ticket)}</small><small>${x.pct}% de lo vendido ${nombreP}</small></div>`).join('')}</div>
      <div class="card"><div class="card-head"><h3>Ranking de meseros · ${nombreP}</h3><span class="muted" style="font-size:12px">Vendido sin propina. Se actualiza con cada cobro.</span></div>
        <div class="table-wrap"><table class="t"><thead><tr><th>#</th><th>Mesero</th><th class="r">Ventas</th><th class="r">Vendido</th><th class="r">Ticket promedio</th><th class="r">Propinas</th><th class="r">Mesas</th><th>Participación</th><th class="r">En curso ahora</th></tr></thead><tbody>
        ${lista.map((x, i) => `<tr><td><b>${i < 3 ? medalla[i] : i + 1}</b></td><td><span style="display:inline-flex;align-items:center;gap:8px">${av(x.nombre)}<b>${esc(x.nombre)}</b></span></td><td class="r num">${x.ventas}</td><td class="r num"><b>${cop(x.vendido)}</b></td><td class="r num">${cop(x.ticket)}</td><td class="r num">${cop(x.propinas)}</td><td class="r num">${x.mesas}</td>
          <td style="min-width:150px"><div class="top-bar"><div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, (x.vendido / max) * 100)}%"></div></div><span class="num">${x.pct}%</span></div></td><td class="r num">${x.enCurso ? cop(x.enCurso) : '<span class="muted">—</span>'}</td></tr>`).join('')}
        </tbody></table></div></div>` : '<div class="card placeholder"><b>Todavía no hay ventas cobradas</b><p>El ranking aparece cuando los meseros cobren sus primeras mesas.</p></div>'}`);
    $app.querySelectorAll('[data-tp]').forEach((b) => (b.onclick = () => { topPeriodo = b.dataset.tp; viewTopMeseros(); }));
  }

  // ---------- Productos ----------
  function viewProductos() {
    const cats = ['Todos', ...new Set(D.productos.map((p) => p.cat))];
    shell('productos', `
      <div class="toolbar"><div class="tabs">${cats.map((c, i) => `<button class="${i === 0 ? 'on' : ''}">${c}</button>`).join('')}</div><div class="spacer"></div><button class="btn">Importar carta con IA</button></div>
      <div class="card"><div class="table-wrap"><table class="t">
        <thead><tr><th>Producto</th><th>Categoría</th><th class="r">Precio</th><th class="r">Costo</th><th class="r">Margen</th><th class="r">Stock</th><th>Estado</th></tr></thead>
        <tbody>${D.productos.map((p) => {
          const mg = Math.round((p.precio - p.costo) / p.precio * 100);
          const stock = p.stock === null ? '<span class="muted">No controla</span>' : p.stock === 0 ? '<span class="pill p-bad">Agotado</span>' : p.stock < 8 ? `<span class="pill p-warn">${p.stock} und</span>` : `${p.stock} und`;
          return `<tr><td><b>${p.nombre}</b></td><td>${p.cat}</td><td class="r num">${cop(p.precio)}</td><td class="r num muted">${cop(p.costo)}</td><td class="r num"><b class="${mg >= 60 ? 'up' : ''}">${mg}%</b></td><td class="r">${stock}</td><td>${pillFor(p.activo ? 'Activo' : 'Inactivo')}</td></tr>`;
        }).join('')}</tbody>
      </table></div></div>`, `<button class="btn btn-primary">${ic('plus', 16)} Nuevo producto</button>`);
  }

  // ---------- Clientes ----------
  function viewClientes() {
    const segs = ['Fiel', 'Habitual', 'Nuevo', 'Dormido'];
    shell('clientes', `
      <div class="stats">${segs.map((s) => `<div class="stat"><div class="lbl">${s}</div><div class="val num">${D.clientes.filter((c) => c.seg === s).length}</div><div class="delta muted">${{ Fiel: 'Más de 10 compras', Habitual: '4 a 10 compras', Nuevo: 'Menos de 4 compras', Dormido: 'Sin venir hace 30+ días' }[s]}</div></div>`).join('')}</div>
      <div class="toolbar"><div class="tabs"><button class="on">Todos</button>${segs.map((s) => `<button>${s}</button>`).join('')}</div><div class="spacer"></div><button class="btn">Enviar campaña a dormidos</button></div>
      <div class="card"><div class="table-wrap"><table class="t">
        <thead><tr><th>Cliente</th><th>Celular</th><th>Segmento</th><th class="r">Compras</th><th>Última compra</th><th class="r">Total gastado</th><th>Factura electrónica</th></tr></thead>
        <tbody>${D.clientes.map((c) => `<tr><td><div class="who"><span class="av" style="background:${avColor(c.nombre)}">${initials(c.nombre)}</span><b>${c.nombre}</b></div></td><td>${c.tel}</td><td>${pillFor(c.seg)}</td><td class="r num">${c.compras}</td><td>${c.ultima}</td><td class="r num">${cop(c.gastado)}</td><td>${c.fe ? `<span class="pill p-info">${c.tipoDoc || 'CC'} ${c.doc}</span>` : '<span class="muted">POS</span>'}</td></tr>`).join('')}</tbody>
      </table></div></div>`, `<button class="btn btn-primary" id="cl-add">${ic('plus', 16)} Nuevo cliente</button>`);
    document.getElementById('cl-add').onclick = () => window.CLI.elegir({ titulo: 'Clientes' }, (c) => { viewClientes(); if (c) toast(`${c.nombre} en la base de clientes`); });
  }

  // ---------- Monitor de cocina ----------
  function viewCocina() {
    const cls = (m) => (m >= 20 ? 'very-late' : m >= 12 ? 'late' : '');
    shell('cocina', `
      <div class="kds">
        <div class="kds-bar"><div class="tabs"><button class="on">Todas las áreas</button><button>Barra</button><button>Cocina</button></div><div class="spacer" style="flex:1"></div><span style="color:#C9D6CE;font-size:13px">Tiempo objetivo: 12 min · <span style="color:#FBBF24">Demorado</span> · <span style="color:#F87171">Muy demorado</span></span></div>
        <div class="kanban">${Object.entries(D.kds).map(([c, list]) => `
          <div class="col"><div class="col-head"><span>${c}</span><span class="pill p-mute">${list.length}</span></div>
            ${list.map((o) => `<div class="ticket ${c !== 'Terminado' ? cls(o.min) : ''}"><div class="th"><b>${o.id}</b><span class="pill ${o.area === 'Barra' ? 'p-info' : 'p-violet'}">${o.area}</span></div>
              <ul>${o.items.map(([q, n]) => `<li><span class="q">${q}×</span>${n}</li>`).join('')}</ul>
              ${o.nota ? `<div class="note">⚠ ${o.nota}</div>` : ''}
              <div class="tf"><span class="num">${o.min} min</span>${c !== 'Terminado' ? `<button data-perm="cocina" class="btn btn-sm ${c === 'Pendiente' ? '' : 'btn-primary'}" data-k="${o.id}">${c === 'Pendiente' ? 'Preparar' : 'Terminar'}</button>` : '<span class="pill p-ok">Listo para entregar</span>'}</div>
            </div>`).join('')}
          </div>`).join('')}</div>
      </div>`, `<button class="btn">Pantalla completa</button>`);
    $app.querySelectorAll('[data-k]').forEach((b) => b.onclick = () => toast(`${b.dataset.k} actualizado`));
  }

  // ---------- Indicadores ----------
  function viewIndicadores() {
    const max = Math.max(...D.ventasHora.map((v) => v[1]));
    const W = 640, H = 220, padL = 40, padB = 26, bw = (W - padL) / D.ventasHora.length;
    const bars = D.ventasHora.map(([h, v], i) => {
      const bh = (v / 900) * (H - padB - 10);
      const x = padL + i * bw + 6, y = H - padB - bh;
      return `<rect x="${x}" y="${y}" width="${bw - 12}" height="${bh}" rx="5" fill="${v === max ? '#16A34A' : '#86EFAC'}"/><text x="${x + (bw - 12) / 2}" y="${H - 8}" font-size="11" text-anchor="middle" fill="#6B7280">${h > 12 ? h - 12 : h}${h >= 12 ? 'p' : 'a'}</text>`;
    }).join('');
    const grid = [0, 300, 600, 900].map((g) => { const y = H - padB - (g / 900) * (H - padB - 10); return `<line x1="${padL}" x2="${W}" y1="${y}" y2="${y}" stroke="#E5E7EB"/><text x="${padL - 8}" y="${y + 4}" font-size="11" text-anchor="end" fill="#6B7280">${g}k</text>`; }).join('');
    const topMax = D.top[0][2];
    shell('indicadores', `
      <div class="toolbar"><div class="tabs"><button class="on">Hoy</button><button>7 días</button><button>Mes</button><button>Año</button></div></div>
      <div class="stats">
        <div class="stat"><div class="lbl">Ventas</div><div class="val num">${cop(4402900)}</div><div class="delta up">▲ 18%</div></div>
        <div class="stat"><div class="lbl">Gastos</div><div class="val num">${cop(1056400)}</div><div class="delta down">▲ 6%</div></div>
        <div class="stat"><div class="lbl">Utilidad estimada</div><div class="val num">${cop(3346500)}</div><div class="delta up">Margen 76%</div></div>
        <div class="stat"><div class="lbl">Sellos entregados</div><div class="val num">148</div><div class="delta muted">Desde Facturación a Fidelización</div></div>
      </div>
      <div class="two">
        <div class="card chart-card"><div class="card-head"><h3>Ventas por hora (miles de pesos)</h3><span class="muted">Hora pico: 6 p. m.</span></div>
          <div class="card-body"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Ventas por hora">${grid}${bars}</svg></div></div>
        <div class="card"><div class="card-head"><h3>Productos más vendidos</h3></div>
          <div class="card-body"><div class="bars">${D.top.map(([n, q, v]) => `<div class="bar-row"><span>${n}<div class="muted" style="font-size:11px">${q} unidades</div></span><div class="bar-track"><div class="bar-fill" style="width:${(v / topMax) * 100}%"></div></div><b class="num" style="text-align:right">${cop(v)}</b></div>`).join('')}</div></div></div>
      </div>`);
  }

  // ---------- Tablas genéricas ----------
  function viewTabla(page, key, action) {
    const t = D.tablas[key];
    const money = t.money || [];
    const cell = (v, i) => (i === t.status ? pillFor(v) : money.includes(i) ? `<span class="num">${cop(v)}</span>` : esc(v));
    shell(page, `
      <div class="toolbar"><label class="search" style="display:flex;width:300px;background:var(--surface)">${ic('search', 16)}<input placeholder="Buscar" aria-label="Buscar en la tabla"></label><div class="spacer"></div><button class="btn">Exportar</button></div>
      <div class="card"><div class="table-wrap"><table class="t">
        <thead><tr>${t.cols.map((c, i) => `<th class="${money.includes(i) ? 'r' : ''}">${c}</th>`).join('')}</tr></thead>
        <tbody>${t.rows.map((r) => `<tr>${r.map((v, i) => `<td class="${money.includes(i) ? 'r' : ''}">${i === 0 ? `<b>${cell(v, i)}</b>` : cell(v, i)}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div></div>`, action ? `<button class="btn btn-primary">${ic('plus', 16)} ${action}</button>` : '');
  }

  // ---------- Administración ----------
  function viewAdmin() {
    const blocks = [
      ['table', 'Salones y mesas', 'Dibuja el plano de cada salón'], ['print', 'Impresoras y comandas', 'Qué se imprime en barra y en cocina'],
      ['users', 'Usuarios y roles', 'Permisos de meseros, cajeros y cocina'], ['cash', 'Caja y turnos', 'Una sola caja, con apertura por turno'],
      ['card', 'Medios de pago', 'Efectivo, datáfono, Nequi, Daviplata'], ['doc', 'Factura electrónica', 'Resolución DIAN y numeración'],
      ['heart', 'Clubify Fidelización', 'Conexión con las tarjetas de la wallet'],
      ['gear', 'Preferencias', 'Propina sugerida, moneda, impuestos'],
    ];
    shell('admin', `<div class="stats" style="grid-template-columns:repeat(auto-fit,minmax(240px,1fr))">${blocks.map(([i, t, d]) => `<button class="stat" style="text-align:left;display:flex;gap:14px;align-items:flex-start;cursor:pointer"><span class="choice-ico" style="width:40px;height:40px;border-radius:12px;flex:none">${ic(i, 20)}</span><span><b style="font-size:15px">${t}</b><div class="muted" style="margin-top:4px">${d}</div></span></button>`).join('')}</div>`);
  }

  // ======================= ROUTER =======================
  const PAGES = {
    salon: viewSalon, ventas: viewVentas, caja: viewCaja, 'top-meseros': viewTopMeseros,
    productos: viewProductos, clientes: viewClientes, cocina: viewCocina, indicadores: viewIndicadores, admin: viewAdmin,
    facturas: () => viewTabla('facturas', 'facturas', 'Nueva factura'),
    propinas: () => viewTabla('propinas', 'propinas'),
    descuentos: () => viewTabla('descuentos', 'descuentos', 'Nuevo descuento'),
    inventario: () => viewTabla('inventario', 'inventario', 'Conteo de inventario'),
    proveedores: () => viewTabla('proveedores', 'proveedores', 'Nuevo proveedor'),
    gastos: () => viewTabla('gastos', 'gastos', 'Nuevo gasto'),
    finanzas: () => viewTabla('finanzas', 'finanzas'),
  };
  Object.assign(PAGES, window.EXTRA_PAGES || {});
  // Preferencias del negocio: opciones del sistema que se encienden o apagan.
  PAGES['adm-preferencias'] = function viewPreferencias() {
    const on = !!D.config.serviciosYProductos;
    shell('adm-preferencias', `<div class="two">
      <div class="card"><div class="card-head"><h3>Cuenta con servicios y productos</h3><button class="sw ${on ? 'on' : ''}" id="pf-sp" data-perm="admin.ver" aria-label="Servicios y productos"></button></div>
        <div class="card-body" style="display:flex;flex-direction:column;gap:10px">
          <p style="margin:0;line-height:1.5">Para negocios como un cowork: cada cuenta se divide en <b>Servicios</b> (horas de oficina, salas, puestos) y <b>Productos</b> (café, comida). <b>La propina solo se calcula sobre los productos.</b></p>
          <div class="inv-alert ${on ? 'ok' : 'info'}">${on ? 'Activado: en las mesas aparece "+ Servicio por horas" y la cuenta sale en dos secciones.' : 'Desactivado: todas las cuentas son de productos.'}</div>
          <div class="inv-sub" style="margin:6px 0 0">Servicios que se cobran por hora · IVA 19%</div>
          ${D.servicios.map((x) => `<div class="mov"><span>${x.nombre}</span><b class="num">${cop(x.precio)}</b></div>`).join('')}
        </div></div>
      <div class="card"><div class="card-head"><h3>Venta</h3></div><div class="card-body" style="display:flex;flex-direction:column;gap:10px">
        <div class="toggle-row"><div><b>Pedir número de personas al abrir mesa</b></div><button class="sw on" onclick="this.classList.toggle('on')" aria-label="Activar"></button></div>
        <div class="toggle-row"><div><b>Abrir cajón de dinero al cobrar en efectivo</b></div><button class="sw on" onclick="this.classList.toggle('on')" aria-label="Activar"></button></div>
        <div class="toggle-row"><div><b>Propina sugerida</b><small>Voluntaria, máximo 10%</small></div><b>10%</b></div>
      </div></div></div>`, window.UI.back);
    const sw = document.getElementById('pf-sp');
    sw.onclick = () => { D.config.serviciosYProductos = !D.config.serviciosYProductos; PAGES['adm-preferencias'](); toast(`Cuenta con servicios y productos ${D.config.serviciosYProductos ? 'activada' : 'desactivada'}`); };
  };

  // Lo que usan las pantallas de pages2.js.
  window.C = { logoHTML: () => logo(), resumenCaja, rankingMeseros, falta, dobleCuenta: () => !!D.config.serviciosYProductos, D, cop, esc, ic, pillFor, shell, toast, initials, avColor, $app, $modal, PAGES, route, registrarVenta, precioDe };

  function route() {
    $modal.innerHTML = '';
    const h = location.hash.replace(/^#\/?/, '');
    // Negocio con Facturación habilitada que aún no la configuró: primero el asistente de Empezar desde cero.
    if (window.NEGOCIO_NUEVO && h !== 'master') return window.ALTA.view();
    if (h.startsWith('f/')) { const pg = h.slice(2); if (!window.ROL.puedeVer(pg)) return window.ROL.sinPermiso(pg); return (PAGES[pg] || viewSalon)(); }
    if (h === 'inicio') return viewInicio();
    if (h === 'master') return window.AUTO.master();
    if (h === 'fidelizacion') return viewFidelizacion();
    return viewLogin();
  }
  window.addEventListener('hashchange', route);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $modal.innerHTML = ''; });
  route();
})();
