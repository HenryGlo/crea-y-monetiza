// Medición del video de las hojas de ruta → PerfectFlow. Kept outside PerfectFlow core.
//
// La página (hoja-de-ruta/medicion.js) manda el estado ACUMULADO de una visita:
// una persona en una página es una ficha «Visita a hoja de ruta», y cada envío
// la deja como está en el navegador (cuándo entró, dio play, llegó al final,
// abrió y envió la agenda; segundos vistos; utm; correo cuando lo sabe).
//
// Por qué el estado y no los eventos sueltos: el navegador lo tiene ordenado y
// nunca retrocede, así que un envío viejo que llega tarde (`seq` menor) se
// descarta y no pisa uno nuevo. Ninguna cuenta depende de que lleguen todos.
//
// Lo único que confía en la página es su propio dato: es pública, así que todo
// se valida, se recorta, y nada de la ficha sale en la respuesta.
import crypto from 'node:crypto';
import net from 'node:net';

const namespace = 'cym:hr:';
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
// Acepta el envío sólo si su `seq` es mayor que el último aceptado de esa visita.
const seqScript = "local c=tonumber(redis.call('GET',KEYS[1]) or '0');local n=tonumber(ARGV[1]);if n<=c then return 0 end;redis.call('SET',KEYS[1],n,'EX',ARGV[2]);return 1";
const lockScript = "if redis.call('SET',KEYS[1],'1','NX','PX',ARGV[1]) then return 1 end;return 0";

const STAMPS = ['entro_at', 'play_at', 'reveal_at', 'agenda_abrir_at', 'agenda_enviar_at'];
const TEXTS = { utm_source: 120, utm_medium: 120, utm_campaign: 160, utm_content: 200, referrer: 300 };
const MILESTONES = [0, 25, 50, 75, 90];
const DAY = 86400;

const stamp = (value, now) => {
  const t = Date.parse(String(value || ''));
  // Ni del futuro ni de hace más de 60 días: un reloj mal puesto no inventa fechas.
  return Number.isFinite(t) && t <= now + 300000 && t >= now - 60 * DAY * 1000 ? new Date(t).toISOString() : null;
};
const int = (value, max) => { const n = Math.floor(Number(value)); return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : null; };

// Lo que la página manda → los campos de la ficha. null = no lo sabe todavía.
export function fieldsFrom(p, { pages, now = Date.now() }) {
  const id = String(p.visita_id || '');
  if (!/^[A-Za-z0-9_-]{12,64}$/.test(id) || !pages.includes(p.pagina)) return null;
  const f = { visita_id: id, pagina: p.pagina };
  for (const k of STAMPS) f[k] = stamp(p[k], now);
  f.segundos = int(p.segundos, 6 * 3600);
  f.duracion = int(p.duracion, 6 * 3600);
  f.hito = MILESTONES.includes(Number(p.hito)) ? Number(p.hito) : 0;
  const email = String(p.correo || '').trim().toLowerCase();
  f.correo = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? email : null;
  const wa = String(p.whatsapp || '').replace(/[^\d+]/g, '');
  f.whatsapp = /^\+?\d{7,16}$/.test(wa) ? wa : null;
  for (const [k, max] of Object.entries(TEXTS)) f[k] = String(p[k] || '').trim().slice(0, max) || null;
  return f;
}

export function makeHandler({ state = redis, request = fetch, now = () => Date.now() } = {}) {
  return async inputs => {
    const p = parse(inputs.payload) || {}, headers = parse(inputs.headers) || {};
    if (!(parse(inputs.allowedOrigins) || []).includes(String(headers.origin || ''))) return response(403, { ok: false });
    const ip = hash(String(headers['x-real-ip'] || String(headers['x-forwarded-for'] || '').split(',').pop().trim() || 'unknown'));
    if (await state('EVAL', countScript, 1, namespace + 'rate:' + ip, 600) > 300) return response(429, { ok: false });

    const fields = fieldsFrom(p, { pages: parse(inputs.pages) || [], now: now() });
    const seq = int(p.seq, 1e9);
    if (!fields || !seq) return response(400, { ok: false });
    if (!(await state('EVAL', seqScript, 1, namespace + 'seq:' + fields.visita_id, seq, 30 * DAY))) return response(200, { ok: true, stale: true });

    const base = String(inputs.baseUrl || 'http://fs:3000').replace(/\/$/, '') + '/api/v1/automation';
    const model = String(inputs.model || 'visita_hoja_ruta');
    const h = { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' };
    if (inputs.apiToken) h.Authorization = 'Basic ' + Buffer.from('activepieces:' + inputs.apiToken).toString('base64');
    const call = async (method, path, body) => {
      const r = await request(base + path, { method, headers: h, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(method + ' ' + path.split('?')[0] + ' → ' + r.status + ' ' + (await r.text()).slice(0, 300));
      return r.json();
    };

    // Lo que no se sabe no se escribe: un envío sin correo no borra el que ya estaba.
    const custom_fields = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null));
    const name = (fields.correo || 'Visita anónima') + ' · ' + fields.pagina;
    const idKey = namespace + 'rec:' + fields.visita_id;
    let recordId = await state('GET', idKey), created = false;
    if (!recordId) {
      // Dos envíos casi juntos de la misma visita: sólo uno crea la ficha; el
      // otro espera y después la actualiza con lo suyo.
      for (let i = 0; i < 20 && !(await state('EVAL', lockScript, 1, namespace + 'lock:' + fields.visita_id, 5000)); i++) {
        await new Promise(r => setTimeout(r, 250));
      }
      try {
        recordId = await state('GET', idKey);
        if (!recordId) {
          const found = await call('GET', '/records/Entity?' + new URLSearchParams({ model, visita_id: fields.visita_id, limit: '1' }));
          recordId = found.records?.[0]?.id;
        }
        if (!recordId) {
          const saved = await call('POST', '/records/Entity?model=' + encodeURIComponent(model), { record: { full_name: name, custom_fields } });
          recordId = saved.id ?? saved.record?.id; created = true;
        }
        if (recordId) await state('SET', idKey, String(recordId), 'EX', 30 * DAY);
      } finally {
        await state('DEL', namespace + 'lock:' + fields.visita_id);
      }
    }
    if (!created) await call('PATCH', '/records/Entity/' + encodeURIComponent(recordId), { record: { full_name: name, custom_fields } });
    return response(200, { ok: true });
  };
}
export const code = makeHandler();
