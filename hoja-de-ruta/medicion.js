// Medición de las hojas de ruta → CRM (PerfectFlow).
//
// Las páginas ya anuncian lo que pasa en window.dataLayer (video_play,
// video_segundos, video_25…90, reveal, agenda_abrir, agenda_enviar). Este
// archivo escucha esos mismos eventos —así la página no cambia si mañana se
// conecta Google Tag Manager— y guarda el ESTADO de la visita: una persona en
// una página es una sola ficha en el CRM, que se va completando.
//
// Quién es: el correo llega por `?email=` (el link que mandan las setters) o al
// enviar la agenda, y se recuerda en este navegador para las visitas siguientes.
// Nada personal se pone en dataLayer: el correo va directo al CRM.
//
// De dónde vino: los utm_* y la página de origen de la PRIMERA llegada (también
// si entró por la portada de los dos botones), guardados en este navegador.
(function () {
  var ENDPOINT = 'https://automation.creaymonetiza.perfectflow.cloud/api/v1/webhooks/sE9iYHo0qpxtXpNlGok3A';
  var PAGINAS = ['junior', 'programa'];
  var pagina = (location.pathname.split('/').pop() || 'index').replace(/\.html$/, '') || 'index';
  var correoValido = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function leer(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function guardar(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function ahora() { return new Date().toISOString(); }

  // Primera llegada: utm y origen. No se pisan con las visitas siguientes.
  var q = new URLSearchParams(location.search);
  var origen = leer('hr-origen') || {};
  if (!origen.fijado) {
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content'].forEach(function (k) { if (q.get(k)) origen[k] = q.get(k).slice(0, 200); });
    if (document.referrer && document.referrer.indexOf(location.host) < 0) origen.referrer = document.referrer.slice(0, 300);
    origen.fijado = true;
    guardar('hr-origen', origen);
  }
  var deUrl = (q.get('email') || '').trim().toLowerCase();
  if (correoValido.test(deUrl)) guardar('hr-correo', deUrl);

  if (PAGINAS.indexOf(pagina) < 0) return; // la portada sólo recuerda de dónde vino

  var clave = 'hr-visita-' + pagina;
  var estado = leer(clave);
  if (!estado || !estado.visita_id) {
    var azar = (window.crypto && crypto.getRandomValues) ? Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(12)), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('') : String(Math.random()).slice(2) + Date.now();
    estado = { visita_id: 'v_' + azar, pagina: pagina, entro_at: ahora(), seq: 0, segundos: 0, hito: 0 };
  }

  function marcar(campo) { if (!estado[campo]) estado[campo] = ahora(); }

  var enVuelo = false, pendiente = false, timer = null;
  function enviar(ya) {
    clearTimeout(timer);
    if (!ya) { timer = setTimeout(function () { enviar(true); }, 600); return; }
    if (enVuelo) { pendiente = true; return; }
    estado.seq += 1; guardar(clave, estado);
    var cuerpo = {}; for (var k in estado) cuerpo[k] = estado[k];
    cuerpo.correo = estado.correo || leer('hr-correo') || undefined;
    var o = leer('hr-origen') || {};
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'referrer'].forEach(function (k) { if (o[k]) cuerpo[k] = o[k]; });
    enVuelo = true;
    // text/plain y no-cors: el navegador no pregunta antes (sin preflight) y
    // keepalive deja que salga aunque la persona ya se esté yendo al calendario.
    fetch(ENDPOINT, { method: 'POST', mode: 'no-cors', keepalive: true, credentials: 'omit',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(cuerpo) })
      .catch(function () {})
      .then(function () { enVuelo = false; if (pendiente) { pendiente = false; enviar(true); } });
  }

  function atender(d) {
    if (!d || typeof d !== 'object' || !d.event) return;
    switch (d.event) {
      case 'video_play': marcar('play_at'); break;
      case 'video_segundos':
        if (d.segundos > (estado.segundos || 0)) estado.segundos = d.segundos;
        if (d.total) estado.duracion = d.total;
        if (d.segundos % 30 !== 0) { guardar(clave, estado); return; } // al CRM cada 30 s, no cada 10
        break;
      case 'video_25': case 'video_50': case 'video_75': case 'video_90':
        estado.hito = Math.max(estado.hito || 0, Number(d.event.slice(6))); break;
      case 'reveal': marcar('reveal_at'); break;
      case 'agenda_abrir': marcar('agenda_abrir_at'); break;
      case 'agenda_enviar': marcar('agenda_enviar_at'); enviar(true); return;
      default: return;
    }
    enviar();
  }

  window.dataLayer = window.dataLayer || [];
  window.dataLayer.forEach(atender);
  var push = window.dataLayer.push;
  window.dataLayer.push = function () {
    for (var i = 0; i < arguments.length; i++) atender(arguments[i]);
    return push.apply(window.dataLayer, arguments);
  };

  // El formulario de agenda llama esto ANTES de anunciar agenda_enviar.
  window.hrMedicion = {
    identificar: function (correo, whatsapp) {
      correo = String(correo || '').trim().toLowerCase();
      if (correoValido.test(correo)) { estado.correo = correo; guardar('hr-correo', correo); }
      if (whatsapp) estado.whatsapp = String(whatsapp).replace(/[^\d+]/g, '').slice(0, 17);
      guardar(clave, estado);
    }
  };

  // Al irse: lo que quedó sin mandar (los segundos entre un envío y otro).
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') enviar(true); });
  enviar(); // la entrada
})();
