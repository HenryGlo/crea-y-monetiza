import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeHandler, fieldsFrom } from '../automation/hoja-de-ruta-diagnostico.mjs';

const NOW = Date.parse('2026-12-17T15:00:00Z');
const config = { model: 'contacto', allowedOrigins: ['https://campuscreaymonetiza.com'] };

function fakeRedis() {
  const kv = new Map();
  return async (cmd, ...a) => {
    const [script, , key, arg1] = a;
    if (script.includes('INCR')) { const n = (kv.get(key) || 0) + 1; kv.set(key, n); return n; }
    if (script.includes("'NX'")) { if (kv.has(key)) return 0; kv.set(key, arg1); return 1; }
    if (script.includes('DEL')) { if (kv.get(key) === arg1) { kv.delete(key); return 1; } return 0; }
    return null;
  };
}

function harness(initialRecords = []) {
  const calls = [], records = initialRecords.map(r => structuredClone(r));
  const request = async (url, opts) => {
    const u = new URL(url), body = opts.body && JSON.parse(opts.body);
    calls.push({ method: opts.method, path: u.pathname, query: Object.fromEntries(u.searchParams), body });
    if (opts.method === 'GET') {
      const email = u.searchParams.get('email');
      return { ok: true, json: async () => ({ records: records.filter(r => r.email === email) }) };
    }
    if (opts.method === 'POST') {
      const r = { id: records.length + 1, ...body.record, custom_fields: { ...body.record.custom_fields } };
      records.push(r);
      return { ok: true, json: async () => r };
    }
    const r = records.find(x => String(x.id) === u.pathname.split('/').pop());
    if (body.record.full_name) r.full_name = body.record.full_name;
    if (body.record.tags?.add) r.tags = Array.from(new Set([...(r.tags || []), ...body.record.tags.add]));
    Object.assign(r.custom_fields, body.record.custom_fields);
    return { ok: true, json: async () => r };
  };
  const handler = makeHandler({ state: fakeRedis(), request, now: () => NOW });
  const run = (payload, origin = 'https://campuscreaymonetiza.com') =>
    handler({ ...config, headers: { origin }, payload: JSON.stringify(payload) });
  return { run, calls, records };
}

const sample = (extra = {}) => ({
  email: ' Ana@Ejemplo.com ',
  nombre: 'Ana',
  resultado: 'monetizar',
  meta_6_meses: 'Cobrar mis primeras colaboraciones',
  puntos_monetizar: 10,
  puntos_lanzar: 2,
  respuestas: {
    '¿Qué te gustaría hacer hoy?': 'Crear contenido con más estructura | Hacer contratos con marcas',
    '¿Ya te han pagado por crear contenido?': 'Todavía no, pero ganas no me faltan'
  },
  ...extra
});

test('creates a new contact when email does not exist yet', async () => {
  const h = harness();
  const res = await h.run(sample({ utm_source: 'instagram', utm_medium: 'setter', utm_campaign: 'hoja-ruta' }));
  assert.equal(res.status, 200);
  assert.deepEqual(h.calls.map(c => c.method), ['GET', 'POST']);
  assert.equal(h.records.length, 1);
  assert.equal(h.records[0].email, 'ana@ejemplo.com');
  assert.equal(h.records[0].full_name, 'Ana');
  assert.deepEqual(h.records[0].tags, ['Diagnóstico']);
  assert.equal(h.records[0].custom_fields.canal, 'Landing');
  assert.equal(h.records[0].custom_fields.via_entrada, 'Diagnóstico Hoja de Ruta');
  assert.equal(h.records[0].custom_fields.diagnostico_resultado, 'Monetizar');
  assert.equal(h.records[0].custom_fields.objetivo_6m, 'Cobrar mis primeras colaboraciones');
  assert.equal(h.records[0].custom_fields.utm_source, 'instagram');
  assert.match(h.records[0].custom_fields.diagnostico_respuestas, /Resultado: Monetizar \(Monetizar: 10 · Lanzar: 2\)/);
  assert.match(h.records[0].custom_fields.diagnostico_respuestas, /¿Qué te gustaría hacer hoy\?/);
});

test('updates existing contact by email without overwriting existing objetivo_6m or full_name', async () => {
  const h = harness([{
    id: 42,
    email: 'ana@ejemplo.com',
    full_name: 'Ana María López',
    tags: ['IG'],
    custom_fields: { objetivo_6m: 'Nota previa de la setter' }
  }]);
  const res = await h.run(sample({ resultado: 'en_el_medio', puntos_monetizar: 5, puntos_lanzar: 6 }));
  assert.equal(res.status, 200);
  assert.deepEqual(h.calls.map(c => c.method), ['GET', 'PATCH']);
  assert.equal(h.records[0].full_name, 'Ana María López');
  assert.deepEqual(h.records[0].tags, ['IG', 'Diagnóstico']);
  assert.equal(h.records[0].custom_fields.diagnostico_resultado, 'En el medio');
  assert.equal(h.records[0].custom_fields.objetivo_6m, 'Nota previa de la setter');
  assert.match(h.records[0].custom_fields.diagnostico_respuestas, /Meta a 6 meses: Cobrar mis primeras colaboraciones/);
});

test('fills objetivo_6m and full_name on existing contact when they were empty or email-only', async () => {
  const h = harness([{
    id: 99,
    email: 'ana@ejemplo.com',
    full_name: 'ana@ejemplo.com',
    tags: [],
    custom_fields: { objetivo_6m: '' }
  }]);
  await h.run(sample({ resultado: 'lanzar' }));
  assert.equal(h.records[0].full_name, 'Ana');
  assert.equal(h.records[0].custom_fields.diagnostico_resultado, 'Lanzar');
  assert.equal(h.records[0].custom_fields.objetivo_6m, 'Cobrar mis primeras colaboraciones');
});

test('validates payload, rejects foreign origins and rate-limits floods', async () => {
  assert.equal(fieldsFrom({ email: 'bad', resultado: 'monetizar' }), null);
  assert.equal(fieldsFrom({ email: 'a@b.co', resultado: 'otro' }), null);

  const h = harness();
  assert.equal((await h.run(sample(), 'https://evil.example')).status, 403);
  assert.equal((await h.run({ email: 'a@b.co', resultado: 'invalido' })).status, 400);

  let last;
  for (let i = 0; i < 31; i++) last = await h.run(sample());
  assert.equal(last.status, 429);
});

test('the importable template runs exactly the tested source', () => {
  const tpl = JSON.parse(fs.readFileSync(new URL('../automation/hoja-de-ruta-diagnostico.template.json', import.meta.url), 'utf8'));
  const src = fs.readFileSync(new URL('../automation/hoja-de-ruta-diagnostico.mjs', import.meta.url), 'utf8');
  assert.equal(tpl.trigger.nextAction.settings.sourceCode.code, src);
});
