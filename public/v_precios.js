'use strict';
// Consultar precio sin abrir una venta: desde la caja (ventana, tecla F3 en el punto de venta) y como pantalla propia del menú.
// La pantalla para los clientes, pensada para un monitor fijo con lector de códigos, es /precios/<código>/ (ver public/precios/).
(() => {
  const A = Abasto, { e, fm, usd, ves, api } = A;
  const $ = (s, r = document) => r.querySelector(s);

  const unidad = (p) => (p.unidad_venta && p.unidad_venta !== 'unidad' ? ' / ' + e(p.unidad_venta) : '');
  function tarjeta(r) {
    if (r.tipo === 'producto') {
      const p = r.producto, et = p.etiqueta;
      return `<div class="precio-res">
        <div class="pr-nombre">${e(p.nombre)}</div><div class="muted">${[p.marca, p.presentacion].filter(Boolean).map(e).join(' · ')}</div>
        <div class="pr-precio">${usd(p.precio_usd)}<small>${unidad(p) || ' c/u'}</small></div>
        ${p.precio_ves != null ? `<div class="pr-ves">${ves(p.precio_ves)}${unidad(p)}</div>` : ''}
        ${et ? `<div class="pr-etiqueta"><b>Esta etiqueta:</b> ${fm(et.cantidad, 3)} ${e(et.unidad || '')} · ${usd(et.monto_usd)}${et.monto_ves != null ? ' · ' + ves(et.monto_ves) : ''}</div>` : ''}
        ${p.mayor ? `<div class="muted" style="margin-top:8px">${e(p.mayor.unidad || 'Caja')} de ${fm(p.mayor.unidades, 0)}: <b>${usd(p.mayor.precio_usd)}</b>${p.mayor.precio_ves != null ? ' · ' + ves(p.mayor.precio_ves) : ''}</div>` : ''}
        <div style="margin-top:10px">${p.existencia != null ? A.tag(p.disponible ? 'Disponible: ' + fm(p.existencia, 3) : 'Sin existencia', p.disponible ? 'ok' : 'bad') : A.tag(p.disponible ? 'Disponible' : 'Agotado', p.disponible ? 'ok' : 'bad')}</div>
      </div>`;
    }
    if (r.tipo === 'sin_precio') return `<div class="precio-res"><div class="pr-nombre">${e(r.producto.nombre)}</div><div class="bad">Este producto todavía no tiene precio de venta.</div></div>`;
    if (r.tipo === 'no_encontrado' || r.tipo === 'error') return `<div class="precio-res"><div class="bad" style="font-weight:700">${e(r.mensaje || 'No se encontró el producto')}</div></div>`;
    return '';
  }

  // Dibuja la consulta dentro de un contenedor y atiende el lector de códigos mientras esté visible
  function montar(cont) {
    cont.innerHTML = `<div class="row" style="gap:10px;flex-wrap:nowrap"><input id="pq" class="grow" placeholder="Escanea el código de barras o escribe el nombre…" autocomplete="off" autofocus><button class="btn pri" id="pgo">Consultar</button></div>
      <div id="pr" style="margin-top:14px"><div class="muted">Escanea la etiqueta de la balanza o el código del producto. No hace falta abrir una venta.</div></div>`;
    const q = $('#pq', cont), pr = $('#pr', cont);
    let tasa = null;
    function pintar(r) {
      tasa = r.tasa_usd_ves || tasa;
      if (r.tipo === 'lista') {
        pr.innerHTML = r.productos.length
          ? A.tabla([{ h: 'Producto', f: (p) => `<b>${e(p.nombre)}</b> <span class="muted">${e(p.presentacion || '')}</span>` }, { h: 'Precio', n: 1, f: (p) => `<b>${usd(p.precio_usd)}</b>${unidad(p)}` }, { h: 'Bs', n: 1, f: (p) => (p.precio_ves != null ? ves(p.precio_ves) : '') },
            { h: '', f: (p, i) => `<button class="btn sm" data-i="${i}">Ver</button>` }], r.productos, { vacio: '' })
          : '<div class="muted">No hay productos con ese nombre.</div>';
        pr.querySelectorAll('[data-i]').forEach((b) => { b.onclick = () => { pr.innerHTML = tarjeta({ tipo: 'producto', producto: r.productos[+b.dataset.i] }); q.select(); }; });
        return;
      }
      pr.innerHTML = tarjeta(r) + (tasa ? `<div class="muted" style="margin-top:10px;font-size:12px">Tasa del día: ${ves(tasa)} por dólar</div>` : '');
    }
    async function consultar(texto) {
      const t = String(texto || '').trim(); if (!t) return;
      try {
        const r = await api.get('/api/precio' + A.qs({ q: t }));
        pintar(r); A.lector.pitar(r.tipo === 'producto' || (r.tipo === 'lista' && r.productos.length > 0));
      } catch (er) { A.lector.pitar(false); A.fail(er); }
      q.value = ''; q.focus();
    }
    q.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); consultar(q.value); } });
    $('#pgo', cont).onclick = () => consultar(q.value);
    // Mientras la consulta está en pantalla, lo que lee el lector llega aquí. Si ya no está visible, se devuelve al que lo tenía antes (el punto de venta).
    const previo = A.lector.handler;
    A.lector.alLeer((c) => {
      if (!document.body.contains(cont)) { A.lector.alLeer(previo); return previo && previo(c); }
      consultar(c);
    });
    q.focus();
  }

  A.consultarPrecio = () => A.modal('Consultar precio', '<div id="cp"></div>', { ancho: true, onMount: (v) => montar(v.querySelector('#cp')) });

  A.vistas.precios = async (root) => {
    const url = `${location.origin}/precios/${A.S.empresa_codigo}/`;
    root.innerHTML = `<h1>Consultar precio</h1><div class="card" id="cp"></div>
      <div class="card"><h2>Pantalla de consulta para tus clientes</h2>
        <p class="muted">Abre esta dirección en el monitor que dejes en el pasillo, con un lector de códigos de barras conectado. El cliente acerca el producto o la etiqueta de la balanza y ve el precio en dólares y en bolívares, sin sesión y sin tocar el sistema de caja.</p>
        <div class="row" style="gap:10px;flex-wrap:wrap;align-items:center"><code id="pu" style="padding:6px 10px;background:var(--soft,#eef2f1);border-radius:8px;overflow-wrap:anywhere">${e(url)}</code><a class="btn" href="${e(url)}" target="_blank" rel="noopener">Abrir pantalla</a><button class="btn" id="pc">Copiar enlace</button></div>
        <p class="muted" style="font-size:12px;margin-top:8px">Consejo: en Chrome o Edge, abre la dirección y pulsa F11 para verla a pantalla completa. Si el monitor se queda fijo, puedes crear un acceso directo con <code>--kiosk ${e(url)}</code>.</p></div>`;
    montar($('#cp', root));
    $('#pc', root).onclick = async () => { try { await navigator.clipboard.writeText(url); A.ok('Enlace copiado'); } catch { A.fail(new Error('No se pudo copiar: selecciona el enlace y cópialo a mano')); } };
  };
})();
