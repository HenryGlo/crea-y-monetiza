import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeHandler, fieldsFrom } from '../automation/hoja-de-ruta-medicion.mjs';

const NOW = Date.parse('2026-12-07T15:00:00Z');
const config = { model: 'visita_hoja_ruta', pages: ['junior', 'programa'], allowedOrigins: ['https://campuscreaymonetiza.com'] };

// Un redis de mentira con lo que usa el paso: EVAL de los tres scripts, GET, SET, DEL.
function fakeRedis() {
  const kv = new Map();
  return async (cmd, ...a) => {
    if (cmd === 'GET') return kv.has(a[0]) ? kv.get(a[0]) : null;
    if (cmd === 'SET') { kv.set(a[0], a[1]); return 'OK'; }
    if (cmd === 'DEL') { kv.delete(a[0]); return 1; }
    const [script, , key, arg] = a;
    if (script.includes('INCR')) { const n = (kv.get(key) || 0) + 1; kv.set(key, n); return n; }
    if (script.includes("'NX'")) { if (kv.has(key)) return 0; kv.set(key, '1'); return 1; }
    const c = Number(kv.get(key) || 0); if (Number(arg) <= c) return 0; kv.set(key, Number(arg)); return 1;
  };
}
function harness() {
  const calls = [], records = [];
  const request = async (url, opts) => {
    const u = new URL(url), body = opts.body && JSON.parse(opts.body);
    calls.push({ method: opts.method, path: u.pathname, query: Object.fromEntries(u.searchParams), body });
    if (opts.method === 'GET') return { ok: true, json: async () => ({ records: records.filter(r => r.custom_fields.visita_id === u.searchParams.get('visita_id')) }) };
    if (opts.method === 'POST') { const r = { id: records.length + 1, ...body.record }; records.push(r); return { ok: true, json: async () => r }; }
    const r = records.find(x => String(x.id) === u.pathname.split('/').pop()); Object.assign(r.custom_fields, body.record.custom_fields);
    return { ok: true, json: async () => r };
  };
  const handler = makeHandler({ state: fakeRedis(), request, now: () => NOW });
  const run = (payload, origin = 'https://campuscreaymonetiza.com') => handler({ ...config, headers: { origin }, payload: JSON.stringify(payload) });
  return { run, calls, records };
}
const visita = (extra = {}) => ({ visita_id: 'v_abcdefghijkl', pagina: 'junior', seq: 1, entro_at: '2026-12-07T14:59:00Z', ...extra });

test('the first send creates the visit; later ones update the same record', async () => {
  const h = harness();
  assert.equal((await h.run(visita())).status, 200);
  await h.run(visita({ seq: 2, play_at: '2026-12-07T14:59:10Z', segundos: 30, duracion: 412, hito: 0 }));
  assert.equal(h.records.length, 1);
  assert.deepEqual(h.calls.map(c => c.method), ['GET', 'POST', 'PATCH']);
  assert.equal(h.records[0].custom_fields.segundos, 30);
  assert.equal(h.records[0].full_name, 'Visita anónima · junior');
});

test('a late send (lower seq) is dropped and never overwrites newer data', async () => {
  const h = harness();
  await h.run(visita({ seq: 5, segundos: 120 }));
  const res = await h.run(visita({ seq: 3, segundos: 40 }));
  assert.deepEqual(res.result, { ok: true, stale: true });
  assert.equal(h.records[0].custom_fields.segundos, 120);
});

test('two sends at once create one record and keep the second one\'s data', async () => {
  const h = harness();
  await Promise.all([h.run(visita({ seq: 1 })), h.run(visita({ seq: 2, play_at: '2026-12-07T14:59:10Z' }))]);
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0].custom_fields.play_at, '2026-12-07T14:59:10.000Z');
});

test('the email names the record once known, and a send without it does not erase it', async () => {
  const h = harness();
  await h.run(visita({ seq: 1, correo: ' Ana@Example.com ', whatsapp: '+57 300 123 4567' }));
  await h.run(visita({ seq: 2 }));
  assert.equal(h.records[0].custom_fields.correo, 'ana@example.com');
  assert.equal(h.records[0].custom_fields.whatsapp, '+573001234567');
  assert.equal(h.records[0].full_name, 'ana@example.com · junior');
  assert.equal('correo' in h.calls.at(-1).body.record.custom_fields, false);
});

test('page input is validated and trimmed', () => {
  const f = fieldsFrom({ ...visita(), play_at: '2031-01-01T00:00:00Z', segundos: -4, hito: 33, correo: 'x', utm_source: 'a'.repeat(500) },
    { pages: ['junior'], now: NOW });
  assert.equal(f.play_at, null);
  assert.equal(f.segundos, null);
  assert.equal(f.hito, 0);
  assert.equal(f.correo, null);
  assert.equal(f.utm_source.length, 120);
  assert.equal(fieldsFrom({ ...visita(), pagina: 'otra' }, { pages: ['junior'], now: NOW }), null);
  assert.equal(fieldsFrom({ ...visita(), visita_id: '../../x' }, { pages: ['junior'], now: NOW }), null);
});

test('foreign origins, bad payloads and floods are refused', async () => {
  const h = harness();
  assert.equal((await h.run(visita(), 'https://evil.example')).status, 403);
  assert.equal((await h.run({ pagina: 'junior', seq: 1 })).status, 400);
  assert.equal((await h.run(visita({ seq: 0 }))).status, 400);
  let last; for (let i = 0; i < 302; i++) last = await h.run(visita({ seq: 10 + i }));
  assert.equal(last.status, 429);
});

test('the importable template runs exactly the tested source', () => {
  const tpl = JSON.parse(fs.readFileSync(new URL('../automation/hoja-de-ruta-medicion.template.json', import.meta.url), 'utf8'));
  const src = fs.readFileSync(new URL('../automation/hoja-de-ruta-medicion.mjs', import.meta.url), 'utf8');
  assert.equal(tpl.trigger.nextAction.settings.sourceCode.code, src);
});
