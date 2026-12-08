// Documentos impresos de Clubify Facturación, en papel térmico de 80 mm:
// comanda (barra/cocina), precuenta ("Control de mesa") y documento DIAN (POS electrónico o factura).
// La estructura sigue los tickets reales de un café en Colombia. Se imprimen de verdad con window.print().
(function () {
  const N = {
    nombre: 'Nudo Coffee', razon: 'NUDO COFFEE S.A.S.', nit: '901.555.210-4', dir: 'CARRERA 70 # 44 - 21 LOCAL 1', ciudad: 'Medellín',
    regimen: ['NO SOMOS AUTORRETENEDORES', 'NO SOMOS GRANDES CONTRIBUYENTES', 'NO SOMOS AGENTES DE RETENCIÓN DE IVA'],
  };
  // Numeración autorizada por la DIAN (formulario 1876). Prefijos separados para POS y factura.
  const RES = {
    pos: { titulo: 'DOCUMENTO EQUIVALENTE ELECTRÓNICO\nTIQUETE DE MÁQUINA REGISTRADORA POS', prefijo: 'NUDP', desde: 1, hasta: 50000, res: '18764052119834', fecha: '15/08/2026', vence: '15/08/2027', codigo: 'CUDE' },
    factura: { titulo: 'FACTURA ELECTRÓNICA DE VENTA', prefijo: 'NUDF', desde: 1, hasta: 5000, res: '18764052119835', fecha: '15/02/2026', vence: '15/02/2027', codigo: 'CUFE' },
  };
  // Negocio nuevo: sus datos y su resolución salen del alta.
  const PF = window.PERFIL;
  if (PF) {
    Object.assign(N, { nombre: PF.nombre, razon: (PF.razon || PF.nombre).toUpperCase(), nit: PF.nit || '', dir: (PF.dir || '').toUpperCase(), ciudad: PF.ciudad || '', regimen: [] });
    if (PF.dian && PF.dian.fe) Object.assign(RES.pos, { prefijo: PF.dian.prefijo || '', desde: +PF.dian.desde || 1, hasta: +PF.dian.hasta || 1, res: PF.dian.resol || '', fecha: '', vence: PF.dian.vence || '' });
  }
  // Clubify se conecta por API a un proveedor tecnológico (opción A); falta elegir cuál.
  const MODALIDAD = { modo: 'PROVEEDOR TECNOLÓGICO', proveedor: 'Proveedor por elegir', software: 'Software Clubify Facturación' };

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const miles = (v) => Math.round(v).toLocaleString('es-CO');
  const dec = (v) => v.toLocaleString('es-CO', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fecha = (d) => d.toLocaleDateString('es-CO', { day: '2-digit', month: '2-digit', year: '2-digit' }) + ' ' + d.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const fechaLarga = (d) => d.toLocaleDateString('es-CO', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' - ' + d.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const fila = (a, b = '', cls = '') => `<div class="tk-row ${cls}"><span>${a}</span><span>${b}</span></div>`;
  const sep = (t) => `<div class="tk-sep">${t ? `<span>${t}</span>` : ''}</div>`;
  // Barra: café y bebidas; el resto va a cocina.
  // El área elegida en la ficha del producto manda; si no hay, se deduce del nombre.
  const area = (nombre) => (window.INV && window.INV.areaDe(nombre)) || (/americano|cappuccino|latte|espresso|mocca|chai|t[eé]\b|jugo|limonada|malteada|agua|coca|cold brew|frapp/i.test(nombre) ? 'Barra' : 'Cocina');

  // Impuesto de cada línea según el producto (inventario.js); por defecto INC 8%.
  const impDe = (nombre) => (window.INV && window.INV.tarifaDe ? window.INV.tarifaDe(nombre) : { tipo: 'INC', tarifa: 8 });
  // Desglose por tarifa, con el precio con impuesto incluido: base = total ÷ (1 + t).
  function impuestos(items) {
    const g = {};
    items.forEach((i) => {
      const total = i.q * i.precio, t = i.imp || impDe(i.nombre);
      const k = t.tarifa ? `${t.tipo}|${t.tarifa}` : 'EXC|0';
      g[k] = g[k] || { tipo: t.tarifa ? t.tipo : 'Excluido', tarifa: t.tarifa, total: 0 };
      g[k].total += total;
    });
    Object.values(g).forEach((x) => { x.base = Math.round((x.total / (1 + x.tarifa / 100)) * 100) / 100; x.imp = Math.round((x.total - x.base) * 100) / 100; });
    const grav = Object.values(g).filter((x) => x.tarifa), exc = Object.values(g).filter((x) => !x.tarifa);
    return { grupos: Object.values(g), gravada: grav.reduce((a, x) => a + x.base, 0), excluida: exc.reduce((a, x) => a + x.total, 0), porTipo: grav.reduce((a, x) => ((a[x.tipo] = (a[x.tipo] || 0) + x.imp), a), {}), total: items.reduce((a, i) => a + i.q * i.precio, 0) };
  }
  // Formato de Fudo: en el detalle los montos van con punto decimal y sin miles (62037.04).
  const plano = (v) => v.toFixed(2);
  const guiones = (t) => `<div class="tk-dash">-------- ${t} ----------</div>`;
  const detalle = (imp) => `${guiones('Detalle de Valores')}${fila('Vta. Gravada', plano(imp.gravada), 'in')}${fila('Vta. Excluida', plano(imp.excluida), 'in')}${Object.entries(imp.porTipo).map(([t, v]) => fila(t, plano(v), 'in')).join('') || fila('INC', '0.00', 'in')}
    <div style="height:6px"></div>${guiones('Información Tributaria')}<div class="tk-row tk-th"><span>%</span><span>Vlr Base</span><span>Vlr Imp</span></div><div class="tk-dash">------------------------------------------------</div>
    ${[{ tarifa: 0, base: 0, imp: 0, cero: true }, ...imp.grupos.filter((x) => x.tarifa)].map((x) => `<div class="tk-row tk-3"><span>${plano(x.tarifa)}</span><span>${x.cero ? (imp.excluida ? plano(imp.excluida) : '0') : plano(x.base)}</span><span>${plano(x.imp)}</span></div>`).join('')}`;

  // Cuando la cuenta tiene servicios y productos, cada grupo sale con su encabezado.
  const conSecciones = (items, fila) => {
    const sv = items.filter((i) => i.clase === 'servicio'), pr = items.filter((i) => i.clase !== 'servicio');
    if (!sv.length) return items.map(fila).join('');
    return `<div>SERVICIOS</div>${sv.map(fila).join('')}${pr.length ? `<div style="margin-top:6px">PRODUCTOS</div>${pr.map(fila).join('')}` : ''}`;
  };
  const cant = (i) => (Number.isInteger(i.q) ? i.q : String(+i.q.toFixed(2)).replace('.', ','));

  // ---------- QR y código único (simulados) ----------
  function hash(seed) { let h = 2166136261; for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0); }
  const cufe = (seed) => { const r = hash(seed); let s = ''; while (s.length < 96) s += r().toString(16).padStart(8, '0'); return s.slice(0, 96); };
  function qr(seed) {
    const n = 25, r = hash(seed), m = [];
    const finder = (x, y, i, j) => { const a = i - x, b = j - y; if (a < 0 || b < 0 || a > 6 || b > 6) return null; return a === 0 || b === 0 || a === 6 || b === 6 || (a >= 2 && a <= 4 && b >= 2 && b <= 4); };
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const f = finder(0, 0, i, j) ?? finder(n - 7, 0, i, j) ?? finder(0, n - 7, i, j);
      const zona = (i < 8 && j < 8) || (i > n - 9 && j < 8) || (i < 8 && j > n - 9);
      if (f || (!zona && r() % 2)) m.push(`<rect x="${i}" y="${j}" width="1" height="1"/>`);
    }
    return `<svg class="tk-qr" viewBox="-1 -1 ${n + 2} ${n + 2}" role="img" aria-label="Código QR de consulta en la DIAN"><rect x="-1" y="-1" width="${n + 2}" height="${n + 2}" fill="#fff"/><g fill="#111">${m.join('')}</g></svg>`;
  }

  // ---------- Plantillas ----------
  // d: { venta, fecha, mesa, salon, personas, mesero, area, items:[{q,nombre,mod,nota}] }
  function comanda(d) {
    return `<div class="tk tk-com">
      <div class="tk-com-n">${esc(N.nombre)}</div>
      <div class="tk-com-d"><div>Venta: # ${d.venta}</div><div>${fecha(d.fecha)}</div><div>Mesa ${d.mesa} - ${esc(d.salon)}</div><div>Personas: ${d.personas}</div><div>Camarero: ${esc(d.mesero.toLowerCase())}</div><div>${d.area}</div></div>
      ${d.items.map((i) => `<div class="tk-big">${i.q} ${esc(i.nombre)}</div>${i.mod ? `<div class="tk-mod">${esc(i.mod)}</div>` : ''}${i.nota ? `<div class="tk-mod">${esc(i.nota)}</div>` : ''}`).join('')}
    </div>`;
  }

  const logo = () => `<div class="tk-logo"><svg viewBox="0 0 64 40" width="64" height="40" aria-hidden="true"><path d="M30 2c-3 4 3 5 0 9M36 3c-3 4 3 5 0 9" stroke="#111" stroke-width="2" fill="none"/><rect x="6" y="16" width="44" height="20" rx="2" fill="none" stroke="#111" stroke-width="3"/><path d="M50 20h5a5 5 0 010 10h-5" fill="none" stroke="#111" stroke-width="3"/></svg><div>${esc(N.nombre.toUpperCase())}</div></div>`;

  // d: { id, fecha, mesa, personas, mesero, items:[{q,nombre,precio}], propinaPct }
  function precuenta(d) {
    // La propina se sugiere solo sobre los productos: los servicios (horas de oficina) no llevan propina.
    const imp = impuestos(d.items), baseProp = d.items.filter((i) => i.clase !== 'servicio').reduce((a, i) => a + i.q * i.precio, 0);
    const prop = Math.round(baseProp * (d.propinaPct || 0) / 100), haySv = d.items.some((i) => i.clase === 'servicio');
    return `<div class="tk">${logo()}
      <div class="tk-h">CONTROL DE MESA</div>
      <div>Mesa: ${d.mesa}</div><div>Personas: ${d.personas}</div><div>ID: #${d.id}</div><div>Fecha: ${fecha(d.fecha)}</div><div>Camarero: ${esc(d.mesero.toLowerCase())}</div>
      <div style="height:10px"></div>
      ${conSecciones(d.items, (i) => `<div class="tk-item"><span>${cant(i)}</span><span>${esc(i.nombre)}</span><span>${miles(i.q * i.precio)}</span></div>`)}
      <div class="tk-item"><span></span><span>Subtotal</span><span>${miles(imp.total)}</span></div>
      ${detalle(imp)}
      <div style="height:8px"></div>
      ${fila('TOTAL SIN PROPINA', miles(imp.total), 'in')}
      ${d.propinaPct ? fila(`PROPINA SUGERIDA ${d.propinaPct}%${haySv ? ' (PRODUCTOS)' : ''}`, miles(prop), 'in') : ''}
      ${fila('TOTAL CON PROPINA', miles(imp.total + prop), 'tk-total')}
      <div class="tk-center" style="margin-top:12px">GRACIAS POR SU COMPRA</div>
    </div>`;
  }

  // d: { tipo:'pos'|'factura', numero, fecha, items:[{q,nombre,precio}], propina, cliente:{nombre, tipoDoc, doc, correo}, medio, forma, mesa, mesero, sellos }
  function documento(d) {
    if (d.tipo === 'tiquete') return tiquete(d);
    const R = RES[d.tipo], imp = impuestos(d.items), cod = cufe(`${R.prefijo}${d.numero}${imp.total}`);
    const cf = !d.cliente || d.cliente.doc === '222222222222';
    const br = '<div class="tk-br"></div>';
    const linea = (a, b) => `<div class="tk-row tk-sum"><span>${a}</span><span>${b}</span></div>`;
    return `<div class="tk tk-fe">
      <div>${R.titulo.replace(/\n/g, '<br>')}</div><div># ${R.prefijo}${d.numero}</div>${br}
      <div>${N.razon}</div><div>${N.dir}</div><div>NIT: ${N.nit.replace(/[.-]/g, '').slice(0, 9)}</div>${N.regimen.map((x) => `<div>${x}</div>`).join('')}${br}
      <div>${cf ? 'CONSUMIDOR FINAL' : esc(d.cliente.nombre.toUpperCase())}</div><div>Documento: ${cf ? '222222222222' : esc(d.cliente.doc.replace(/\./g, ''))}</div>${br}
      <div>Fecha de emisión: ${fechaLarga(d.fecha)}</div>${br}
      <div>NUMERACIÓN AUTORIZADA</div><div>DEL ${R.prefijo}-${R.desde} AL ${R.prefijo}-${R.hasta}</div><div>RESOLUCIÓN: ${R.res} DEL ${R.fecha}</div><div>VIGENCIA: ${R.fecha} HASTA ${R.vence}</div>${br}
      ${conSecciones(d.items, (i) => `<div class="tk-item"><span>${cant(i)}</span><span>${esc(i.nombre.toUpperCase())}${i.premio ? ' (PREMIO)' : ''}</span><span>${i.q * i.precio < 0 ? '-' : ''}${miles(Math.abs(i.q * i.precio))}</span></div>`)}
      <div style="height:10px"></div>${detalle(imp)}${br}
      ${linea('Subtotal:', dec(imp.gravada + imp.excluida))}${br}
      ${Object.entries(imp.porTipo).map(([t, v]) => linea(t + ':', dec(v)) + br).join('')}
      ${linea(d.propina ? 'Total sin propina:' : 'Total:', miles(imp.total))}
      ${d.propina ? br + linea('Propina voluntaria:', miles(d.propina)) + br + linea('Total con propina:', miles(imp.total + d.propina)) : ''}${br}
      <div>Medio de pago: ${esc(d.medio)}</div><div>Forma de pago: ${esc(d.forma || 'Contado')}</div>
      ${qr(cod)}
      <div class="tk-center tk-cufe">${R.codigo}: ${cod}</div>${br}
      <div class="tk-center">Modalidad de facturación: ${MODALIDAD.modo}<br>${MODALIDAD.proveedor}<br>NIT: ${N.nit.replace(/[.-]/g, '').slice(0, 9)}<br>${MODALIDAD.software}</div>
    </div>`;
  }

  // Tiquete de venta de un negocio que todavía no factura electrónicamente: sin numeración DIAN ni CUFE.
  function tiquete(d) {
    const imp = impuestos(d.items), br = '<div class="tk-br"></div>';
    const linea = (a, b) => `<div class="tk-row tk-sum"><span>${a}</span><span>${b}</span></div>`;
    return `<div class="tk tk-fe">
      <div>TIQUETE DE VENTA</div><div># ${d.numero}</div>${br}
      <div>${N.razon}</div>${N.dir ? `<div>${N.dir}</div>` : ''}${N.nit ? `<div>NIT: ${N.nit}</div>` : ''}${br}
      <div>Fecha: ${fechaLarga(d.fecha)}</div>${d.mesa ? `<div>Mesa: ${d.mesa}</div>` : ''}${br}
      ${conSecciones(d.items, (i) => `<div class="tk-item"><span>${cant(i)}</span><span>${esc(i.nombre.toUpperCase())}</span><span>${miles(i.q * i.precio)}</span></div>`)}${br}
      ${linea(d.propina ? 'Total sin propina:' : 'Total:', miles(imp.total))}
      ${d.propina ? br + linea('Propina voluntaria:', miles(d.propina)) + br + linea('Total con propina:', miles(imp.total + d.propina)) : ''}${br}
      <div>Medio de pago: ${esc(d.medio)}</div>${br}
      <div class="tk-center">Este tiquete no es factura electrónica.</div>
    </div>`;
  }

  // ---------- Vista previa e impresión ----------
  // docs: [{ etiqueta, html }]. Imprimir usa el diálogo del navegador; el CSS de impresión deja solo el ticket.
  function preview({ titulo, docs, nota, confirmar, alConfirmar, extra }) {
    const { $modal, ic, toast } = window.C;
    let k = 0;
    const draw = () => {
      $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:520px" role="dialog" aria-modal="true" aria-labelledby="tk-t">
        <div class="modal-head"><h2 id="tk-t">${titulo}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
        <div class="tk-stage">${docs.length > 1 ? `<div class="tabs" style="margin-bottom:14px">${docs.map((x, i) => `<button class="${i === k ? 'on' : ''}" data-tk="${i}">${x.etiqueta}</button>`).join('')}</div>` : ''}
          ${nota ? `<div class="inv-alert info" style="margin-bottom:12px">${nota}</div>` : ''}
          <div class="tk-paper" id="tk-print">${docs[k].html}</div></div>
        <div class="modal-foot">${extra || ''}<button class="btn" id="tk-pr">${ic('print', 16)} Imprimir${docs.length > 1 ? ' todo' : ''}</button>${confirmar ? `<button class="btn btn-primary" id="tk-ok">${confirmar}</button>` : '<button class="btn btn-primary" data-x>Listo</button>'}</div></div></div>`;
      const close = () => ($modal.innerHTML = '');
      $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = close));
      document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') close(); };
      $modal.querySelectorAll('[data-tk]').forEach((b) => (b.onclick = () => { k = +b.dataset.tk; draw(); }));
      document.getElementById('tk-pr').onclick = () => {
        const host = document.createElement('div');
        host.id = 'print-host';
        host.innerHTML = docs.map((x) => `<div class="tk-paper">${x.html}</div>`).join('<div class="tk-cut"></div>');
        document.body.appendChild(host);
        window.print();
        host.remove();
      };
      $modal.querySelectorAll('[data-send]').forEach((b) => (b.onclick = () => toast(b.dataset.send)));
      const ok = document.getElementById('tk-ok');
      if (ok) ok.onclick = () => { close(); if (alConfirmar) alConfirmar(); };
    };
    draw();
  }

  // Muestras para la pantalla de Impresoras y el detalle de documentos DIAN.
  const muestra = {
    items: [{ q: 2, nombre: 'Cappuccino grande', precio: 11500, mod: 'Leche de almendras' }, { q: 1, nombre: 'Croissant de jamón y queso', precio: 14900 }, { q: 1, nombre: 'Torta de zanahoria', precio: 13800 }, { q: 2, nombre: 'Agua con gas', precio: 6500 }],
  };
  function render(tipo, num) {
    const f = new Date();
    if (tipo === 'comanda') return comanda({ venta: 11496, fecha: f, mesa: 11, salon: 'Salón', personas: 1, mesero: 'Camila Torres', area: 'Barra', items: [{ q: 1, nombre: 'Americano' }] });
    if (tipo === 'precuenta') return precuenta({ id: 1509, fecha: f, mesa: 4, personas: 3, mesero: 'Laura Restrepo', items: muestra.items, propinaPct: 10 });
    const fe = tipo === 'factura' || (num && num.startsWith('NUDF'));
    return documento({ tipo: fe ? 'factura' : 'pos', numero: num ? num.replace(/^\D+-?/, '') : fe ? 1382 : 3382, fecha: f, items: muestra.items, propina: 6470, medio: 'Tarjeta', cliente: fe ? { nombre: 'Carlos Mejía', tipoDoc: 'CC', doc: '71.884.210', correo: 'carlos.mejia@correo.com' } : null });
  }

  window.TICKETS = { comanda, precuenta, documento, preview, render, area, RES, impuestos };
})();
