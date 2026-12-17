// Diagnóstico de la hoja de ruta → CRM (PerfectFlow). Kept outside PerfectFlow core.
//
// Cuando una creadora completa el diagnóstico gratuito en hoja-de-ruta/index.html,
// medicion.js escucha el evento `diagnostico_resultado` en window.dataLayer y envía
// los datos a este flujo.
//
// El flujo busca la ficha del contacto por correo (`model=contacto`):
// - Si ya existe, le suma `diagnostico_resultado`, `diagnostico_respuestas`,
//   la etiqueta `Diagnóstico` y completa `objetivo_6m` si estaba vacío (sin pisar
//   notas que una setter o closer haya cargado a mano).
// - Si todavía no existe, crea el contacto con esos datos y canal Landing /
//   vía «Diagnóstico Hoja de Ruta».
//
// La página es pública, así que todo se valida, se recorta y nada de la ficha
// sale en la respuesta.
import crypto from 'node:crypto';
import net from 'node:net';

const namespace = 'cym:dx:';
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const parse = value => { if (typeof value !== 'string') return value; try { return JSON.parse(value); } catch { return undefined; } };
const response = (status, result) => ({ status, result });

export function redis(...args) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: 'redis', port: 6379 }); let buffer = Buffer.alloc(0);
    const fail = () => { socket.destroy(); reject(new Error('State unavailable')); };
    socket.setTimeout(5000, fail); socket.on('error', fail);
    socket.on('connect', () => socket.write('*' + args.length + '\r\n' + args.map(v => { const t = String(v); return '$' + Buffer.byteLength(t) + '\r\n' + t + '\r\n'; }).join('')));
    socket.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      const text = buffer.toString(), end = text.indexOf('\r\n');
      if (end < 0) return;
      if (text[0] === '$') {
        const len = Number(text.slice(1, end));
        if (len < 0) { socket.end(); return resolve(null); }
        if (buffer.length < end + 2 + len) return;
        socket.end(); return resolve(text.slice(end + 2, end + 2 + len));
      }
      socket.end();
      if (text[0] === ':') resolve(Number(text.slice(1, end))); else if (text[0] === '-') fail(); else resolve(text.slice(1, end));
    });
  });
}

const countScript = "local n=redis.call('INCR',KEYS[1]);if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end;return n";
const lockScript = "if redis.call('SET',KEYS[1],ARGV[1],'NX','PX',ARGV[2]) then return 1 end;return 0";
const releaseScript = "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end;return 0";

const RESULTADOS = {
  monetizar: 'Monetizar',
  lanzar: 'Lanzar',
  en_el_medio: 'En el medio'
};

const clean = (value, max) => {
  if (typeof value !== 'string') return null;
  const s = value.replace(/\r\n?/g, '\n').trim().slice(0, max);
  return s || null;
};
const int = (value, max) => {
  if (value === undefined || value === null || value === '') return null;
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : null;
};

export function fieldsFrom(p, { now = Date.now() } = {}) {
  if (!p || typeof p !== 'object') return null;
  const email = String(p.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) return null;
  const resultado = String(p.resultado || '').trim();
  const resultado_label = RESULTADOS[resultado];
  if (!resultado_label) return null;

  const nombre = clean(p.nombre, 120);
  const meta_6_meses = clean(p.meta_6_meses, 1000);
  const puntos_monetizar = int(p.puntos_monetizar, 100);
  const puntos_lanzar = int(p.puntos_lanzar, 100);

  const respuestas = [];
  if (p.respuestas && typeof p.respuestas === 'object' && !Array.isArray(p.respuestas)) {
    for (const [q, a] of Object.entries(p.respuestas).slice(0, 15)) {
      const cq = clean(q, 200), ca = clean(String(a ?? ''), 400);
      if (cq && ca) respuestas.push([cq, ca]);
    }
  }

  const fecha = new Date(now).toISOString().slice(0, 10);
  const pts = (puntos_monetizar !== null && puntos_lanzar !== null)
    ? ` (Monetizar: ${puntos_monetizar} · Lanzar: ${puntos_lanzar})`
    : '';
  const lines = [`Resultado: ${resultado_label}${pts}`, `Fecha: ${fecha}`];
  if (meta_6_meses) lines.push(`Meta a 6 meses: ${meta_6_meses}`);
  if (respuestas.length) {
    lines.push('');
    for (const [q, a] of respuestas) lines.push(`• ${q}\n  ${a}`);
  }

  return {
    email,
    nombre,
    resultado,
    resultado_label,
    meta_6_meses,
    puntos_monetizar,
    puntos_lanzar,
    resumen: lines.join('\n').slice(0, 4000),
    utm_source: clean(p.utm_source, 120),
    utm_medium: clean(p.utm_medium, 120),
    utm_campaign: clean(p.utm_campaign, 160)
  };
}

