// Automatizaciones de WhatsApp: avisos internos (campanita) y por WhatsApp a números elegidos.
// El módulo lo enciende el equipo de Clubify en el Master Admin, según si el negocio lo contrató.
// Reglas: mesa con mucho tiempo, stock en el mínimo (aviso inmediato) y reporte diario de faltantes.
(function () {
  const KEY = 'clubify2-auto-v1', MKEY = 'clubify2-master-v1';

  // ---------- Master Admin (plataforma) ----------
  const masterSeed = window.masterSeed;
  let M;
  try { M = JSON.parse(localStorage.getItem(MKEY)) || masterSeed(); } catch (e) { M = masterSeed(); }
  // Guardados viejos: se completan con el país, la cuenta y los clientes de Fidelización; se quitan los que no venían de Fidelización.
  { const base = masterSeed().negocios; M.negocios = M.negocios.filter((n) => base.some((x) => x.id === n.id)); base.forEach((x) => { const n = M.negocios.find((y) => y.id === x.id); if (!n) M.negocios.push(x); else ['pais', 'cuenta', 'usuarios', 'clientes'].forEach((k) => { if (n[k] === undefined) n[k] = x[k]; }); }); }
  // Por ahora Facturación solo existe en Colombia.
  const PAISES_FACT = ['Colombia'];
  M.negocios.forEach((n) => { if (!PAISES_FACT.includes(n.pais)) n.facturacion = false; });
  const saveM = () => { try { localStorage.setItem(MKEY, JSON.stringify(M)); } catch (e) { /* memoria */ } };
  const activo = () => !!(M.negocios.find((n) => n.id === window.NEGOCIO_ID) || {}).automatizaciones;

  // ---------- Estado del negocio ----------
  const seed = () => ({
    numeros: window.PERFIL ? [{ id: 'n1', nombre: `${window.PERFIL.gerente.nombre} (gerente)`, numero: window.PERFIL.gerente.cel || '' }] : [
      { id: 'n1', nombre: 'Jhon Arias (dueño)', numero: '+57 300 412 8890' },
      { id: 'n2', nombre: 'Sofía Mejía (compras)', numero: '+57 311 208 4471' },
    ],
    reglas: {
      mesa: { on: true, minutos: 60, interna: true, wa: true, a: ['n1'] },
      stock: { on: true, interna: true, wa: true, a: [window.PERFIL ? 'n1' : 'n2'] },
      reporte: { on: true, hora: '21:00', wa: true, a: window.PERFIL ? ['n1'] : ['n1', 'n2'] },
      cierre: { on: true, wa: true, a: ['n1'] },
    },
    avisos: [],
    alertados: null, // productos/ingredientes que ya avisaron y siguen en el mínimo
    mesasAvisadas: {},
    faltantesDia: [], // todo lo que llegó al mínimo hoy, para el reporte
  });
  let S;
  try { S = JSON.parse(localStorage.getItem(KEY)) || seed(); } catch (e) { S = seed(); }
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { /* memoria */ } };
  // Reglas nuevas que no estaban guardadas.
  if (!S.reglas.cierre) S.reglas.cierre = { on: true, wa: true, a: [S.numeros[0] ? S.numeros[0].id : 'n1'] };
  const hora = () => new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
  const negocio = () => (window.C ? window.C.D.negocio.nombre : 'Nudo Coffee');
  const durTxt = (m) => { const h = Math.floor(m / 60), r = m % 60; return m < 60 ? `${m} minutos` : r ? `${h}:${String(r).padStart(2, '0')} horas` : `${h} ${h === 1 ? 'hora' : 'horas'}`; };
  const numerosDe = (ids) => S.numeros.filter((n) => ids.includes(n.id));

  // Crea un aviso: interno (campanita) y/o WhatsApp a los números de la regla.
  function avisar(tipo, titulo, texto, regla) {
    if (!activo() || !regla.on) return;
    const a = { id: 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), tipo, titulo, texto, hora: hora(), leido: false, interna: regla.interna !== false, wa: regla.wa ? numerosDe(regla.a).map((n) => n.nombre) : [] };
    S.avisos.unshift(a); S.avisos = S.avisos.slice(0, 60); save();
    if (window.C) { window.C.toast(`🔔 ${titulo}`); refrescarCampana(); }
  }

  // ---------- Reglas ----------
  const msgMesa = (n, min) => `⏰ ${negocio()}: la mesa ${n} tiene más de ${durTxt(S.reglas.mesa.minutos)} abierta (${Math.floor(min / 60) ? `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}` : min + ' min'}). Se recomienda atenderlos.`;
  function revisarMesas(mesas) {
    const r = S.reglas.mesa;
    if (!activo() || !r.on) return;
    mesas.filter((m) => m.estado === 'ocupada' && m.min >= r.minutos && !S.mesasAvisadas[m.n]).forEach((m) => {
      S.mesasAvisadas[m.n] = true;
      avisar('Mesa', `Mesa ${m.n} lleva más de ${durTxt(r.minutos)}`, msgMesa(m.n, m.min), r);
    });
    save();
  }

  const msgStock = (b) => `📦 ${negocio()}: ${b.stock <= 0 ? `se acabó ${b.nombre}` : `quedan ${b.existencia} de ${b.nombre}`} (mínimo ${b.minimo}). Hagan el pedido.`;
  // Se llama después de cada cambio de inventario. Avisa una sola vez por cruce del mínimo;
  // cuando la existencia vuelve a subir del mínimo, el aviso se rearma.
  function chequearStock() {
    if (!window.INV) return;
    const bajos = window.INV.bajos();
    if (S.alertados === null) { S.alertados = Object.fromEntries(bajos.map((b) => [b.key, true])); S.faltantesDia = bajos.map((b) => b.key); save(); return; }
    const keys = new Set(bajos.map((b) => b.key));
    Object.keys(S.alertados).forEach((k) => { if (!keys.has(k)) delete S.alertados[k]; });
    bajos.filter((b) => !S.alertados[b.key]).forEach((b) => {
      S.alertados[b.key] = true;
      if (!S.faltantesDia.includes(b.key)) S.faltantesDia.push(b.key);
      avisar('Stock', `${b.nombre} llegó al mínimo`, msgStock(b), S.reglas.stock);
    });
    save();
  }

  function textoReporte() {
    const bajos = window.INV ? window.INV.bajos() : [];
    const hoy = new Date().toLocaleDateString('es-CO', { day: 'numeric', month: 'long' });
    const lineas = bajos.length ? bajos.map((b) => `• ${b.nombre}: ${b.stock <= 0 ? 'agotado' : b.existencia} (mínimo ${b.minimo})`).join('\n') : '• Todo está por encima del mínimo.';
    return `📋 Reporte de faltantes · ${hoy}\n${negocio()}\n\n${lineas}\n\nHoy llegaron al mínimo ${S.faltantesDia.length} ${S.faltantesDia.length === 1 ? 'artículo' : 'artículos'}. Revisa el inventario en Clubify para hacer los pedidos.`;
  }
  function enviarReporte(prueba) {
    const r = S.reglas.reporte;
    if (!activo() || !r.on) return window.C.toast('El reporte diario está apagado');
    avisar('Reporte', `Reporte de faltantes${prueba ? ' (prueba)' : ''}`, textoReporte(), { ...r, interna: true });
  }

  // ---------- Resumen del cierre de caja ----------
  // Lo arma la pantalla de Caja (window.C.resumenCaja) y sale por WhatsApp a los números de la regla.
  const pesos = (v) => '$' + Math.round(Math.abs(v)).toLocaleString('es-CO');
  const signo = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + pesos(v);
  function textoCierre(r) {
    const medios = r.medios.map((m) => { const d = m.contado - m.sistema; return `${d === 0 ? '✅' : d < 0 ? '❌' : '⚠️'} ${m.m}: ${pesos(m.sistema)} → ${pesos(m.contado)}${d === 0 ? ' (cuadró)' : d < 0 ? ` (faltan ${pesos(d)})` : ` (sobran ${pesos(d)})`}`; }).join('\n');
    const movs = r.movimientos.length ? r.movimientos.map((m) => `• ${signo(m.v)} ${m.d} (${m.t.toLowerCase()}, ${m.h})`).join('\n') : '• Sin ingresos ni egresos de caja';
    const ok = r.medios.filter((m) => m.contado === m.sistema).map((m) => m.m), mal = r.medios.filter((m) => m.contado !== m.sistema).map((m) => m.m);
    const neto = r.sobrante - r.faltante;
    return `🧾 *Cierre de caja* · ${negocio()}
${r.caja} · ${r.fecha}
Abrió: ${r.abre} (${r.desde}) · Cerró: ${r.cierra} (${r.hora})

💰 *Total cobrado hoy (con propina): ${pesos(r.vendido)}*
Propinas: ${pesos(r.propinas)}
Ventas sin propina: ${pesos(r.vendido - r.propinas)}

*Por medio de pago* (sistema → contado)
${medios}

*Efectivo esperado*: base ${pesos(r.base)} + ventas ${pesos(r.ventasEfectivo)} ${r.mov >= 0 ? '+' : '−'} movimientos ${pesos(r.mov)} = ${pesos(r.esperadoEfectivo)}
*Movimientos de caja*
${movs}

*Resultado*
Cuadraron: ${ok.length ? ok.join(', ') : 'ninguno'}
No cuadraron: ${mal.length ? mal.join(', ') : 'ninguno'}
➕ Sobrante: ${pesos(r.sobrante)}
➖ Faltante: ${pesos(r.faltante)}
= Neto: ${signo(neto)} ${neto === 0 ? '(cuadró exacto)' : neto > 0 ? '(sobra dinero)' : '(falta dinero)'}
Total según sistema ${pesos(r.totSistema)} · contado ${pesos(r.totContado)}

${r.abiertas.n ? `⚠️ *Quedó pendiente*\n• ${r.abiertas.n} ${r.abiertas.n === 1 ? 'mesa abierta' : 'mesas abiertas'} sin cobrar: ${pesos(r.abiertas.total)} (${r.abiertas.lista})` : '✅ No quedaron mesas abiertas'}
🧾 Documentos DIAN disponibles: ${r.docs}
${r.top.length ? `🏆 Top meseros hoy: ${r.top.map((t, i) => `${i + 1}. ${t.nombre} ${pesos(t.vendido)}`).join(' · ')}` : ''}${r.comentario ? `\n📝 Comentario: ${r.comentario}` : ''}`;
  }
  const destinosCierre = () => (activo() && S.reglas.cierre.on && S.reglas.cierre.wa ? numerosDe(S.reglas.cierre.a) : []);
  function enviarCierre(r, prueba) {
    const texto = textoCierre(r);
    if (!activo() || !S.reglas.cierre.on) return [];
    avisar('Cierre', `Cierre de caja · neto ${signo(r.sobrante - r.faltante)}${prueba ? ' (prueba)' : ''}`, texto, { ...S.reglas.cierre, interna: true });
    return destinosCierre();
  }

  // ---------- Campanita en la barra superior ----------
  const noLeidos = () => S.avisos.filter((a) => !a.leido).length;
  const campana = () => (!activo() || !window.ROL.can('avisos.ver') ? '' : `<div class="bell-wrap"><button class="bell" id="bell" aria-label="Avisos" title="Avisos de automatizaciones">${window.C.ic('bell', 18)}${noLeidos() ? `<span class="bell-n">${noLeidos()}</span>` : ''}</button><div class="bell-panel" id="bell-panel" hidden></div></div>`);
  const tipoCls = { Mesa: 'p-warn', Stock: 'p-bad', Reporte: 'p-info', Cierre: 'p-ok' };
  function panelHTML() {
    return `<div class="bell-h"><b>Avisos</b><button class="btn btn-sm btn-ghost" id="bell-read">Marcar todo leído</button></div>
      ${S.avisos.length ? S.avisos.slice(0, 8).map((a) => `<div class="bell-i ${a.leido ? '' : 'new'}"><div class="bell-t"><span class="pill ${tipoCls[a.tipo]}">${a.tipo}</span><span class="muted">${a.hora}</span></div><b>${a.titulo}</b>${a.wa.length ? `<small class="muted">WhatsApp a ${a.wa.join(', ')}</small>` : ''}</div>`).join('') : '<p class="muted" style="padding:12px 14px;margin:0">Sin avisos todavía.</p>'}
      <a class="bell-all" href="#/f/automatizaciones" data-auto-tab="avisos">Ver todos los avisos</a>`;
  }
  function bindCampana() {
    const b = document.getElementById('bell');
    if (!b) return;
    const p = document.getElementById('bell-panel');
    b.onclick = (e) => { e.stopPropagation(); p.hidden = !p.hidden; if (!p.hidden) { p.innerHTML = panelHTML(); wire(); } };
    const wire = () => {
      p.querySelector('#bell-read').onclick = (e) => { e.stopPropagation(); S.avisos.forEach((a) => (a.leido = true)); save(); refrescarCampana(); p.innerHTML = panelHTML(); wire(); };
      p.querySelector('[data-auto-tab]').onclick = () => { tab = 'avisos'; p.hidden = true; };
    };
    document.addEventListener('click', (e) => { if (!e.target.closest('.bell-wrap')) p.hidden = true; });
  }
  function refrescarCampana() {
    const b = document.getElementById('bell');
    if (!b) return;
    const n = noLeidos(), badge = b.querySelector('.bell-n');
    if (n && badge) badge.textContent = n; else if (n) b.insertAdjacentHTML('beforeend', `<span class="bell-n">${n}</span>`); else if (badge) badge.remove();
  }

  // ---------- Pantalla del negocio ----------
  let tab = 'reglas';
  const waTxt = (t) => window.C.esc(t).replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
  const burbuja = (t) => `<div class="wa"><div class="wa-h">${window.C.ic('phone', 14)} WhatsApp · Clubify</div><div class="wa-b">${waTxt(t)}<span class="wa-time">${hora()} ✓✓</span></div></div>`;
  const chips = (regla, k) => `<div class="auto-to">${S.numeros.map((n) => `<label class="auto-chip ${regla.a.includes(n.id) ? 'on' : ''}"><input type="checkbox" data-to="${k}|${n.id}" ${regla.a.includes(n.id) ? 'checked' : ''} data-perm="automatizaciones">${n.nombre}<small>${n.numero}</small></label>`).join('')}</div>`;
  const sw = (on, k) => `<button class="sw ${on ? 'on' : ''}" data-rule="${k}" aria-label="Encender o apagar" data-perm="automatizaciones"></button>`;

  function pantalla() {
    const { shell, ic, $app, toast } = window.C;
    if (!activo()) {
      return shell('automatizaciones', `<div class="card auto-off"><div class="choice-ico" style="margin:0 auto">${ic('bell', 28)}</div>
        <h2>Automatizaciones de WhatsApp no está contratado</h2>
        <p>Con este servicio Clubify te avisa por WhatsApp y dentro del sistema cuando una mesa lleva mucho tiempo, cuando un producto llega a su mínimo, te manda cada día un reporte de faltantes y el resumen de cada cierre de caja.</p>
        <p class="muted">Lo activa el equipo de Clubify. Escríbenos para contratarlo.</p></div>`);
    }
    const r = S.reglas, bajos = window.INV ? window.INV.bajos() : [];
    const ej = bajos.find((b) => /coca/i.test(b.nombre)) || bajos[0] || { nombre: 'Coca-Cola 400 ml', existencia: '20 und', minimo: '20 und', stock: 20 };
    const tabs = [['reglas', 'Reglas'], ['avisos', `Avisos enviados (${S.avisos.length})`], ['numeros', 'Números de WhatsApp']];
    const body = {
      reglas: () => `<div class="auto-grid">
        <div class="card auto-card"><div class="card-head"><div><h3>⏰ Mesa con mucho tiempo</h3><div class="muted" style="font-size:12px">Avisa cuando una mesa ocupada pasa el tiempo límite.</div></div>${sw(r.mesa.on, 'mesa')}</div>
          <div class="card-body"><div class="field"><label for="am-min">Avisar cuando una mesa lleve más de</label><select class="select" id="am-min" data-perm="automatizaciones">${[30, 45, 60, 75, 90, 120].map((v) => `<option value="${v}" ${v === r.mesa.minutos ? 'selected' : ''}>${v < 60 ? v + ' minutos' : `${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`}</option>`).join('')}</select></div>
          <label class="inv-sc"><input type="checkbox" data-ch="mesa|interna" ${r.mesa.interna ? 'checked' : ''} data-perm="automatizaciones"> Aviso interno (campanita)</label>
          <label class="inv-sc"><input type="checkbox" data-ch="mesa|wa" ${r.mesa.wa ? 'checked' : ''} data-perm="automatizaciones"> WhatsApp a:</label>${chips(r.mesa, 'mesa')}
          ${burbuja(msgMesa(4, 72))}<button class="btn btn-sm" data-test="mesa" data-perm="automatizaciones">Probar ahora</button></div></div>
        <div class="card auto-card"><div class="card-head"><div><h3>📦 Stock en el mínimo</h3><div class="muted" style="font-size:12px">Avisa apenas un producto o ingrediente llega a su stock mínimo.</div></div>${sw(r.stock.on, 'stock')}</div>
          <div class="card-body"><div class="inv-alert ${bajos.length ? 'bad' : 'ok'}">${bajos.length ? `Ahora hay <b>${bajos.length}</b> en el mínimo o por debajo: ${bajos.slice(0, 4).map((b) => b.nombre.toLowerCase()).join(', ')}${bajos.length > 4 ? '…' : '.'}` : 'Todo está por encima del mínimo.'} Los mínimos se ponen en <a href="#/f/inventario">Inventario</a>.</div>
          <label class="inv-sc"><input type="checkbox" data-ch="stock|interna" ${r.stock.interna ? 'checked' : ''} data-perm="automatizaciones"> Aviso interno (campanita)</label>
          <label class="inv-sc"><input type="checkbox" data-ch="stock|wa" ${r.stock.wa ? 'checked' : ''} data-perm="automatizaciones"> WhatsApp a:</label>${chips(r.stock, 'stock')}
          ${burbuja(msgStock(ej))}<button class="btn btn-sm" data-test="stock" data-perm="automatizaciones">Probar ahora</button></div></div>
        <div class="card auto-card"><div class="card-head"><div><h3>📋 Reporte diario de faltantes</h3><div class="muted" style="font-size:12px">Cada día a la misma hora, todo lo que falta.</div></div>${sw(r.reporte.on, 'reporte')}</div>
          <div class="card-body"><div class="field"><label for="ar-h">Enviar todos los días a las</label><input class="input" type="time" id="ar-h" value="${r.reporte.hora}" data-perm="automatizaciones"></div>
          <div class="muted" style="font-size:12px">Próximo reporte: hoy a las ${new Date('2000-01-01T' + r.reporte.hora).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' })}</div>
          <label class="inv-sc"><input type="checkbox" data-ch="reporte|wa" ${r.reporte.wa ? 'checked' : ''} data-perm="automatizaciones"> WhatsApp a:</label>${chips(r.reporte, 'reporte')}
          ${burbuja(textoReporte())}<button class="btn btn-sm btn-primary" data-test="reporte" data-perm="automatizaciones">Enviar reporte ahora (prueba)</button></div></div>
        <div class="card auto-card"><div class="card-head"><div><h3>🧾 Resumen del cierre de caja</h3><div class="muted" style="font-size:12px">Cuando alguien finaliza el arqueo, llega todo: lo vendido, qué cuadró y qué no, sobrantes, faltantes y lo que quedó pendiente.</div></div>${sw(r.cierre.on, 'cierre')}</div>
          <div class="card-body"><label class="inv-sc"><input type="checkbox" data-ch="cierre|wa" ${r.cierre.wa ? 'checked' : ''} data-perm="automatizaciones"> WhatsApp a:</label>${chips(r.cierre, 'cierre')}
          <div class="muted" style="font-size:12px">Así llegaría si se cerrara la caja ahora:</div>
          ${window.C.resumenCaja ? burbuja(textoCierre(window.C.resumenCaja(''))) : ''}<button class="btn btn-sm" data-test="cierre" data-perm="automatizaciones">Enviar prueba ahora</button></div></div>
      </div>`,
      avisos: () => S.avisos.length ? `<div class="card"><div class="card-body" style="padding-top:4px;padding-bottom:4px">${S.avisos.map((a) => `<div class="auto-log"><div class="bell-t"><span class="pill ${tipoCls[a.tipo]}">${a.tipo}</span><b>${a.titulo}</b><span class="muted" style="margin-left:auto">${a.hora}</span></div>
          <div class="auto-msg">${waTxt(a.texto)}</div>
          <div class="auto-meta">${a.interna ? '<span class="pill p-mute">🔔 Interno</span>' : ''}${a.wa.length ? `<span class="pill p-ok">WhatsApp → ${a.wa.join(', ')}</span>` : '<span class="pill p-mute">Sin WhatsApp</span>'}</div></div>`).join('')}</div></div>`
        : '<div class="card placeholder"><b>Aún no hay avisos</b><p>Aparecen aquí cuando una mesa pasa el tiempo límite, cuando algo llega a su mínimo o cuando sale el reporte diario. Prueba con los botones de Reglas.</p></div>',
      numeros: () => `<div class="two"><div class="card"><div class="card-head"><h3>Números que reciben avisos</h3></div><div class="card-body" style="padding-top:4px;padding-bottom:4px">${S.numeros.map((n) => `<div class="mov"><span><b>${n.nombre}</b><div class="muted num">${n.numero}</div></span><button class="btn btn-sm btn-ghost" data-ndel="${n.id}" data-perm="automatizaciones">Quitar</button></div>`).join('')}</div></div>
        <div class="card"><div class="card-head"><h3>Agregar número</h3></div><div class="card-body" style="display:flex;flex-direction:column;gap:12px">
          <div class="field"><label for="nn-n">Nombre o cargo</label><input class="input" id="nn-n" placeholder="Ej.: Jefe de cocina"></div>
          <div class="field"><label for="nn-t">Número de WhatsApp</label><input class="input num" id="nn-t" inputmode="tel" placeholder="+57 300 000 0000"></div><div id="nn-err"></div>
          <button class="btn btn-primary" id="nn-ok" data-perm="automatizaciones">Agregar número</button>
          <p class="muted" style="margin:0;font-size:12px">Los avisos salen desde el WhatsApp del negocio conectado en Clubify.</p></div></div></div>`,
    };
    shell('automatizaciones', `<div class="toolbar"><div class="tabs">${tabs.map(([k, t]) => `<button class="${k === tab ? 'on' : ''}" data-at="${k}">${t}</button>`).join('')}</div><div class="spacer"></div><span class="pill p-ok"><span class="dot"></span>Servicio activo · Plan Pro</span></div>${body[tab]()}`);
    $app.querySelectorAll('[data-at]').forEach((b) => (b.onclick = () => { tab = b.dataset.at; pantalla(); }));
    $app.querySelectorAll('[data-rule]').forEach((b) => (b.onclick = () => { const k = b.dataset.rule; r[k].on = !r[k].on; save(); pantalla(); toast(`Aviso ${r[k].on ? 'encendido' : 'apagado'}`); }));
    $app.querySelectorAll('[data-ch]').forEach((c) => (c.onchange = () => { const [k, f] = c.dataset.ch.split('|'); r[k][f] = c.checked; save(); }));
    $app.querySelectorAll('[data-to]').forEach((c) => (c.onchange = () => { const [k, id] = c.dataset.to.split('|'); r[k].a = c.checked ? [...new Set([...r[k].a, id])] : r[k].a.filter((x) => x !== id); save(); pantalla(); }));
    const am = document.getElementById('am-min'); if (am) am.onchange = () => { r.mesa.minutos = +am.value; S.mesasAvisadas = {}; save(); pantalla(); toast(`Avisará cuando una mesa pase ${durTxt(r.mesa.minutos)}`); };
    const ah = document.getElementById('ar-h'); if (ah) ah.onchange = () => { r.reporte.hora = ah.value; save(); pantalla(); toast(`El reporte saldrá todos los días a las ${ah.value}`); };
    $app.querySelectorAll('[data-test]').forEach((b) => (b.onclick = () => {
      const k = b.dataset.test;
      if (!r[k].on) return toast('Enciende el aviso para probarlo');
      if (k === 'mesa') avisar('Mesa', 'Mesa 4 lleva más de ' + durTxt(r.mesa.minutos) + ' (prueba)', msgMesa(4, r.mesa.minutos + 12), r.mesa);
      if (k === 'stock') avisar('Stock', `${ej.nombre} llegó al mínimo (prueba)`, msgStock(ej), r.stock);
      if (k === 'reporte') enviarReporte(true);
      if (k === 'cierre') enviarCierre(window.C.resumenCaja(''), true);
    }));
    $app.querySelectorAll('[data-ndel]').forEach((b) => (b.onclick = () => { const id = b.dataset.ndel; S.numeros = S.numeros.filter((n) => n.id !== id); Object.values(r).forEach((x) => (x.a = x.a.filter((y) => y !== id))); save(); pantalla(); }));
    const nn = document.getElementById('nn-ok'); if (nn) nn.onclick = () => {
      const nombre = document.getElementById('nn-n').value.trim(), raw = document.getElementById('nn-t').value.replace(/[^\d+]/g, '');
      const dig = raw.replace(/^\+?57/, '').replace(/\D/g, '');
      const fail = (t) => (document.getElementById('nn-err').innerHTML = `<div class="inv-alert bad">${t}</div>`);
      if (!nombre) return fail('Escribe el nombre o cargo.');
      if (!/^3\d{9}$/.test(dig)) return fail('Escribe un celular colombiano de 10 dígitos que empiece por 3.');
      const numero = `+57 ${dig.slice(0, 3)} ${dig.slice(3, 6)} ${dig.slice(6)}`;
      if (S.numeros.some((n) => n.numero === numero)) return fail('Ese número ya está en la lista.');
      S.numeros.push({ id: 'n' + Date.now().toString(36), nombre, numero }); save(); pantalla(); toast(`${nombre} agregado`);
    };
  }

  // ---------- Documentos DIAN: lo que nos cuesta MATIAS (bolsa Casa de Software) y lo que ganamos ----------
  // Propuesta MATIAS API, 10-nov-2026: bolsa anual compartida entre todos los NIT, vence al año, sin IVA (Art. 476-21 ET).
  const BOLSAS = [[5000, 220000], [10000, 400000], [30000, 630000], [50000, 850000], [150000, 2250000], [300000, 3900000]];
  let bolsa = 10000;
  function docsMargen() {
    const { cop } = window.C, P = window.C.D.feDocs.paquetes, [bq, bv] = BOLSAS.find((b) => b[0] === bolsa), cu = bv / bq;
    // Comisión aproximada de la pasarela (Wompi): 2,65 % + $ 700 + IVA por cada compra de un negocio.
    const pasarela = (v) => Math.round((v * 0.0265 + 700) * 1.19);
    return `<div class="card mg"><div class="card-head"><div><h3>Documentos DIAN · costo y ganancia</h3><div class="muted" style="font-size:12px">Precio de venta = lo que paga cada negocio (como Fudo). Costo = bolsa MATIAS API Casa de Software.</div></div>
      <label class="mg-b">Bolsa MATIAS que compramos <select id="mg-bolsa">${BOLSAS.map(([q, v]) => `<option value="${q}" ${q === bolsa ? 'selected' : ''}>${q.toLocaleString('es-CO')} docs · ${cop(v)} al año (${cop(v / q)} c/u)</option>`).join('')}</select></label></div>
      <div class="table-wrap"><table class="t"><thead><tr><th>Paquete</th><th class="r">Precio de venta</th><th class="r">Por documento</th><th class="r">Costo MATIAS</th><th class="r">Pasarela (aprox.)</th><th class="r">Ganancia</th><th class="r">Margen</th></tr></thead><tbody>
      ${P.map(([q, v]) => { const c = Math.round(q * cu), w = pasarela(v), g = v - c - w; return `<tr><td><b>${q.toLocaleString('es-CO')}</b> documentos</td><td class="r num">${cop(v)}</td><td class="r num">${cop(Math.round(v / q * 10) / 10)}</td><td class="r num">${cop(c)}</td><td class="r num">${cop(w)}</td><td class="r num"><b>${cop(g)}</b></td><td class="r"><span class="pill ${g / v >= 0.5 ? 'p-ok' : g / v >= 0.25 ? 'p-warn' : 'p-bad'}">${Math.round((g / v) * 100)}%</span></td></tr>`; }).join('')}
      </tbody></table></div>
      <div class="card-body mg-notas"><div><b>Certificado de firma por negocio:</b> ${cop(104000)} al año por cada NIT (1 a 99 NIT). La bolsa desde 10.000 documentos regala el primero.</div>
        <div><b>Meta para mantener la tarifa:</b> 3 negocios (NIT distintos al de Clubify) habilitados en el año.</div>
        <div><b>Ojo:</b> la bolsa de MATIAS vence al año y no se acumula (solo hasta 20 % si se renueva antes). Los paquetes que vende Clubify no vencen: comprar la bolsa según el consumo real de todos los negocios.</div></div></div>`;
  }

  // ---------- Master Admin de Clubify ----------
  // Estado del arranque de Facturación de cada negocio y cómo entrar a él.
  const arranque = (n) => {
    if (!n.facturacion) return `<span class="muted">${PAISES_FACT.includes(n.pais) ? 'Sin activar' : 'No disponible'}</span>`;
    const ok = window.ALTA.configurado(n.id), act = n.id === window.NEGOCIO_ID;
    return `<div class="ms-arr">${ok ? '<span class="pill p-ok">Configurada</span>' : '<span class="pill p-warn">Sin configurar</span>'}${act ? '<small class="muted">Abierto ahora</small>' : ''}
      <button class="btn btn-sm ${ok ? '' : 'btn-primary'}" data-entrar="${n.id}">${ok ? 'Entrar' : 'Configurar'}</button>${ok && n.id !== 'nudo' ? `<button class="btn btn-sm btn-ghost" data-reiniciar="${n.id}">Reiniciar</button>` : ''}</div>`;
  };
  const entrar = (id, alta) => window.irNegocio(id, alta ? '#/alta' : '#/f/salon');
  function master() {
    const { $app, toast, ic } = window.C;
    const mods = [['fidelizacion', 'Fidelización'], ['facturacion', 'Facturación'], ['automatizaciones', 'Automatizaciones']];
    $app.innerHTML = `<header class="topbar-simple master-top"><div style="display:flex;align-items:center;gap:12px"><span class="master-badge">Master Admin</span><b>Clubify · equipo interno</b></div><a class="btn" href="#/inicio">Volver al negocio</a></header>
      <main class="chooser" style="max-width:1180px">
        <h1>Negocios y servicios contratados</h1>
        <p>Son las mismas cuentas de Clubify Fidelización. <b>Facturación</b> se activa a mano sobre esa misma cuenta (no se crea otro negocio, ni usuarios, ni clientes) y por ahora solo para negocios en Colombia. Al apagar <b>Automatizaciones de WhatsApp</b>, el negocio deja de recibir avisos.</p>
        <div class="card"><div class="table-wrap"><table class="t"><thead><tr><th>Negocio</th><th>País</th><th>Plan</th>${mods.map(([, t]) => `<th style="text-align:center">${t}</th>`).join('')}<th>WhatsApp</th><th class="r">Mensajes</th><th style="min-width:150px">Arranque</th></tr></thead><tbody>
        ${M.negocios.map((n) => `<tr><td><b>${n.nombre}</b><div class="muted" style="font-size:12px">${n.ciudad}</div></td><td>${n.pais || '—'}</td><td><span class="pill p-mute">${n.plan}</span></td>
          ${mods.map(([k]) => k === 'facturacion' && !PAISES_FACT.includes(n.pais) ? `<td style="text-align:center"><button class="sw" disabled aria-label="Facturación no disponible en ${n.pais}" title="Por ahora solo en Colombia"></button><div class="muted" style="font-size:11px">Solo Colombia</div></td>` : `<td style="text-align:center"><button class="sw ${n[k] ? 'on' : ''}" data-m="${n.id}|${k}" aria-label="${k} de ${n.nombre}"></button></td>`).join('')}
          <td>${n.wa ? `<span class="pill p-ok">${n.wa}</span>` : '<span class="muted">Sin conectar</span>'}</td><td class="r num">${n.automatizaciones ? n.mensajes : '—'}</td><td>${arranque(n)}</td></tr>`).join('')}
        </tbody></table></div></div>
        <p class="muted" style="margin-top:12px">Este panel lo ve solo el equipo de Clubify, no los negocios.</p>
        ${docsMargen()}
      </main><span class="proto-tag">PROTOTIPO VISUAL</span>`;
    const mb = document.getElementById('mg-bolsa'); if (mb) mb.onchange = () => { bolsa = +mb.value; master(); };
    $app.querySelectorAll('[data-entrar]').forEach((b) => (b.onclick = () => entrar(b.dataset.entrar, !window.ALTA.configurado(b.dataset.entrar))));
    $app.querySelectorAll('[data-reiniciar]').forEach((b) => (b.onclick = () => {
      const id = b.dataset.reiniciar, n = M.negocios.find((x) => x.id === id);
      window.ROL.autorizar({ titulo: `¿Empezar ${n.nombre} desde cero?`, detalle: 'Se borran sus mesas, ventas, inventario, usuarios y configuración de Facturación, y se abre otra vez el asistente.', boton: 'Sí, empezar de nuevo', peligro: true }, () => {
        ['perfil', 'inventario-v4', 'roles-v7', 'auto-v1', 'alta-borrador', 'guia-abierta', 'fijados', 'plegados'].forEach((k) => window.lsRaw.del(`clubify2-${id}::${k}`));
        entrar(id, true);
      });
    }));
    $app.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => {
      const [id, k] = b.dataset.m.split('|'), n = M.negocios.find((x) => x.id === id);
      if (k === 'facturacion' && !PAISES_FACT.includes(n.pais)) return toast('Clubify Facturación por ahora solo está disponible en Colombia');
      n[k] = !n[k]; saveM(); master();
      toast(k === 'facturacion' && n[k] ? `${n.nombre}: Facturación activada en su misma cuenta. Al entrar, el negocio la configura.` : `${n.nombre}: ${mods.find((m) => m[0] === k)[1]} ${n[k] ? 'activado' : 'desactivado'}`);
    }));
  }

  chequearStock();
  window.AUTO = { activo, revisarMesas, chequearStock, campana, bindCampana, master, textoCierre, enviarCierre, destinosCierre, waTxt: (t) => waTxt(t) };
  window.EXTRA_PAGES.automatizaciones = pantalla;
  window.EXTRA_TITLES.automatizaciones = ['Automatizaciones de WhatsApp', 'Operación'];
})();
