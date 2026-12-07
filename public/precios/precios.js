'use strict';
// Pantalla de consulta de precios para los clientes: un monitor con un lector de códigos de barras (que "escribe" el código como un teclado).
// No pide sesión: los precios ya son públicos en la tienda. Muestra el precio en dólares y en bolívares, y lee las etiquetas de la balanza.
(() => {
  const slug = (() => { const m = location.pathname.match(/^\/precios\/([^/.]+)\/?/); return ((m && m[1]) || new URLSearchParams(location.search).get('e') || '').toLowerCase(); })();
  const $ = (id) => document.getElementById(id);
  const e = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n, d = 2) => Number(n).toLocaleString('es-VE', { minimumFractionDigits: d, maximumFractionDigits: d });
  const usd = (n) => '$ ' + num(n);
  const ves = (n) => 'Bs ' + num(n);
  const SEGUNDOS = 14;
  let tReinicio = null, ocupado = false;

  async function api(ruta) {
    let r;
    try { r = await fetch(ruta, { headers: slug ? { 'X-Empresa': slug } : {} }); } catch { throw new Error('Sin conexión con el sistema'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Error ' + r.status);
    return j;
  }
  const espera = () => {
    $('main').innerHTML = `<div class="espera"><div class="ico"><svg viewBox="0 0 24 24" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5v14M6 5v14M10 5v14M13 5v14M17 5v14M21 5v14"/></svg></div>
      <h2>Acerca el código de barras al lector</h2><p>Aquí verás el precio en dólares y en bolívares</p></div>`;
  };
  function programarReinicio() { clearTimeout(tReinicio); tReinicio = setTimeout(() => { espera(); $('q').value = ''; }, SEGUNDOS * 1000); }

  function tarjeta(p, tasa) {
    const et = p.etiqueta, u = p.unidad_venta && p.unidad_venta !== 'unidad' ? ' / ' + e(p.unidad_venta) : '';
    $('main').innerHTML = `<div class="res"><div class="nombre">${e(p.nombre)}</div><div class="det">${[p.marca, p.presentacion].filter(Boolean).map(e).join(' · ')}</div>
      <div class="usd">${usd(p.precio_usd)}<small>${u || ''}</small></div>${p.precio_ves != null ? `<div class="ves">${ves(p.precio_ves)}${u}</div>` : ''}
      ${et ? `<div class="et">Tu etiqueta: <b>${num(et.cantidad, 3)} ${e(et.unidad || '')}</b> = <b>${usd(et.monto_usd)}</b>${et.monto_ves != null ? ' · ' + ves(et.monto_ves) : ''}</div>` : ''}
      ${p.mayor ? `<div class="may">${e(p.mayor.unidad || 'Caja')} de ${num(p.mayor.unidades, 0)}: <b>${usd(p.mayor.precio_usd)}</b>${p.mayor.precio_ves != null ? ' · ' + ves(p.mayor.precio_ves) : ''}</div>` : ''}
      <div class="dis ${p.disponible ? 'ok' : 'no'}">${p.disponible ? 'Disponible' : 'Agotado por ahora'}</div></div>`;
  }
  function pintar(r) {
    if (r.tipo === 'producto') return tarjeta(r.producto, r.tasa_usd_ves);
    if (r.tipo === 'lista') {
      if (!r.productos.length) { $('main').innerHTML = '<div class="res malo"><div class="nombre">No encontramos ese producto</div><div class="det">Prueba con otra palabra o escanea el código de barras</div></div>'; return; }
      $('main').innerHTML = `<div class="lista">${r.productos.map((p, i) => `<button type="button" data-i="${i}"><span>${e(p.nombre)} <small style="color:var(--muted)">${e(p.presentacion || '')}</small></span><b>${usd(p.precio_usd)}</b></button>`).join('')}</div>`;
      $('main').querySelectorAll('[data-i]').forEach((b) => { b.onclick = () => { tarjeta(r.productos[+b.dataset.i], r.tasa_usd_ves); programarReinicio(); }; });
      return;
    }
    if (r.tipo === 'sin_precio') { $('main').innerHTML = `<div class="res malo"><div class="nombre">${e(r.producto.nombre)}</div><div class="det">Pregunta el precio en caja</div></div>`; return; }
    $('main').innerHTML = `<div class="res malo"><div class="nombre">No encontramos ese código</div><div class="det">Pregunta el precio en caja</div></div>`;
  }
  async function consultar(texto) {
    const t = String(texto || '').trim(); if (!t || ocupado) return;
    ocupado = true;
    try { pintar(await api('/api/app/precio?q=' + encodeURIComponent(t))); }
    catch (er) { $('main').innerHTML = `<div class="res malo"><div class="nombre">${e(er.message)}</div><div class="det">Pregunta el precio en caja</div></div>`; }
    finally { ocupado = false; $('q').value = ''; programarReinicio(); }
  }
  async function cargarEmpresa() {
    try {
      const c = await api('/api/app/config');
      $('nombre').textContent = c.empresa.nombre || 'Consulta de precios'; document.title = 'Precios · ' + (c.empresa.nombre || '');
      if (c.empresa.logo && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(c.empresa.logo)) { $('logo').src = c.empresa.logo; $('logo').hidden = false; }
      $('tasa').innerHTML = c.tasa_usd_ves ? `Dólar del día<b>${ves(c.tasa_usd_ves)}</b>` : '';
    } catch { /* se reintenta en 5 minutos */ }
  }

  // El lector escribe en el campo de abajo; si alguien toca otra cosa, el foco vuelve solo
  const q = $('q');
  q.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); clearTimeout(q._t); consultar(q.value); } });
  q.addEventListener('input', () => { clearTimeout(q._t); const v = q.value.trim(); if (v.length >= 3 && !/^\d+$/.test(v)) q._t = setTimeout(() => consultar(v), 700); });   // nombre escrito a mano: busca al dejar de teclear
  setInterval(() => { if (document.activeElement !== q) q.focus(); }, 1500);
  document.addEventListener('click', () => q.focus());
  $('pant').onclick = () => { const d = document.documentElement; (d.requestFullscreen ? d.requestFullscreen() : Promise.reject()).catch(() => {}); q.focus(); };
  espera(); cargarEmpresa(); setInterval(cargarEmpresa, 5 * 60 * 1000);
})();