export function makeHandler({ state = redis, request = fetch, now = () => Date.now() } = {}) {
  return async inputs => {
    const p = parse(inputs.payload) || {}, headers = parse(inputs.headers) || {};
    if (!(parse(inputs.allowedOrigins) || []).includes(String(headers.origin || ''))) return response(403, { ok: false });

    const ip = hash(String(headers['x-real-ip'] || String(headers['x-forwarded-for'] || '').split(',').pop().trim() || 'unknown'));
    if (await state('EVAL', countScript, 1, namespace + 'rate:' + ip, 600) > 30) return response(429, { ok: false });

    const fields = fieldsFrom(p, { now: now() });
    if (!fields) return response(400, { ok: false });

    const base = String(inputs.baseUrl || 'http://fs:3000').replace(/\/$/, '') + '/api/v1/automation';
    const model = String(inputs.model || 'contacto');
    const h = { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' };
    if (inputs.apiToken) h.Authorization = 'Basic ' + Buffer.from('activepieces:' + inputs.apiToken).toString('base64');
    const call = async (method, path, body) => {
      const r = await request(base + path, { method, headers: h, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(method + ' ' + path.split('?')[0] + ' → ' + r.status + ' ' + (await r.text()).slice(0, 300));
      return r.json();
    };

    const lockKey = namespace + 'lock:' + hash(fields.email);
    const owner = crypto.randomUUID();
    let locked = false;
    for (let i = 0; i < 20; i++) {
      if (await state('EVAL', lockScript, 1, lockKey, owner, 5000)) { locked = true; break; }
      await new Promise(r => setTimeout(r, 250));
    }
    if (!locked) return response(503, { ok: false });

    const buildPatch = existing => {
      const custom_fields = {
        diagnostico_resultado: fields.resultado_label,
        diagnostico_respuestas: fields.resumen
      };
      if (fields.meta_6_meses && !String(existing?.custom_fields?.objetivo_6m || '').trim()) {
        custom_fields.objetivo_6m = fields.meta_6_meses;
      }
      const record = { tags: { add: ['Diagnóstico'] }, custom_fields };
      const curName = String(existing?.full_name || '').trim();
      if (fields.nombre && (!curName || curName.toLowerCase() === fields.email)) {
        record.full_name = fields.nombre;
      }
      return { record };
    };

    try {
      const found = await call('GET', '/records/Entity?' + new URLSearchParams({ model, email: fields.email, limit: '1' }));
      const existing = found.records?.[0];

      if (existing?.id) {
        await call('PATCH', '/records/Entity/' + encodeURIComponent(existing.id), buildPatch(existing));
      } else {
        const custom_fields = {
          canal: 'Landing',
          via_entrada: 'Diagnóstico Hoja de Ruta',
          diagnostico_resultado: fields.resultado_label,
          diagnostico_respuestas: fields.resumen
        };
        if (fields.meta_6_meses) custom_fields.objetivo_6m = fields.meta_6_meses;
        if (fields.utm_source) custom_fields.utm_source = fields.utm_source;
        if (fields.utm_medium) custom_fields.utm_medium = fields.utm_medium;
        if (fields.utm_campaign) custom_fields.utm_campaign = fields.utm_campaign;

        const saved = await call('POST', '/records/Entity?model=' + encodeURIComponent(model), {
          record: {
            email: fields.email,
            full_name: fields.nombre || fields.email,
            tags: ['Diagnóstico'],
            custom_fields
          }
        });
        // Si deduplicó contra una ficha que ya existía, aseguramos que los campos del diagnóstico queden actualizados.
        if (saved?.deduplicated && saved.id) {
          await call('PATCH', '/records/Entity/' + encodeURIComponent(saved.id), buildPatch(saved));
        }
      }

      return response(200, { ok: true });
    } finally {
      await state('EVAL', releaseScript, 1, lockKey, owner);
    }
  };
}

export const code = makeHandler();
