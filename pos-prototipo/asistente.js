// Asistente IA: botón flotante abajo a la derecha que abre un chat con estilo de WhatsApp.
// Prototipo visual: responde con los datos del prototipo (ventas, caja, mesas, inventario, meseros),
// sin conexión a un modelo. Respeta los permisos del rol (permiso "asistente" y los de cada dato).
(function () {
  const chat = []; // { yo, html, hora }
  let abierto = false, escribiendo = false;
  const hora = () => new Date().toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit' });
  const C = () => window.C, D = () => window.C.D;
  const can = (p) => window.ROL.can(p);
  const norm = (t) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const SUGERENCIAS = ['¿Cómo van las ventas hoy?', '¿Quién es el mesero que más vende?', '¿Qué mesas siguen abiertas?', '¿Cómo va la caja?', '¿Qué está por acabarse?', '¿Cuántos documentos DIAN me quedan?'];

  // ---------- Respuestas con los datos del prototipo ----------
  function responder(q) {
    const t = norm(q), cop = C().cop, d = D();
    const sinPermiso = (p) => `No tengo permiso para mostrarte eso con tu rol (${window.ROL.ROLES[window.ROL.yo().rol].nombre}). Falta: "${p}". El gerente lo activa en Roles y permisos.`;
    if (/mesero|vende mas|quien vende|ranking|top/.test(t)) {
      if (!can('ventas.topMeseros')) return sinPermiso('Ver el top de ventas de los meseros');
      const r = C().rankingMeseros('hoy');
      if (!r.length) return 'Hoy todavía no hay ventas cobradas por meseros.';
      return `🏆 <b>Top de meseros hoy</b><br>${r.slice(0, 3).map((x, i) => `${['🥇', '🥈', '🥉'][i]} ${x.nombre}: <b>${cop(x.vendido)}</b> en ${x.ventas} ${x.ventas === 1 ? 'venta' : 'ventas'}`).join('<br>')}<br><br>${r[0].nombre} lleva el ${r[0].pct}% de lo vendido. <a href="#/f/top-meseros">Ver el ranking completo</a>`;
    }
    if (/caja|cuadr|arqueo|faltante|sobrante|cierre/.test(t)) {
      if (!can('caja.ver')) return sinPermiso('Ver la caja');
      const r = C().resumenCaja(''), neto = r.sobrante - r.faltante;
      const mal = r.medios.filter((m) => m.contado !== m.sistema);
      return `💰 <b>Caja principal</b><br>Según sistema: <b>${cop(r.totSistema)}</b><br>Contado: <b>${cop(r.totContado)}</b><br>${neto === 0 ? '✅ Cuadra exacto.' : neto > 0 ? `⚠️ Sobran <b>${cop(neto)}</b>.` : `❌ Faltan <b>${cop(-neto)}</b>.`}${mal.length ? `<br>No cuadran: ${mal.map((m) => `${m.m} (${m.contado - m.sistema > 0 ? '+' : '−'}${cop(Math.abs(m.contado - m.sistema))})`).join(', ')}.` : ''}<br><a href="#/f/caja">Ir a Caja y arqueos</a>`;
    }
    if (/mesa|abierta|pendiente|sin cobrar/.test(t)) {
      if (!can('mesas.ver')) return sinPermiso('Ver las mesas');
      const ab = d.mesas.filter((m) => m.estado === 'ocupada');
      if (!ab.length) return '✅ No hay mesas abiertas en este momento.';
      const lentas = ab.filter((m) => m.min >= 60);
      return `🍽️ Hay <b>${ab.length} mesas abiertas</b> por <b>${cop(ab.reduce((a, m) => a + C().falta(m.n), 0))}</b>.<br>${ab.slice(0, 6).map((m) => `• Mesa ${m.n}: ${cop(C().falta(m.n))} · ${m.mesero || 'sin mesero'} · ${m.min < 60 ? m.min + ' min' : Math.floor(m.min / 60) + ':' + String(m.min % 60).padStart(2, '0')}`).join('<br>')}${ab.length > 6 ? `<br>… y ${ab.length - 6} más.` : ''}${lentas.length ? `<br><br>⏰ Llevan más de 1 hora: ${lentas.map((m) => 'mesa ' + m.n).join(', ')}.` : ''}`;
    }
    if (/inventario|agot|acab|minimo|stock|falta/.test(t)) {
      if (!can('inv.ver')) return sinPermiso('Ver el inventario');
      const b = window.INV ? window.INV.bajos() : [];
      if (!b.length) return '📦 Todo el inventario está por encima del mínimo.';
      return `📦 <b>${b.length} artículos</b> están en el mínimo o por debajo:<br>${b.slice(0, 6).map((x) => `• ${x.nombre}: ${x.stock <= 0 ? '<b>agotado</b>' : x.existencia} (mínimo ${x.minimo})`).join('<br>')}<br><a href="#/f/inventario">Ir al inventario</a>`;
    }
    if (/dian|factura|documento|paquete/.test(t)) {
      if (!can('fe.ver')) return sinPermiso('Ver la factura electrónica');
      const f = d.feDocs, dias = Math.floor(f.disponibles / (f.consumoMes / 30));
      return `🧾 Te quedan <b>${f.disponibles} documentos</b> electrónicos (POS y facturas). Gastas unos ${f.consumoMes} al mes, así que alcanzan para unos <b>${dias} días</b>.${dias < 20 ? '<br>⚠️ Conviene comprar un paquete pronto.' : ''}<br><a href="#/f/adm-fe">Ver paquetes de documentos</a>`;
    }
    if (/propina/.test(t)) {
      if (!can('ventas.ver')) return sinPermiso('Ver ventas, propinas y descuentos');
      const p = d.ventas.filter((v) => v.estado === 'Cerrada').reduce((a, v) => a + (v.propina || 0), 0);
      return `💚 Hoy van <b>${cop(p)}</b> en propinas registradas en las ventas cobradas.`;
    }
    if (/venta|vend|como vamos|como voy|hoy|plata|dinero/.test(t)) {
      if (!can('ventas.ver')) return sinPermiso('Ver ventas, propinas y descuentos');
      const a = d.arqueo, tot = Object.values(a.ventas).reduce((x, y) => x + y, 0);
      const medios = Object.entries(a.ventas).sort((x, y) => y[1] - x[1]);
      const ab = d.mesas.filter((m) => m.estado === 'ocupada');
      return `📈 <b>Hoy llevas ${cop(tot)}</b> cobrados.<br>${medios.slice(0, 3).map(([m, v]) => `• ${m}: ${cop(v)}`).join('<br>')}<br>Y hay ${cop(ab.reduce((x, m) => x + C().falta(m.n), 0))} en ${ab.length} mesas abiertas por cobrar.`;
    }
    if (/cliente|fiel|volver|no han vuelto/.test(t)) {
      if (!can('clientes')) return sinPermiso('Ver clientes');
      return '👥 8 clientes con más de 10 compras no vienen hace más de 30 días. La de más valor es Daniela Ruiz ($ 389.000). Desde Clubify Fidelización les puedes mandar un premio para que vuelvan.';
    }
    if (/hola|buenas|buenos/.test(t)) return `¡Hola, ${window.ROL.yo().nombre.split(' ')[0]}! 👋 Pregúntame por las ventas, la caja, las mesas, el inventario o los meseros.`;
    return `Todavía no sé responder eso en este prototipo. Puedo ayudarte con:<br>${SUGERENCIAS.map((s) => `• ${s}`).join('<br>')}`;
  }

  // ---------- Interfaz ----------
  let $root;
  function montar() {
    if ($root) return;
    $root = document.createElement('div');
    $root.id = 'ia-root';
    document.body.appendChild($root);
  }
  const visible = () => location.hash.startsWith('#/f/') && window.ROL && can('asistente');
  function pintar() {
    montar();
    if (!visible()) { $root.innerHTML = ''; return; }
    const ic = C().ic, yo = window.ROL.yo().nombre.split(' ')[0];
    const burbujas = chat.length ? chat.map((m) => `<div class="ia-msg ${m.yo ? 'yo' : ''}"><div class="ia-b">${m.html}<span class="ia-h">${m.hora}${m.yo ? ' <i>✓✓</i>' : ''}</span></div></div>`).join('')
      : `<div class="ia-msg"><div class="ia-b">¡Hola, ${yo}! 👋 Soy el asistente de Clubify. Pregúntame cómo van las ventas, la caja, las mesas, el inventario o los meseros.<span class="ia-h">${hora()}</span></div></div>`;
    $root.innerHTML = `
      ${abierto ? `<section class="ia-chat" role="dialog" aria-label="Asistente IA">
        <header class="ia-top"><span class="ia-av">${ic('star', 18)}</span><div class="ia-tt"><b>Asistente Clubify</b><small>${escribiendo ? 'escribiendo…' : 'en línea'}</small></div><button class="ia-x" id="ia-cerrar" aria-label="Cerrar el chat">${ic('x', 18)}</button></header>
        <div class="ia-body" id="ia-body"><div class="ia-dia">HOY</div>${burbujas}${escribiendo ? '<div class="ia-msg"><div class="ia-b ia-typing"><span></span><span></span><span></span></div></div>' : ''}</div>
        <div class="ia-sug">${SUGERENCIAS.map((s) => `<button data-ia-sug="${s}">${s}</button>`).join('')}</div>
        <form class="ia-in" id="ia-form"><input id="ia-q" placeholder="Escribe un mensaje" autocomplete="off" aria-label="Pregunta para el asistente"><button class="ia-send" aria-label="Enviar">${ic('send', 18)}</button></form>
      </section>` : ''}
      <button class="ia-fab ${abierto ? 'on' : ''}" id="ia-fab" aria-label="${abierto ? 'Cerrar' : 'Abrir'} el asistente IA" title="Asistente IA">${abierto ? ic('x', 24) : '<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-12.3 7.5L3 21l2-5.5A8.5 8.5 0 1 1 21 11.5z"/><path d="M8.5 11h.01M12 11h.01M15.5 11h.01"/></svg>'}</button>`;
    const body = document.getElementById('ia-body'); if (body) body.scrollTop = body.scrollHeight;
    document.getElementById('ia-fab').onclick = () => { abierto = !abierto; pintar(); if (abierto) document.getElementById('ia-q').focus(); };
    if (!abierto) return;
    document.getElementById('ia-cerrar').onclick = () => { abierto = false; pintar(); };
    document.getElementById('ia-form').onsubmit = (e) => { e.preventDefault(); enviar(document.getElementById('ia-q').value); };
    $root.querySelectorAll('[data-ia-sug]').forEach((b) => (b.onclick = () => enviar(b.dataset.iaSug)));
    // Los enlaces dentro del chat navegan y dejan el chat abierto.
    $root.querySelectorAll('.ia-b a').forEach((a) => (a.onclick = () => setTimeout(pintar, 50)));
  }
  function enviar(texto) {
    const q = String(texto || '').trim();
    if (!q || escribiendo) return;
    chat.push({ yo: true, html: C().esc(q), hora: hora() });
    escribiendo = true; pintar();
    setTimeout(() => {
      escribiendo = false; chat.push({ yo: false, html: responder(q), hora: hora() }); pintar();
      const i = document.getElementById('ia-q'); if (i) i.focus();
    }, 700);
  }
  window.addEventListener('hashchange', () => setTimeout(pintar, 0));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && abierto && !document.querySelector('#modal-root .overlay')) { abierto = false; pintar(); } });
  window.IA = { pintar, responder };
})();
