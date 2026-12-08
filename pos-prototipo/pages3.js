// Integraciones: impresoras térmicas y factura electrónica DIAN. Solo visual.
(function () {
  const P = window.EXTRA_PAGES, T = window.EXTRA_TITLES;
  T['adm-impresion'] = ['Impresoras', 'Administración'];
  T['adm-fe'] = ['Factura electrónica DIAN', 'Administración'];
  T['adm-apps'] = ['Integraciones', 'Administración'];

  // ======================= IMPRESORAS =======================
  // El navegador no puede mandar órdenes directas a una impresora térmica (ESC/POS),
  // por eso el diseño asume un conector pequeño instalado en el computador de la caja.
  const IMPRESORAS = [
    { id: 1, nombre: 'Barra', modelo: 'Epson TM-T20III', con: 'Red', dir: '192.168.1.40', papel: '80 mm', areas: ['Café', 'Bebidas'], estado: 'ok', cajon: false, copias: 1 },
    { id: 2, nombre: 'Cocina', modelo: 'Epson TM-T88VI', con: 'Red', dir: '192.168.1.41', papel: '80 mm', areas: ['Cocina', 'Panadería', 'Postres'], estado: 'ok', cajon: false, copias: 1 },
    { id: 3, nombre: 'Caja', modelo: 'Xprinter XP-80C', con: 'USB', dir: 'PC Caja · USB001', papel: '80 mm', areas: ['Tickets', 'Facturas', 'Arqueos'], estado: 'papel', cajon: true, copias: 1 },
  ];
  const EST = { ok: ['Conectada', 'p-ok'], papel: ['Sin papel', 'p-warn'], off: ['Desconectada', 'p-bad'] };
  let ticketTipo = 'comanda';

  // Las plantillas de comanda, precuenta y documentos DIAN viven en tickets.js.
  const ticket = (tipo, num) => window.TICKETS.render(tipo, num);

  function impresoras() {
    const { shell, ic, toast, $app } = window.C;
    const { card, trow } = window.UI;
    const conIcon = { Red: 'layers', USB: 'box', Bluetooth: 'phone' };
    shell('adm-impresion', `
      <div class="card" style="display:flex;align-items:center;gap:16px;padding:16px 18px;margin-bottom:18px;flex-wrap:wrap">
        <span class="choice-ico" style="width:44px;height:44px;border-radius:12px;flex:none">${ic('print', 22)}</span>
        <div style="flex:1;min-width:220px"><b style="font-size:15px">Conector de impresión Clubify</b><div class="muted">Programa pequeño en el computador de la caja que recibe lo que se manda a imprimir y lo envía a cada impresora, incluso si se cae el internet.</div></div>
        <span class="pill p-ok"><span class="dot"></span>Activo en "PC Caja" · versión 1.4</span>
        <button class="btn btn-sm">Descargar para Windows o Mac</button>
      </div>
      <div class="two">
        <div style="display:flex;flex-direction:column;gap:14px">
          ${IMPRESORAS.map((p) => `<div class="card"><div style="display:flex;gap:14px;align-items:flex-start;padding:16px 18px;flex-wrap:wrap">
            <span style="width:42px;height:42px;border-radius:12px;background:var(--bg2);display:grid;place-items:center;flex:none">${ic(conIcon[p.con], 20)}</span>
            <div style="flex:1;min-width:200px">
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b style="font-size:16px">${p.nombre}</b><span class="pill ${EST[p.estado][1]}"><span class="dot"></span>${EST[p.estado][0]}</span></div>
              <div class="muted" style="margin-top:2px">${p.modelo} · ${p.con} · ${p.dir} · Papel ${p.papel}</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">${p.areas.map((a) => `<span class="pill p-mute">${a}</span>`).join('')}${p.cajon ? '<span class="pill p-info">Abre cajón de dinero</span>' : ''}</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-sm" data-test="${p.id}">${ic('print', 14)} Imprimir prueba</button><button class="btn btn-sm" data-cfg="${p.id}">Configurar</button></div>
          </div>
          ${p.estado === 'papel' ? '<div style="padding:10px 18px;background:var(--warn-soft);color:var(--warn-ink);font-weight:600;border-top:1px solid #FDE68A">Cambia el rollo de papel. Mientras tanto los tickets quedan en cola y salen al cambiarlo.</div>' : ''}
          ${p.estado === 'off' ? '<div style="padding:10px 18px;background:var(--bad-soft);color:var(--bad-ink);font-weight:600;border-top:1px solid #FECACA">No responde desde hace 2 horas. Revisa que el Bluetooth del celular esté encendido.</div>' : ''}
          </div>`).join('')}
          ${card('Qué imprime cada impresora', `<div class="table-wrap"><table class="t"><thead><tr><th>Documento</th><th>Barra</th><th>Cocina</th><th>Caja</th></tr></thead><tbody>
            ${[['Comanda de café y bebidas', 1, 0, 0], ['Comanda de cocina, panadería y postres', 0, 1, 0], ['Precuenta', 0, 0, 1], ['Ticket / POS electrónico', 0, 0, 1], ['Factura electrónica (representación gráfica)', 0, 0, 1], ['Cierre de caja (arqueo)', 0, 0, 1]].map(([d, ...r]) => `<tr><td><b>${d}</b></td>${r.map((v) => `<td>${v ? '<span class="pill p-ok">✓</span>' : '<span class="muted">—</span>'}</td>`).join('')}</tr>`).join('')}
          </tbody></table></div>`)}
        </div>
        <div style="display:flex;flex-direction:column;gap:14px">
          ${card('Así sale impreso', `<div class="tabs" style="margin-bottom:16px">${[['comanda', 'Comanda'], ['precuenta', 'Precuenta'], ['pos', 'POS electrónico'], ['factura', 'Factura electrónica']].map(([k, t]) => `<button class="${ticketTipo === k ? 'on' : ''}" data-tk="${k}">${t}</button>`).join('')}</div><div class="tk-paper">${ticket(ticketTipo)}</div>`)}
          ${card('Opciones de impresión', trow('Imprimir comanda al confirmar el pedido', 'Sale sola en barra o cocina', true) + trow('Letra grande en comandas', 'Más fácil de leer en cocina', true) + trow('Cortar el papel al terminar', 'Solo impresoras con cortador', true) + trow('Sonar alerta en cocina', 'Si la impresora tiene timbre', false))}
        </div>
      </div>`, `${window.UI.back}<button class="btn btn-primary" id="add-printer">${ic('plus', 16)} Agregar impresora</button>`);
    $app.querySelectorAll('[data-tk]').forEach((b) => b.onclick = () => { ticketTipo = b.dataset.tk; impresoras(); });
    $app.querySelectorAll('[data-test]').forEach((b) => b.onclick = () => { const p = IMPRESORAS.find((x) => x.id === +b.dataset.test); toast(p.estado === 'off' ? `${p.nombre} no responde: revisa la conexión` : `Página de prueba enviada a ${p.nombre}`); });
    $app.querySelectorAll('[data-cfg]').forEach((b) => b.onclick = () => wizard(3, IMPRESORAS.find((x) => x.id === +b.dataset.cfg)));
    document.getElementById('add-printer').onclick = () => wizard(1);
  }

  // Asistente de 4 pasos para agregar o configurar una impresora.
  const wz = { con: 'Red', found: 0 };
  function wizard(step, edit) {
    const { $modal, ic, toast } = window.C;
    const { field, grid2, trow } = window.UI;
    const steps = ['Conexión', 'Buscar', 'Configurar', 'Probar'];
    const found = { Red: [['Epson TM-T20III', '192.168.1.52'], ['Impresora de red', '192.168.1.60']], USB: [['Xprinter XP-80C', 'USB001'], ['POS-58 genérica', 'USB002']], Bluetooth: [['Impresora portátil 58 mm', 'BT · MPT-II'], ['Impresora portátil 80 mm', 'BT · PT-210']] }[wz.con];
    const bodies = {
      1: `<p class="muted" style="margin:0">¿Cómo está conectada la impresora?</p>
          <div class="pay-methods">${[['Red', 'layers', 'Cable de red o WiFi'], ['USB', 'box', 'Al computador de la caja'], ['Bluetooth', 'phone', 'Portátil, al celular o tablet']].map(([k, i, d]) => `<button class="${wz.con === k ? 'on' : ''}" data-con="${k}">${ic(i, 22)}<span>${k}</span><small class="muted" style="font-weight:500">${d}</small></button>`).join('')}</div>`,
      2: `<div style="display:flex;align-items:center;gap:10px"><span class="pill p-info"><span class="dot"></span>Buscando en ${wz.con === 'Red' ? 'la red del local' : wz.con === 'USB' ? 'el computador de la caja' : 'dispositivos cercanos'}…</span></div>
          ${found.map(([n, d], i) => `<button class="toggle-row" data-found="${i}" style="width:100%;text-align:left;cursor:pointer;${wz.found === i ? 'border-color:var(--brand);background:var(--brand-soft)' : ''}"><div><b>${n}</b><small>${d}</small></div>${wz.found === i ? '<span class="pill p-ok">Elegida</span>' : ''}</button>`).join('')}
          ${wz.con === 'Red' ? field('¿No aparece? Escribe la dirección IP', '', '192.168.1.__') : ''}`,
      3: grid2(field('Nombre', edit ? edit.nombre : 'Barra 2'), field('Ancho del papel', edit ? edit.papel : '80 mm'), field('Copias por comanda', '1'), field('Qué imprime', edit ? edit.areas.join(', ') : 'Café, Bebidas')) + '<div></div>' +
        trow('Abrir cajón de dinero', 'El cajón va conectado a esta impresora', edit ? edit.cajon : false) + trow('Cortar papel al terminar', '', true),
      4: `<div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;align-items:start"><div class="tk-paper">${ticket('comanda')}</div><div style="display:flex;flex-direction:column;gap:10px"><b>Imprime una prueba</b><p class="muted" style="margin:0">Revisa que el texto salga completo, sin cortes a los lados, y que el papel se corte al final.</p><button class="btn" id="wz-print">${ic('print', 16)} Imprimir prueba</button><div id="wz-ok"></div></div></div>`,
    };
    $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:680px" role="dialog" aria-modal="true">
      <div class="modal-head"><h2>${edit ? `Configurar ${edit.nombre}` : 'Agregar impresora'}</h2><button class="btn btn-ghost btn-sm" id="wz-x" aria-label="Cerrar">${ic('x')}</button></div>
      <div style="display:flex;gap:6px;padding:14px 22px 0">${steps.map((s, i) => `<div style="flex:1"><div style="height:4px;border-radius:4px;background:${i < step ? 'var(--brand)' : 'var(--line)'}"></div><div style="font-size:12px;font-weight:600;margin-top:6px;color:${i + 1 === step ? 'var(--ink)' : 'var(--mute)'}">${i + 1}. ${s}</div></div>`).join('')}</div>
      <div style="padding:18px 22px;display:flex;flex-direction:column;gap:12px;overflow-y:auto">${bodies[step]}</div>
      <div class="modal-foot">${step > 1 ? '<button class="btn" id="wz-back">Atrás</button>' : ''}<button class="btn btn-primary" id="wz-next">${step === 4 ? 'Guardar impresora' : 'Siguiente'}</button></div></div></div>`;
    const close = () => ($modal.innerHTML = '');
    document.getElementById('wz-x').onclick = close;
    document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') close(); };
    const back = document.getElementById('wz-back'); if (back) back.onclick = () => wizard(step - 1, edit);
    document.getElementById('wz-next').onclick = () => (step === 4 ? (close(), toast('Impresora guardada')) : wizard(step + 1, edit));
    $modal.querySelectorAll('[data-con]').forEach((b) => b.onclick = () => { wz.con = b.dataset.con; wz.found = 0; wizard(1, edit); });
    $modal.querySelectorAll('[data-found]').forEach((b) => b.onclick = () => { wz.found = +b.dataset.found; wizard(2, edit); });
    const pr = document.getElementById('wz-print'); if (pr) pr.onclick = () => { document.getElementById('wz-ok').innerHTML = '<div class="toggle-row" style="background:var(--brand-soft);border-color:#BBF7D0"><div><b>¿Salió bien?</b><small>Si se ve cortada, cambia el ancho del papel</small></div><span style="display:flex;gap:6px"><button class="btn btn-sm">No</button><button class="btn btn-sm btn-primary">Sí</button></span></div>'; };
  }


  // ======================= FACTURA ELECTRÓNICA DIAN =======================
  // Pasos y reglas según la Res. DIAN 165 de 2023 (compilada en la 227 de 2025): habilitación,
  // numeración por formulario 1876, documento equivalente POS sin tope, CUFE/CUDE y QR obligatorio.
  const HAB = [
    ['RUT con responsabilidad 52', 'Facturador electrónico', 'ok'],
    ['Registro en el portal de habilitación', 'Con el token que llega al correo del RUT', 'ok'],
    ['Modo de operación', 'Proveedor tecnológico autorizado', 'ok'],
    ['Set de pruebas de factura electrónica', 'Facturas y notas de prueba aceptadas', 'ok'],
    ['Set de pruebas de POS electrónico', 'Habilitación aparte del documento equivalente', 'ok'],
    ['Resolución de numeración (formulario 1876)', 'Se pide en MUISCA, una para factura y otra para POS', 'ok'],
    ['Asociar prefijos y rangos', 'Factura NUDF y POS NUDP, más talonario de contingencia', 'ok'],
    ['En producción', 'Cada documento se envía a la DIAN antes de entregarlo', 'ok'],
  ];
  // Negocio nuevo: sin documentos enviados todavía; su habilitación depende de lo que dijo en el alta.
  const PFE = window.PERFIL ? (window.PERFIL.dian || {}) : null;
  const habListo = (i) => !PFE || (PFE.fe && i !== 3);
  const DOCS = PFE ? [] : [
    ['NUDP-3382', 'Hoy 6:58 p. m.', 'POS electrónico', 'Consumidor final', 64700, 'Validado', ''],
    ['NUDF-1381', 'Hoy 6:42 p. m.', 'Factura electrónica', 'Carlos Mejía · CC 71.884.210', 126500, 'Validado', ''],
    ['NUDP-3381', 'Hoy 6:31 p. m.', 'POS electrónico', 'Consumidor final', 16000, 'Con notificación', 'El correo del comprador no tiene un formato válido. El documento sí quedó validado.'],
    ['NUDP-3380', 'Hoy 5:40 p. m.', 'POS electrónico', 'Sara Velásquez · CC 1.036.552.018', 35200, 'Validado', ''],
    ['NUDF-1380', 'Hoy 4:30 p. m.', 'Factura electrónica', 'Andrea Lopera · CC 43.221.908', 87600, 'En contingencia', 'La DIAN no respondió. Se reenvía sola cuando vuelva el servicio (plazo: 48 horas).'],
    ['NUDP-3377', 'Ayer 8:12 p. m.', 'POS electrónico', 'Consumidor final', 18200, 'Rechazada', 'La suma de los productos no coincide con el total. Revisa el descuento aplicado y vuelve a enviar.'],
  ];
  let feTab = 0, pkSel = 1000;

  function fe() {
    const { shell, ic, cop, pillFor, toast, $app } = window.C;
    const { card, trow, field, grid2, stats, modal } = window.UI;
    const F = window.C.D.feDocs, dias = F.consumoMes ? Math.floor(F.disponibles / (F.consumoMes / 30)) : F.disponibles ? 999 : 0;
    const bajo = dias <= 7;
    const head = `${bajo ? `<div class="inv-alert bad" style="margin-bottom:14px"><b>Te quedan ${F.disponibles} documentos (unos ${dias} días).</b> Sin documentos no se puede emitir el POS ni la factura electrónica. <a href="#" data-fe-comprar>Comprar un paquete</a></div>` : ''}<div class="card" style="display:flex;align-items:center;gap:16px;padding:16px 18px;margin-bottom:18px;flex-wrap:wrap">
        <span class="choice-ico" style="width:44px;height:44px;border-radius:12px;flex:none">${ic('doc', 22)}</span>
        <div style="flex:1;min-width:220px"><b style="font-size:15px">${window.PERFIL ? `${window.DATA.negocio.razon} · NIT ${window.DATA.negocio.nit || 'por definir'}` : 'Nudo Coffee SAS · NIT 901.555.210-4'}</b><div class="muted">Habilitado como facturador electrónico · Modo: proveedor tecnológico autorizado</div></div>
        ${window.PERFIL && !(window.PERFIL.dian || {}).fe ? '<span class="pill p-warn"><span class="dot"></span>Falta habilitar con la DIAN</span>' : '<span class="pill p-ok"><span class="dot"></span>Conectado con la DIAN · respuesta en 1,2 s</span>'}
        <button class="btn btn-sm" id="fe-ping">Probar conexión</button></div>`;
    const tabs = ['Estado', 'Numeración', 'Cómo se emite', 'Documentos enviados', 'Anular o corregir', 'Paquetes de documentos'];
    const bodies = [
      () => `<div class="two">${card('Habilitación ante la DIAN', HAB.map(([t, d], i) => `<div class="mov" style="align-items:flex-start"><div style="display:flex;gap:12px"><span style="width:26px;height:26px;border-radius:50%;background:${habListo(i) ? 'var(--brand)' : 'var(--bg2)'};color:${habListo(i) ? '#fff' : 'var(--mute)'};display:grid;place-items:center;font-weight:800;font-size:12px;flex:none">${habListo(i) ? '✓' : i + 1}</span><div><b>${i + 1}. ${t}</b><div class="muted" style="font-size:12px">${i === 6 && PFE ? (PFE.fe ? `POS ${PFE.prefijo}` : 'Pendiente') : d}</div></div></div>${habListo(i) ? '<span class="pill p-ok">Listo</span>' : '<span class="pill p-warn">Pendiente</span>'}</div>`).join(''))}
        <div style="display:flex;flex-direction:column;gap:16px">${stats(PFE ? [['Validados hoy', '0'], ['Con notificación', '0'], ['En contingencia', '0'], ['Rechazados', '0']] : [['Validados hoy', '41'], ['Con notificación', '1', 'Se validaron igual'], ['En contingencia', '1', 'Se reenvía sola'], ['Rechazados', '1', 'Revisar', 'down']])}
        ${card('Qué hace Clubify por ti', `<ul style="margin:0;padding-left:18px;display:grid;gap:8px;line-height:1.5"><li>Envía cada documento a la DIAN antes de entregarlo al cliente.</li><li>Imprime el QR y el código CUFE (factura) o CUDE (POS) en el ticket.</li><li>Si la DIAN no responde, guarda el documento y lo reenvía solo dentro de las 48 horas.</li><li>Avisa 30 días antes de que se acabe o venza la numeración.</li></ul>`)}</div></div>`,
      () => `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px">${(PFE ? (PFE.fe ? [['POS electrónico', PFE.prefijo, PFE.resol, `${PFE.desde} a ${PFE.hasta}`, 0, (+PFE.hasta || 0) - (+PFE.desde || 1) + 1, PFE.vence, 'ok']] : []) : [
        ['POS electrónico', 'NUDP', '18764052119834', '1 a 50.000', 3382, 50000, '15 ago 2027', 'ok'],
        ['Factura electrónica', 'NUDF', '18764052119835', '1 a 5.000', 1381, 5000, '15 feb 2027', 'ok'],
        ['Talonario de contingencia', 'NUDC', '18764052119836', '1 a 500', 0, 500, '15 ago 2027', 'ok'],
      ]).map(([n, pre, res, rango, usado, total, vence]) => card(n, `<div style="display:flex;justify-content:space-between;align-items:baseline"><b style="font-size:26px" class="num">${(total - usado).toLocaleString('es-CO')}</b><span class="muted">disponibles de ${total.toLocaleString('es-CO')}</span></div><div class="bar-track" style="margin:10px 0 14px"><div class="bar-fill" style="width:${Math.max(2, (usado / total) * 100)}%"></div></div>
          <div class="mov"><span class="muted">Prefijo</span><b>${pre}</b></div><div class="mov"><span class="muted">Resolución</span><b class="num">${res}</b></div><div class="mov"><span class="muted">Rango</span><b>${rango}</b></div><div class="mov"><span class="muted">Siguiente número</span><b class="num">${pre}-${usado + 1}</b></div><div class="mov"><span class="muted">Vence</span><b>${vence}</b></div>`, '<span class="pill p-ok">Vigente</span>')).join('')}</div>
        <div class="card" style="margin-top:16px;padding:16px 18px;display:flex;gap:14px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:240px"><b>¿Se acaba o vence una numeración?</b><div class="muted">Pídela en el portal MUISCA de la DIAN (formulario 1876, vigencia de 6, 12 o 18 meses) y luego regístrala aquí. Se puede prorrogar hasta 15 días hábiles antes del vencimiento.</div></div><button class="btn" id="fe-res">Registrar nueva resolución</button></div>`,
      () => `<div class="two">${card('Qué documento sale al cobrar', trow('POS electrónico por defecto', 'Para consumidor final, sin importar el valor de la compra', true) + trow('Preguntar si quiere factura electrónica', 'Si la pide, se piden sus datos y sale factura', true) + trow('Emitir factura automática con tarjeta y transferencia', 'Útil para empresas que pagan con tarjeta corporativa', false) + trow('Enviar el documento por correo y WhatsApp', 'Además del ticket impreso', true) + `<div class="field" style="margin-top:6px"><label>Si el cliente no da sus datos</label><input class="input" value="Consumidor final · 222222222222" readonly></div><p class="muted" style="margin:8px 0 0;font-size:12px">Con consumidor final el documento no le sirve al cliente para soportar costos ni gastos.</p>`)}
        ${card('Impuestos', `<div class="field"><label>Impuesto del negocio</label><div class="tabs"><button class="on">Impuesto al consumo 8%</button><button>IVA 19% (franquicias)</button><button>No responsable</button></div></div><div style="height:12px"></div>` + trow('Propina fuera de la base del impuesto', 'La propina es voluntaria y no paga impuesto al consumo', true) + trow('Precios con impuesto incluido', 'El precio de la carta ya trae el 8%', true) + `<div style="height:10px"></div>${grid2(field('Datos que se piden para factura', 'Nombre, tipo y número de documento, correo'), field('Responsabilidades del RUT', '52 · Facturador electrónico'))}`)}</div>`,
      () => `<div class="card"><div class="table-wrap"><table class="t"><thead><tr><th>Número</th><th>Fecha</th><th>Tipo</th><th>Comprador</th><th class="r">Total</th><th>Estado DIAN</th><th></th></tr></thead><tbody>
        ${DOCS.map((d, i) => `<tr><td><b>${d[0]}</b></td><td>${d[1]}</td><td>${d[2]}</td><td>${d[3]}</td><td class="r num">${cop(d[4])}</td><td>${pillFor(d[5])}</td><td class="r">${d[5] === 'Rechazada' ? `<button class="btn btn-sm btn-primary" data-doc="${i}">Ver error y reenviar</button>` : d[6] ? `<button class="btn btn-sm" data-doc="${i}">Ver detalle</button>` : `<button class="btn btn-sm" data-doc="${i}">Ver documento</button>`}</td></tr>`).join('')}
        </tbody></table></div></div>
        <div class="legend" style="margin-top:12px"><span>${pillFor('Validado')} La DIAN lo aceptó</span><span>${pillFor('Con notificación')} Aceptado con una advertencia</span><span>${pillFor('En contingencia')} La DIAN no respondió; se reenvía solo</span><span>${pillFor('Rechazada')} No es válido hasta corregirlo</span></div>`,
      () => `<div class="two">${card('POS electrónico: nota de ajuste', `<p class="muted" style="margin:0 0 12px">Para anular o corregir un POS electrónico se emite una nota de ajuste con su propio número y CUDE. El número anulado no se vuelve a usar.</p>${grid2(field('Documento a ajustar', PFE ? '' : 'NUDP-3380', PFE ? `Ej. ${PFE.prefijo || 'POS'}-1` : ''), field('Motivo', 'Producto devuelto'))}<div style="height:12px"></div><button class="btn btn-primary" id="fe-nota" data-perm="fe.anular">Emitir nota de ajuste</button>`)}
        ${card('Factura electrónica: nota crédito o débito', `<p class="muted" style="margin:0 0 12px">La nota crédito descuenta o anula una factura; la nota débito le suma un valor. Las dos quedan amarradas a la factura original.</p>${grid2(field('Factura', PFE ? '' : 'NUDF-1381', PFE ? 'Número de la factura' : ''), field('Tipo', 'Nota crédito'), field('Valor', '$ 14.900'), field('Motivo', 'Error en el valor'))}<div style="height:12px"></div><button class="btn btn-primary" id="fe-nc" data-perm="fe.anular">Emitir nota</button>`)}</div>`,
      () => {
        const base = F.paquetes[0][1] / F.paquetes[0][0];
        const opc = F.paquetes.map(([n, v]) => { const u = v / n, ah = Math.round((1 - u / base) * 100); return `<button class="pk ${n === pkSel ? 'on' : ''}" data-pk="${n}"><b class="num">${n.toLocaleString('es-CO')}</b><span>documentos</span><span class="num pk-v">${cop(v)}</span><small class="num">${cop(Math.round(u * 10) / 10).replace(',0', '')} c/u${ah > 0 ? ` · ahorras ${ah}%` : ''}</small></button>`; }).join('');
        const [n, v] = F.paquetes.find((p) => p[0] === pkSel);
        return `<div class="stats">
          <div class="stat"><div class="lbl">Documentos disponibles</div><div class="val num" style="color:${bajo ? 'var(--bad)' : 'var(--ink)'}">${F.disponibles.toLocaleString('es-CO')}</div><div class="delta muted">No vencen</div></div>
          <div class="stat"><div class="lbl">Consumo promedio</div><div class="val num">${F.consumoMes}</div><div class="delta muted">documentos al mes</div></div>
          <div class="stat"><div class="lbl">Te alcanzan para</div><div class="val num">${dias} días</div><div class="delta ${bajo ? 'down' : 'muted'}">${bajo ? 'Compra pronto' : 'Al ritmo actual'}</div></div></div>
          <div class="fdoc"><div class="fdoc-lbl">Documentos<br>fiscales</div><div class="fdoc-box">
            <h3>Comprar paquetes de documentos</h3>
            <p class="muted">Selecciona la cantidad de documentos que quieres adquirir:</p>
            <select class="fdoc-sel" id="pk-sel" aria-label="Cantidad de documentos">${F.paquetes.map(([q]) => `<option value="${q}" ${q === pkSel ? 'selected' : ''}>${q.toLocaleString('es-CO')} documentos</option>`).join('')}</select>
            <p class="fdoc-disp">Documentos disponibles ahora: ${F.disponibles.toLocaleString('es-CO')} documentos<br>Documentos disponibles después de la compra: ${(F.disponibles + n).toLocaleString('es-CO')} documentos</p>
            <div class="fdoc-total"><b>Total a pagar</b><span class="num">COP ${v.toLocaleString('es-CO')}</span></div>
            <small class="muted">${cop(Math.round(v / n * 10) / 10)} por documento · alcanzan para ≈ ${Math.floor((F.disponibles + n) / (F.consumoMes / 30))} días al ritmo actual · no vencen</small>
          </div><div class="fdoc-pay"><button class="btn fdoc-btn" id="pk-buy" data-perm="admin.ver">Pagar</button>
            <div class="fdoc-medios" aria-label="Medios de pago aceptados: Visa, Mastercard, American Express, PSE, Nequi y Efecty"><span class="pm-visa">VISA</span><span class="pm-mc" title="Mastercard"><i></i><i></i></span><span class="pm-amex">AMERICAN<br>EXPRESS</span><span class="pm-pse">pse</span><span class="pm-nequi">Nequi</span><span class="pm-efecty"><b>$</b>efecty</span></div></div></div>
          <div class="card fdoc-hist"><div class="card-head"><h3>Compras anteriores</h3></div><div class="table-wrap"><table class="t"><thead><tr><th>Fecha</th><th class="r">Cantidad</th><th class="r">Valor</th><th class="r">C/u</th></tr></thead><tbody>
            ${F.historial.map(([f, q, val]) => `<tr><td>${f}</td><td class="r num">${q.toLocaleString('es-CO')}</td><td class="r num">${cop(val)}</td><td class="r num">${cop(val / q)}</td></tr>`).join('')}</tbody></table></div></div>`;
      },
    ];
    shell('adm-fe', `${head}<div class="toolbar"><div class="tabs">${tabs.map((t, i) => `<button class="${i === feTab ? 'on' : ''}" data-fet="${i}">${t}</button>`).join('')}</div></div>${bodies[feTab]()}`, window.UI.back);
    $app.querySelectorAll('[data-fet]').forEach((b) => b.onclick = () => { feTab = +b.dataset.fet; fe(); });
    $app.querySelectorAll('[data-fe-comprar]').forEach((a) => a.onclick = (e) => { e.preventDefault(); feTab = 5; fe(); });
    $app.querySelectorAll('[data-pk]').forEach((b) => b.onclick = () => { pkSel = +b.dataset.pk; fe(); });
    const pks = document.getElementById('pk-sel'); if (pks) pks.onchange = () => { pkSel = +pks.value; fe(); };
    const buy = document.getElementById('pk-buy'); if (buy) buy.onclick = () => {
      const [n, v] = F.paquetes.find((p) => p[0] === pkSel);
      modal('Confirmar compra', `<p style="margin:0">Vas a comprar <b>${n.toLocaleString('es-CO')} documentos electrónicos</b> por <b>${cop(v)}</b>.</p><div class="inv-alert info">Pagas con tarjeta, PSE, Nequi o Efecty en la pasarela de pagos. Los documentos no vencen y quedan disponibles apenas se apruebe el pago.</div>`,
        '<button class="btn btn-primary" id="pk-ok">Pagar ' + cop(v) + '</button>');
      document.getElementById('pk-ok').onclick = () => {
        F.disponibles += n; F.historial.unshift([new Date().toLocaleDateString('es-CO', { day: '2-digit', month: '2-digit', year: '2-digit' }), n, v]);
        window.C.$modal.innerHTML = ''; fe(); toast(`Pago aprobado · ${n.toLocaleString('es-CO')} documentos agregados (${F.disponibles.toLocaleString('es-CO')} disponibles)`);
      };
    };
    document.getElementById('fe-ping').onclick = () => toast('La DIAN respondió en 1,2 segundos');
    const res = document.getElementById('fe-res'); if (res) res.onclick = () => modal('Registrar nueva resolución', grid2(field('Tipo de documento', 'POS electrónico'), field('Número de resolución', '', 'Del formulario 1876'), field('Prefijo (máximo 4 caracteres)', 'NUDP'), field('Desde', '50.001'), field('Hasta', '100.000'), field('Vigente hasta', '', 'dd/mm/aaaa')) + '<p class="muted" style="margin:0">Clubify revisa con la DIAN que la resolución y el prefijo estén asociados antes de usarlos.</p>');
    ['fe-nota', 'fe-nc'].forEach((id) => { const b = document.getElementById(id); if (b) b.onclick = () => toast('Nota enviada a la DIAN · validada'); });
    $app.querySelectorAll('[data-doc]').forEach((b) => b.onclick = () => {
      const d = DOCS[+b.dataset.doc];
      const left = d[6] ? `<div class="toggle-row" style="background:${d[5] === 'Rechazada' ? 'var(--bad-soft)' : 'var(--warn-soft)'};border-color:transparent"><div><b>${d[5]}</b><small style="color:inherit">${d[6]}</small></div></div>` : '';
      modal(`${d[2]} ${d[0]}`, `${left}<div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start"><div class="tk-paper">${window.PRINT_TICKET('pos', d[0])}</div><div style="display:flex;flex-direction:column;gap:10px"><div class="mov"><span class="muted">Comprador</span><b>${d[3]}</b></div><div class="mov"><span class="muted">Total</span><b class="num">${cop(d[4])}</b></div><div class="mov"><span class="muted">${d[2] === 'Factura electrónica' ? 'CUFE' : 'CUDE'}</span><b class="num">7c1f…d83a</b></div><button class="btn btn-sm">Descargar XML</button><button class="btn btn-sm">Reenviar al cliente</button></div></div>`,
        d[5] === 'Rechazada' ? '<button class="btn btn-primary" id="mok">Corregir y reenviar</button>' : '<button class="btn btn-primary" id="mok">Listo</button>', true);
    });
  }
  P['adm-fe'] = fe;

  // ======================= INTEGRACIONES =======================
  function apps() {
    const { shell, ic } = window.C;
    const A = [
      ['Impresoras', 'print', '4 impresoras · 1 sin papel', 'Conectada', '#/f/adm-impresion', 'Administrar impresoras'],
      ['Factura electrónica DIAN', 'doc', 'Habilitado · 41 documentos hoy', 'Conectada', '#/f/adm-fe', 'Ver facturación DIAN'],
      ['Clubify Fidelización', 'heart', 'Cada cobro suma un sello al cliente', 'Conectada', '#/fidelizacion', 'Abrir Fidelización'],
      ['Datáfono', 'card', 'El cobro con tarjeta se registra solo', 'Conectada', '', 'Configurar'],
      ['Cajón de dinero', 'cash', 'Se abre desde la impresora de la caja', 'Conectada', '#/f/adm-impresion', 'Configurar'],
      ['WhatsApp', 'phone', 'Envío de facturas y avisos', 'Conectada', '', 'Configurar'],
      ['Programa contable', 'chart', 'Envía ventas y gastos al contador', 'Sin conectar', '', 'Conectar'],
      ['Balanza', 'box', 'Para productos que se venden por peso', 'Sin conectar', '', 'Conectar'],
      ['API', 'gear', 'Para desarrolladores', 'Sin conectar', '', 'Ver documentación'],
    ];
    shell('adm-apps', `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px">${A.map(([n, i, d, st, href, cta], k) => `<div class="stat" style="display:flex;flex-direction:column;gap:12px;${k < 2 ? 'border-color:var(--brand);box-shadow:0 0 0 3px var(--brand-soft)' : ''}">
      <div style="display:flex;gap:12px;align-items:center"><span class="choice-ico" style="width:40px;height:40px;border-radius:12px;flex:none">${ic(i, 20)}</span><b style="font-size:15px;flex:1">${n}</b>${st === 'Conectada' ? '<span class="pill p-ok"><span class="dot"></span>Conectada</span>' : '<span class="pill p-mute">Sin conectar</span>'}</div>
      <div class="muted">${d}</div>
      ${href ? `<a class="btn btn-sm ${k < 2 ? 'btn-primary' : ''}" href="${href}" style="text-decoration:none">${cta}</a>` : `<button class="btn btn-sm" onclick="window.C.toast('${st === 'Conectada' ? n + ': configuración guardada' : n + ': conexión iniciada'}')">${cta}</button>`}
    </div>`).join('')}</div>`, window.UI.back);
  }
  P['adm-apps'] = apps;

  P['adm-impresion'] = impresoras;
  window.PRINT_TICKET = ticket;
})();
