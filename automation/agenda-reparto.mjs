// Reparto de la agenda por setter. Kept outside PerfectFlow core.
//
// La landing (hojas de ruta) pregunta con el correo de la persona y este flujo
// responde SOLO de qué setter es: { setter: 'paola' | 'maria' | null }. Ningún
// otro dato de la ficha sale de aquí, porque la página es pública y cualquiera
// puede escribir un correo ajeno. La regla de qué closer atiende a cada setter,
// los links de Calendly y el sorteo viven en la landing.
//
// De quién es el lead, en este orden:
//   1. La relación `ownerRelation` de la ficha (la dueña anotada en el CRM).
//   2. La etapa actual, según `stateMap` (p. ej. contactada_pao → paola).
// Todo es configuración del paso, no código: otro cliente cambia los inputs.
import crypto from 'node:crypto';
import net from 'node:net';

const namespace = 'cym:agenda:';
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
      socket.end();
      if (text[0] === ':') resolve(Number(text.slice(1, end))); else if (text[0] === '-') fail(); else resolve(text.slice(1, end));
    });
  });
}
const countScript = "local n=redis.call('INCR',KEYS[1]);if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end;return n";

// Quién es la dueña según la ficha. `setters` mapea el correo de la usuaria
// (lo que trae la relación) al código que entiende la landing.
export function ownerOf(record, { ownerRelation, setters, stateMap }) {
  if (!record) return null;
  const linked = record.relations?.[ownerRelation]?.records?.[0];
  const byRelation = linked && setters[String(linked.email || '').toLowerCase()];
  if (byRelation) return byRelation;
  return stateMap[String(record.state || '')] || null;
}

export function makeHandler({ state = redis, request = fetch } = {}) {
  return async inputs => {
    const p = parse(inputs.payload) || {}, headers = parse(inputs.headers) || {};
    if (!(parse(inputs.allowedOrigins) || []).includes(String(headers.origin || ''))) return response(403, { ok: false });
    if (p.action !== 'route') return response(400, { ok: false });
    const ip = hash(String(headers['x-real-ip'] || String(headers['x-forwarded-for'] || '').split(',').pop().trim() || 'unknown'));
    if (await state('EVAL', countScript, 1, namespace + 'rate:' + ip, 600) > 30) return response(429, { ok: false });
    const email = String(p.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return response(200, { setter: null });
    const setters = Object.fromEntries(Object.entries(parse(inputs.setters) || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const config = { ownerRelation: String(inputs.ownerRelation || ''), setters, stateMap: parse(inputs.stateMap) || {} };
    const base = String(inputs.baseUrl || 'http://fs:3000').replace(/\/$/, '');
    const q = new URLSearchParams({ model: String(inputs.model || ''), email, limit: '1' });
    const h = { Accept: 'application/json', 'X-Forwarded-Proto': 'https' };
    if (inputs.apiToken) h.Authorization = 'Basic ' + Buffer.from('activepieces:' + inputs.apiToken).toString('base64');
    // Si el CRM no responde, la landing reparte al azar: nadie se queda sin agendar.
    try {
      const r = await request(base + '/api/v1/automation/records/Entity?' + q, { headers: h, signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error('lookup status ' + r.status);
      const j = await r.json();
      return response(200, { setter: ownerOf(j.records?.[0], config) });
    } catch (error) {
      console.error('owner lookup failed', error.message);
      return response(200, { setter: null, unknown: true });
    }
  };
}
export const code = makeHandler();
