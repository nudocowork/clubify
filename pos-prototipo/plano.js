// Editor del plano (pizarra): espacios (pisos, terraza, balcón…), mesas por capacidad y forma,
// y elementos fijos (barra, paredes, entrada, ventanal). Se arrastran con el mouse o el dedo.
// Lo que se arma aquí es el mismo plano que usan los meseros en "Salón y mesas".
(function () {
  const W = 720, H = 460, GRID = 10;
  const FORMAS = [['square', 'Cuadrada'], ['round', 'Redonda'], ['oval', 'Ovalada'], ['rect', 'Rectangular']];
  const PUESTOS = [2, 4, 6, 8, 10];
  const ELEMENTOS = [['bar', 'Barra', 240, 46], ['wall', 'Pared', 200, 12], ['door', 'Entrada', 120, 36], ['win', 'Ventanal', 220, 8]];
  const PRESETS = ['Piso 1', 'Piso 2', 'Piso 3', 'Terraza', 'Balcón', 'Barra', 'Oficinas', 'Sala VIP', 'Jardín'];

  // Tamaño de la mesa según puestos y forma (en unidades del lienzo de 720 × 460).
  function medida(forma, p) {
    const k = PUESTOS.indexOf(p) < 0 ? 1 : PUESTOS.indexOf(p);
    if (forma === 'round') return [64 + k * 16, 64 + k * 16];
    if (forma === 'square') return [64 + k * 16, 64 + k * 16];
    if (forma === 'oval') return [96 + k * 28, 64 + k * 12];
    return [96 + k * 34, 60 + k * 6];
  }
  // Sillas alrededor de la mesa, repartidas sobre una elipse un poco más grande que la mesa.
  const snap = (v) => Math.round(v / GRID) * GRID;
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

  // El plano queda fijo. Solo el gerente lo edita: trabaja sobre un borrador y al confirmar se aplica.
  let zona = null, sel = null, pal = { p: 4, f: 'square' }, editando = false, draft = null;
  const copia = (D) => JSON.parse(JSON.stringify({ mesas: D.mesas, salones: D.salones, muros: D.muros }));

  function render() {
    const { shell, ic, D, toast, $app } = window.C;
    const C = window.C;
    const puede = window.ROL.can('plano.editar');
    if (editando && !puede) { editando = false; draft = null; }
    const M = editando ? draft : D;
    if (!editando) sel = null;
    if (!zona || !M.salones.some((s) => s.id === zona)) zona = M.salones[0].id;
    M.mesas.forEach((m) => { if (!m.puestos) m.puestos = m.forma === 'rect' || m.forma === 'oval' ? 6 : m.forma === 'round' ? 4 : 2; });
    const mesas = M.mesas.filter((m) => m.salon === zona);
    const muros = (M.muros[zona] = M.muros[zona] || []);
    const actual = M.salones.find((s) => s.id === zona);
    const mSel = sel && sel.t === 'mesa' ? M.mesas.find((m) => m.n === sel.n) : null;
    const eSel = sel && sel.t === 'muro' ? muros[sel.i] : null;

    const lienzo = `${muros.map(([t, x, y, w, h, k], i) => `<div class="p-muro ${k} ed-muro ${eSel && sel.i === i ? 'sel' : ''}" data-muro="${i}" style="left:${x / 7.2}%;top:${y / 4.6}%;width:${w / 7.2}%;height:${h / 4.6}%">${k === 'win' || k === 'wall' ? '' : C.esc(t)}</div>`).join('')}
      ${mesas.map((m) => { const p = m.puestos || 4; const est = m.estado === 'libre' ? 'libre' : m.cocina || 'despachado'; return `<div class="p-mesa v2 ${m.forma} ${m.estado === 'libre' ? 'libre' : 'ocupada'} ed-mesa ${mSel && mSel.n === m.n ? 'sel' : ''}" data-mesa-ed="${m.n}" style="left:${m.x / 7.2}%;top:${m.y / 4.6}%;width:${m.w / 7.2}%;height:${m.h / 4.6}%">${window.mesaTop(m, `<b>${C.esc(String(m.n))}</b><span class="p-lbl">${m.puestos || 4} puestos</span>`)}</div>`; }).join('')}`;

    const panel = mSel ? `<div class="card-head"><h3>Mesa ${C.esc(String(mSel.n))}</h3>${mSel.estado === 'ocupada' ? '<span class="pill p-warn">Ocupada</span>' : '<span class="pill p-mute">Libre</span>'}</div><div class="card-body pz-form">
        <div class="field"><label for="pz-n">Número o nombre</label><input class="input" id="pz-n" value="${C.esc(String(mSel.n))}"></div>
        <div class="field"><label>Puestos</label><div class="pz-chips">${PUESTOS.map((p) => `<button class="${(mSel.puestos || 4) === p ? 'on' : ''}" data-ps="${p}">${p}</button>`).join('')}</div></div>
        <div class="field"><label>Forma</label><div class="pz-chips">${FORMAS.map(([k, t]) => `<button class="${mSel.forma === k ? 'on' : ''}" data-fm="${k}" title="${t}"><span class="pz-ico ${k}"></span>${t}</button>`).join('')}</div></div>
        <div class="inv-grid"><div class="field"><label for="pz-mw">Ancho</label><input class="input num" id="pz-mw" type="number" min="50" max="300" step="10" value="${mSel.w}"></div><div class="field"><label for="pz-mh">Alto</label><input class="input num" id="pz-mh" type="number" min="50" max="300" step="10" value="${mSel.h}"></div></div>
        <div class="field"><label for="pz-z">Espacio</label><select class="select" id="pz-z">${M.salones.map((s) => `<option value="${s.id}" ${s.id === mSel.salon ? 'selected' : ''}>${C.esc(s.nombre)}</option>`).join('')}</select></div>
        <button class="btn" id="pz-del" style="color:var(--bad)">${ic('trash', 16)} Eliminar mesa</button></div>`
      : eSel ? `<div class="card-head"><h3>${{ bar: 'Barra', wall: 'Pared', door: 'Entrada', win: 'Ventanal' }[eSel[5]]}</h3></div><div class="card-body pz-form">
        ${eSel[5] === 'bar' || eSel[5] === 'door' ? `<div class="field"><label for="pz-t">Texto</label><input class="input" id="pz-t" value="${C.esc(eSel[0])}"></div>` : ''}
        <div class="inv-grid"><div class="field"><label for="pz-w">Ancho</label><input class="input num" id="pz-w" type="number" min="8" max="720" step="10" value="${eSel[3]}"></div><div class="field"><label for="pz-h">Alto</label><input class="input num" id="pz-h" type="number" min="6" max="460" step="2" value="${eSel[4]}"></div></div>
        <button class="btn" id="pz-delm" style="color:var(--bad)">${ic('trash', 16)} Eliminar</button></div>`
      : !editando ? `<div class="card-head"><h3>Plano del negocio</h3><span class="pill p-ok">🔒 Fijo</span></div><div class="card-body" style="display:flex;flex-direction:column;gap:10px;line-height:1.5">
        ${M.salones.map((z) => `<div class="mov"><span>${C.esc(z.nombre)}</span><b>${M.mesas.filter((m) => m.salon === z.id).length} mesas</b></div>`).join('')}
        ${D.planoInfo ? `<p class="muted" style="margin:0;font-size:12px">Última modificación: ${C.esc(D.planoInfo.por)} · ${D.planoInfo.hora}</p>` : ''}
        ${puede ? '<p class="muted" style="margin:0">Toca <b>Editar plano</b> para agregar, quitar, mover o cambiar el tamaño de las mesas. Al terminar, confirma y el plano vuelve a quedar fijo.</p>' : '<div class="role-lock"><b>🔒 Solo el gerente modifica el plano.</b><span>Puedes verlo, pero no cambiarlo.</span></div>'}</div>`
      : `<div class="card-head"><h3>Cómo se usa</h3></div><div class="card-body" style="display:flex;flex-direction:column;gap:8px;line-height:1.5">
        <p style="margin:0">1. Elige el espacio arriba (o crea uno: piso, terraza, balcón…).</p><p style="margin:0">2. Escoge puestos y forma, y toca <b>Agregar mesa</b>.</p>
        <p style="margin:0">3. Arrastra las mesas y los elementos para ubicarlos.</p><p style="margin:0">4. Toca una mesa para cambiar su número, puestos, forma o espacio.</p>
        <div class="inv-alert info">Los cambios se ven de una vez en <a href="#/f/salon">Salón y mesas</a>.</div>
        <div class="field" style="margin-top:6px"><label for="pz-zn">Nombre de este espacio</label><input class="input" id="pz-zn" value="${C.esc(actual.nombre)}"></div>
        <button class="btn" id="pz-zdel" style="color:var(--bad)">Eliminar este espacio</button></div>`;

    shell('adm-mesas', `
      <div class="toolbar"><div class="tabs">${M.salones.map((s) => `<button class="${s.id === zona ? 'on' : ''}" data-zona="${s.id}">${C.esc(s.nombre)} <span class="inv-count">${M.mesas.filter((m) => m.salon === s.id).length}</span></button>`).join('')}</div>
        ${editando ? `<button class="btn btn-sm" id="pz-znew">${ic('plus', 14)} Agregar espacio</button>` : ''}</div>
      ${editando ? '<div class="inv-alert info" style="margin-bottom:12px"><b>Editando el plano.</b> Los cambios no se ven en el salón hasta que toques <b>Confirmar plano</b>.</div>' : ''}
      <div class="pz-wrap">
        <div>
          ${editando ? `<div class="card pz-tools">
            <div class="pz-tool"><span>Puestos</span><div class="pz-chips">${PUESTOS.map((p) => `<button class="${pal.p === p ? 'on' : ''}" data-pp="${p}">${p}</button>`).join('')}</div></div>
            <div class="pz-tool"><span>Forma</span><div class="pz-chips">${FORMAS.map(([k, t]) => `<button class="${pal.f === k ? 'on' : ''}" data-pf="${k}" title="${t}"><span class="pz-ico ${k}"></span>${t}</button>`).join('')}</div></div>
            <button class="btn btn-primary" id="pz-add">${ic('plus', 16)} Agregar mesa de ${pal.p}</button>
            <div class="pz-tool"><span>Elementos</span><div class="pz-chips">${ELEMENTOS.map(([k, t]) => `<button data-el="${k}">+ ${t}</button>`).join('')}</div></div>
          </div>` : ''}
          <section class="floor p-floor-wrap"><div class="p-floor ${editando ? 'ed-floor' : 'ed-fijo'}" id="pz-board">${lienzo}</div></section>
        </div>
        <aside class="card pz-panel">${panel}</aside>
      </div>`, editando ? '<button class="btn" id="pz-cancel">Cancelar</button><button class="btn btn-primary" id="pz-ok">✓ Confirmar plano</button>'
        : `${window.UI.back}<a class="btn" href="#/f/salon" style="text-decoration:none">Ver en el salón</a>${puede ? `<button class="btn btn-primary" id="pz-edit">${ic('gear', 16)} Editar plano</button>` : ''}`);
    const ed = document.getElementById('pz-edit'); if (ed) ed.onclick = () => { draft = copia(D); editando = true; sel = null; render(); };
    const cc = document.getElementById('pz-cancel'); if (cc) cc.onclick = () => { editando = false; draft = null; render(); toast('Cambios descartados: el plano sigue como estaba'); };
    const okb = document.getElementById('pz-ok'); if (okb) okb.onclick = () => {
      // Una mesa que se ocupó mientras se editaba no puede desaparecer del plano: perdería su cuenta.
      const perdidas = D.mesas.filter((r) => r.estado === 'ocupada' && !draft.mesas.some((m) => String(m.n) === String(r.n)));
      if (perdidas.length) return toast(`No se puede confirmar: ${perdidas.map((m) => 'la mesa ' + m.n).join(', ')} tiene una cuenta abierta. Déjala en el plano o cóbrala primero.`);
      // Las mesas ocupadas conservan su cuenta y su estado actual al aplicar el borrador.
      draft.mesas.forEach((m) => { const real = D.mesas.find((x) => String(x.n) === String(m.n)); if (real && real.estado !== 'libre') Object.assign(m, { estado: real.estado, personas: real.personas, min: real.min, mesero: real.mesero, cocina: real.cocina, cuenta: real.cuenta }); });
      D.mesas = draft.mesas; D.salones = draft.salones; D.muros = draft.muros;
      D.planoInfo = { por: window.ROL.yo().nombre, hora: new Date().toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) };
      editando = false; draft = null; render(); toast(`Plano confirmado por ${D.planoInfo.por}. Queda fijo para todos.`);
    };
    if (!editando) { $app.querySelectorAll('[data-zona]').forEach((b) => (b.onclick = () => { zona = b.dataset.zona; render(); })); return; }

    // ---- Espacios ----
    $app.querySelectorAll('[data-zona]').forEach((b) => (b.onclick = () => { zona = b.dataset.zona; sel = null; render(); }));
    document.getElementById('pz-znew').onclick = () => {
      const libres = PRESETS.filter((p) => !M.salones.some((s) => s.nombre === p));
      C.$modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:480px" role="dialog" aria-modal="true" aria-labelledby="zn-t">
        <div class="modal-head"><h2 id="zn-t">Agregar espacio</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
        <div class="inv-mbody"><div class="pz-chips">${libres.map((p) => `<button data-pre="${p}">${p}</button>`).join('')}</div>
          <div class="field"><label for="zn-n">Nombre</label><input class="input" id="zn-n" placeholder="Ej.: Piso 2, Terraza, Balcón"></div><div id="zn-e"></div></div>
        <div class="modal-foot"><button class="btn" data-x>Cancelar</button><button class="btn btn-primary" id="zn-ok">Crear espacio</button></div></div></div>`;
      const cerrar = () => (C.$modal.innerHTML = '');
      C.$modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = cerrar));
      C.$modal.querySelectorAll('[data-pre]').forEach((b) => (b.onclick = () => { document.getElementById('zn-n').value = b.dataset.pre; }));
      document.getElementById('zn-ok').onclick = () => {
        const n = document.getElementById('zn-n').value.trim();
        if (!n) return (document.getElementById('zn-e').innerHTML = '<div class="inv-alert bad">Escribe el nombre del espacio.</div>');
        if (M.salones.some((s) => s.nombre.toLowerCase() === n.toLowerCase())) return (document.getElementById('zn-e').innerHTML = '<div class="inv-alert bad">Ya existe un espacio con ese nombre.</div>');
        const id = 'z' + Date.now().toString(36);
        M.salones.push({ id, nombre: n }); M.muros[id] = [];
        zona = id; sel = null; cerrar(); render(); toast(`Espacio "${n}" creado. Agrégale mesas.`);
      };
    };
    const zn = document.getElementById('pz-zn'); if (zn) zn.onchange = () => { const v = zn.value.trim(); if (v) { actual.nombre = v; render(); toast('Nombre del espacio actualizado'); } };
    const zd = document.getElementById('pz-zdel'); if (zd) zd.onclick = () => {
      if (M.salones.length === 1) return toast('Debe quedar al menos un espacio');
      if (mesas.some((m) => m.estado === 'ocupada')) return toast('No se puede eliminar: hay mesas ocupadas en este espacio');
      M.mesas = M.mesas.filter((m) => m.salon !== zona); M.salones = M.salones.filter((s) => s.id !== zona); delete M.muros[zona];
      M.mesas = M.mesas; zona = M.salones[0].id; sel = null; render(); toast('Espacio eliminado');
    };

    // ---- Paleta ----
    $app.querySelectorAll('[data-pp]').forEach((b) => (b.onclick = () => { pal.p = +b.dataset.pp; render(); }));
    $app.querySelectorAll('[data-pf]').forEach((b) => (b.onclick = () => { pal.f = b.dataset.pf; render(); }));
    document.getElementById('pz-add').onclick = () => {
      const [w, h] = medida(pal.f, pal.p);
      // Primer lugar libre recorriendo la pizarra.
      const choca = (x, y) => mesas.some((m) => x < m.x + m.w + 40 && x + w + 40 > m.x && y < m.y + m.h + 40 && y + h + 40 > m.y) || muros.some(([, mx, my, mw, mh]) => x < mx + mw && x + w > mx && y < my + mh && y + h > my);
      let pos = null;
      for (let y = 30; y + h <= H - 10 && !pos; y += 20) for (let x = 30; x + w <= W - 10 && !pos; x += 20) if (!choca(x, y)) pos = [x, y];
      if (!pos) return toast('No hay espacio libre en la pizarra: mueve o elimina mesas');
      const n = Math.max(0, ...M.mesas.map((m) => (Number.isFinite(+m.n) ? +m.n : 0))) + 1;
      M.mesas.push({ n, salon: zona, estado: 'libre', forma: pal.f, puestos: pal.p, x: pos[0], y: pos[1], w, h });
      sel = { t: 'mesa', n }; render(); toast(`Mesa ${n} para ${pal.p} agregada`);
    };
    $app.querySelectorAll('[data-el]').forEach((b) => (b.onclick = () => {
      const [k, t, w, h] = ELEMENTOS.find((e) => e[0] === b.dataset.el);
      muros.push([t, snap((W - w) / 2), snap(H - h - 20), w, h, k]);
      sel = { t: 'muro', i: muros.length - 1 }; render();
    }));

    // ---- Panel de la mesa o elemento seleccionado ----
    if (mSel) {
      const n = document.getElementById('pz-n');
      n.onchange = () => {
        const v = n.value.trim(), nv = /^\d+$/.test(v) ? +v : v;
        if (!v) return render();
        if (mSel.estado !== 'libre') { toast('Esta mesa tiene una cuenta abierta: cámbiale el número cuando esté libre'); return render(); }
        if (M.mesas.some((m) => m !== mSel && String(m.n) === String(nv))) { toast(`Ya existe la mesa ${v}`); return render(); }
        mSel.n = nv; sel = { t: 'mesa', n: nv }; render();
      };
      const resize = () => { const [w, h] = medida(mSel.forma, mSel.puestos || 4); mSel.w = w; mSel.h = h; mSel.x = clamp(mSel.x, 0, W - w); mSel.y = clamp(mSel.y, 0, H - h); };
      $app.querySelectorAll('[data-ps]').forEach((b) => (b.onclick = () => { mSel.puestos = +b.dataset.ps; resize(); render(); }));
      $app.querySelectorAll('[data-fm]').forEach((b) => (b.onclick = () => { mSel.forma = b.dataset.fm; resize(); render(); }));
      document.getElementById('pz-mw').onchange = (e) => { mSel.w = clamp(+e.target.value || mSel.w, 50, 300); mSel.x = clamp(mSel.x, 0, W - mSel.w); render(); };
      document.getElementById('pz-mh').onchange = (e) => { mSel.h = clamp(+e.target.value || mSel.h, 50, 300); mSel.y = clamp(mSel.y, 0, H - mSel.h); render(); };
      document.getElementById('pz-z').onchange = (e) => { mSel.salon = e.target.value; zona = mSel.salon; render(); toast(`Mesa ${mSel.n} pasó a ${M.salones.find((s) => s.id === zona).nombre}`); };
      document.getElementById('pz-del').onclick = () => {
        if (mSel.estado === 'ocupada') return toast('No se puede eliminar una mesa ocupada. Cóbrala o cámbiala de mesa primero.');
        M.mesas.splice(M.mesas.indexOf(mSel), 1); sel = null; render(); toast('Mesa eliminada');
      };
    }
    if (eSel) {
      const t = document.getElementById('pz-t'); if (t) t.onchange = () => { eSel[0] = t.value; render(); };
      document.getElementById('pz-w').onchange = (e) => { eSel[3] = clamp(+e.target.value || eSel[3], 8, W); eSel[1] = clamp(eSel[1], 0, W - eSel[3]); render(); };
      document.getElementById('pz-h').onchange = (e) => { eSel[4] = clamp(+e.target.value || eSel[4], 6, H); eSel[2] = clamp(eSel[2], 0, H - eSel[4]); render(); };
      document.getElementById('pz-delm').onclick = () => { muros.splice(sel.i, 1); sel = null; render(); };
    }

    // ---- Arrastrar en la pizarra (mouse o dedo) ----
    const board = document.getElementById('pz-board');
    board.querySelectorAll('[data-mesa-ed], [data-muro]').forEach((el) => {
      el.onpointerdown = (e) => {
        e.preventDefault();
        const esMesa = el.hasAttribute('data-mesa-ed');
        const obj = esMesa ? M.mesas.find((m) => String(m.n) === el.dataset.mesaEd) : muros[+el.dataset.muro];
        const get = () => (esMesa ? [obj.x, obj.y, obj.w, obj.h] : [obj[1], obj[2], obj[3], obj[4]]);
        const [x0, y0, w, h] = get(), r = board.getBoundingClientRect(), k = W / r.width;
        const sx = e.clientX, sy = e.clientY; let movio = false;
        el.setPointerCapture(e.pointerId); el.classList.add('drag');
        el.onpointermove = (ev) => {
          const dx = (ev.clientX - sx) * k, dy = (ev.clientY - sy) * k;
          if (Math.abs(dx) + Math.abs(dy) > 3) movio = true;
          const nx = clamp(snap(x0 + dx), 0, W - w), ny = clamp(snap(y0 + dy), 0, H - h);
          if (esMesa) { obj.x = nx; obj.y = ny; } else { obj[1] = nx; obj[2] = ny; }
          el.style.left = nx / 7.2 + '%'; el.style.top = ny / 4.6 + '%';
        };
        el.onpointerup = () => {
          el.onpointermove = null; el.onpointerup = null; el.classList.remove('drag');
          sel = esMesa ? { t: 'mesa', n: obj.n } : { t: 'muro', i: +el.dataset.muro };
          render();
          if (movio) toast(esMesa ? `Mesa ${obj.n} ubicada` : 'Elemento ubicado');
        };
      };
    });
    board.onpointerdown = (e) => { if (e.target === board) { sel = null; render(); } };
  }

  window.EXTRA_PAGES['adm-mesas'] = render;
  window.EXTRA_TITLES['adm-mesas'] = ['Salones y mesas', 'Administración'];
})();

// Mesa vista desde arriba con sus sillas (estilo aprobado por Jhon, 8-dic-2026).
// Devuelve las sillas (alrededor) y la tapa; el contenido va dentro de la tapa.
window.mesaTop = function (m, contenido) {
  const forma = m.forma || 'square';
  const p = m.puestos || (forma === 'rect' || forma === 'oval' ? 6 : forma === 'round' ? 4 : 2);
  const sillas = [];
  const silla = (estilo, lado) => sillas.push(`<i class="p-silla ${lado}" style="${estilo}"></i>`);
  if (forma === 'round') {
    for (let i = 0; i < p; i++) {
      const a = (i / p) * 2 * Math.PI - Math.PI / 2 + (p % 2 ? 0 : Math.PI / p) * (p > 4 ? 1 : 0);
      const x = 50 + 41 * Math.cos(a), y = 50 + 41 * Math.sin(a);
      silla(`left:${x}%;top:${y}%;transform:translate(-50%,-50%) rotate(${(a * 180) / Math.PI + 90}deg)`, 'r');
    }
  } else {
    const ancho = m.w >= m.h;
    let lados;
    if (forma === 'square') lados = p <= 2 ? { l: 1, r: 1 } : { t: Math.ceil(p / 4), b: Math.floor(p / 4) || 1, l: Math.ceil((p - 2 * Math.ceil(p / 4)) / 2) || 1, r: Math.floor((p - 2 * Math.ceil(p / 4)) / 2) || 1 };
    else lados = ancho ? { t: Math.ceil(p / 2), b: Math.floor(p / 2) } : { l: Math.ceil(p / 2), r: Math.floor(p / 2) };
    Object.entries(lados).forEach(([lado, k]) => {
      for (let i = 0; i < k; i++) {
        const c = 16 + 68 * (i + 0.5) / k, largo = Math.min(30, 68 / k - 5);
        if (lado === 't' || lado === 'b') silla(`left:${c - largo / 2}%;width:${largo}%;${lado === 't' ? 'top' : 'bottom'}:1%;height:17%`, lado);
        else silla(`top:${c - largo / 2}%;height:${largo}%;${lado === 'l' ? 'left' : 'right'}:1%;width:17%`, lado);
      }
    });
  }
  return `${sillas.join('')}<span class="p-top">${contenido}</span>`;
};
