// Base de clientes: buscar, elegir o crear un cliente al abrir una mesa (o después, en la cuenta).
// Un cliente puede quedar marcado como "pide factura electrónica" con su documento y correo;
// así, al cobrar su mesa, la factura electrónica sale activada con sus datos.
(function () {
  const TIPOS = ['CC', 'NIT', 'CE', 'PP'];
  const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const soloDig = (t) => String(t || '').replace(/\D/g, '');

  function buscar(q) {
    const D = window.C.D, n = norm(q).trim(), d = soloDig(q);
    if (!n) return D.clientes.slice().sort((a, b) => b.compras - a.compras).slice(0, 6);
    return D.clientes.filter((c) => norm(c.nombre).includes(n) || (d.length >= 3 && (soloDig(c.tel).includes(d) || soloDig(c.doc).includes(d)))).slice(0, 8);
  }

  // Valida y guarda los datos de factura electrónica en un cliente (nuevo o existente).
  function datosFE(c, { tipoDoc, doc, correo }) {
    const dg = soloDig(doc);
    if (dg.length < 5) return 'Escribe el número de documento (cédula o NIT).';
    if (!/^\S+@\S+\.\S+$/.test(correo || '')) return 'Escribe un correo válido: ahí llega la factura.';
    const otro = window.C.D.clientes.find((x) => x !== c && soloDig(x.doc) === dg);
    if (otro) return `Ese documento ya es de ${otro.nombre}. Elígelo en la lista.`;
    Object.assign(c, { tipoDoc: tipoDoc || 'CC', doc: dg, correo: correo.trim(), fe: true });
    return '';
  }

  const feCampos = (pre = {}, id = 'nc') => `<div class="inv-grid cli-fe">
      <div class="field"><label for="${id}-td">Tipo</label><select class="select" id="${id}-td">${TIPOS.map((t) => `<option ${t === (pre.tipoDoc || 'CC') ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
      <div class="field"><label for="${id}-doc">Número de documento</label><input class="input num" id="${id}-doc" inputmode="numeric" value="${pre.doc || ''}" placeholder="Ej.: 1036552018"></div>
      <div class="field" style="grid-column:1 / -1"><label for="${id}-co">Correo para la factura</label><input class="input" id="${id}-co" value="${pre.correo || ''}" placeholder="nombre@correo.com"></div></div>`;
  const leerFE = ($m, id = 'nc') => ({ tipoDoc: $m.querySelector(`#${id}-td`).value, doc: $m.querySelector(`#${id}-doc`).value, correo: $m.querySelector(`#${id}-co`).value });

  // Selector de cliente. onPick(cliente | null). null = sin nombre.
  function elegir({ titulo = 'Cliente de la cuenta', actual = null } = {}, onPick) {
    const { $modal, ic, D, toast } = window.C;
    let q = '', ape0 = '', tel0 = '', fe = false, nuevo = false;
    const fila = (c) => `<button class="cli-row ${actual === c.nombre ? 'on' : ''}" data-cli="${D.clientes.indexOf(c)}"><span class="av" style="background:${window.C.avColor(c.nombre)}">${window.C.initials(c.nombre)}</span>
      <span class="cli-txt"><b>${c.nombre}</b><small>${c.tel || 'Sin celular'}${c.doc ? ` · ${c.tipoDoc || 'CC'} ${c.doc}` : ''}</small></span>
      <span class="cli-tags">${c.fe ? '<span class="pill p-info">Factura electrónica</span>' : ''}</span></button>`;
    const draw = () => {
      const res = buscar(q);
      $modal.innerHTML = `<div class="overlay" id="ov"><div class="modal" style="max-width:600px" role="dialog" aria-modal="true" aria-labelledby="cl-t">
        <div class="modal-head"><h2 id="cl-t">${titulo}</h2><button class="btn btn-ghost btn-sm" data-x aria-label="Cerrar">${ic('x')}</button></div>
        <div class="inv-mbody">
          ${nuevo ? '' : `<label class="search" style="display:flex;width:100%;background:var(--surface)">${ic('search', 16)}<input id="cl-q" value="${q}" placeholder="Nombre, celular o documento" autocomplete="off"></label>
          <div class="cli-list">${res.length ? res.map(fila).join('') : `<p class="muted" style="margin:6px 0">No hay clientes con "${q}".</p>`}</div>`}
          ${nuevo ? `<div class="inv-grid"><div class="field"><label for="nc-n">Nombres</label><input class="input" id="nc-n" value="${q}" placeholder="Ej.: Javier Andrés" autocomplete="given-name"></div>
              <div class="field"><label for="nc-a">Apellidos${fe ? '' : ' (opcional)'}</label><input class="input" id="nc-a" value="${ape0}" placeholder="Ej.: Gómez Restrepo" autocomplete="family-name"></div>
              <div class="field"><label for="nc-t">Celular (opcional)</label><input class="input num" id="nc-t" inputmode="tel" value="${tel0}" placeholder="300 000 0000"></div></div>
            <label class="inv-sc"><input type="checkbox" id="nc-fe" ${fe ? 'checked' : ''}> Siempre pide factura electrónica</label>
            ${fe ? feCampos() : '<p class="muted" style="margin:0;font-size:12px">Sin factura electrónica: se le hace POS electrónico (consumidor final).</p>'}
            <div id="nc-err"></div>` : `<button class="btn btn-sm" id="cl-new" style="align-self:flex-start">${ic('plus', 14)} Crear cliente nuevo${q ? `: "${q}"` : ''}</button>`}
        </div>
        <div class="modal-foot">${nuevo ? '<button class="btn" id="cl-back">Volver a la lista</button><button class="btn btn-primary" id="nc-ok">Guardar y usar</button>' : '<button class="btn" id="cl-none">Sin nombre</button>'}</div></div></div>`;
      const close = () => ($modal.innerHTML = '');
      $modal.querySelectorAll('[data-x]').forEach((b) => (b.onclick = close));
      document.getElementById('ov').onclick = (e) => { if (e.target.id === 'ov') close(); };
      if (!nuevo) {
        const inp = document.getElementById('cl-q');
        inp.oninput = () => { q = inp.value; const pos = inp.selectionStart; draw(); const n = document.getElementById('cl-q'); n.focus(); n.setSelectionRange(pos, pos); };
        $modal.querySelectorAll('[data-cli]').forEach((b) => (b.onclick = () => { close(); onPick(D.clientes[+b.dataset.cli]); }));
        document.getElementById('cl-new').onclick = () => { nuevo = true; draw(); document.getElementById('nc-n').focus(); };
        document.getElementById('cl-none').onclick = () => { close(); onPick(null); };
      } else {
        const keep = () => { q = document.getElementById('nc-n').value; ape0 = document.getElementById('nc-a').value; tel0 = document.getElementById('nc-t').value; };
        document.getElementById('nc-fe').onchange = (e) => { keep(); fe = e.target.checked; draw(); };
        document.getElementById('cl-back').onclick = () => { keep(); nuevo = false; draw(); };
        document.getElementById('nc-ok').onclick = () => {
          const nombres = document.getElementById('nc-n').value.trim().replace(/\s+/g, ' '), apellidos = document.getElementById('nc-a').value.trim().replace(/\s+/g, ' ');
          const nombre = `${nombres} ${apellidos}`.trim(), tel = soloDig(document.getElementById('nc-t').value);
          const err = (t) => (document.getElementById('nc-err').innerHTML = `<div class="inv-alert bad">${t}</div>`);
          if (nombres.length < 2) return err('Escribe los nombres del cliente.');
          // Para la factura electrónica de una persona (CC, CE o pasaporte) la DIAN pide nombres y apellidos; con NIT va la razón social.
          if (fe && !apellidos && document.getElementById('nc-td').value !== 'NIT') return err('Escribe los apellidos: la factura electrónica a una persona los necesita.');
          if (tel && !/^3\d{9}$/.test(tel)) return err('El celular debe tener 10 dígitos y empezar por 3.');
          const ya = D.clientes.find((c) => norm(c.nombre) === norm(nombre) || (tel && soloDig(c.tel) === tel));
          if (ya) return err(`Ya existe ${ya.nombre}${ya.tel ? ' (' + ya.tel + ')' : ''}. Vuelve a la lista y elígelo.`);
          const c = { nombre, nombres, apellidos, tel: tel ? `${tel.slice(0, 3)} ${tel.slice(3, 6)} ${tel.slice(6)}` : '', doc: '', correo: '', fe: false, compras: 0, ultima: 'Nuevo', gastado: 0, sellos: 0, premios: [], seg: 'Nuevo', visitas: 0 };
          if (fe) { const e = datosFE(c, leerFE($modal)); if (e) return err(e); }
          D.clientes.unshift(c);
          close(); toast(`${nombre} quedó en tu base de clientes${c.fe ? ' · pide factura electrónica' : ''}`); onPick(c);
        };
      }
    };
    draw();
  }

  window.CLI = { elegir, datosFE, feCampos, leerFE, buscar };
})();
