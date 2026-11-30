import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler, ownerOf } from '../automation/agenda-reparto.mjs';

const config = {
  model: 'contacto', ownerRelation: 'contacto_setter', allowedOrigins: ['https://campuscreaymonetiza.com'],
  setters: { 'Paola@x.com': 'paola', 'maria@x.com': 'maria' },
  stateMap: { contactada_pao: 'paola', contactada_mari: 'maria' }
};
const rel = email => ({ contacto_setter: { records: email ? [{ email }] : [] } });
function harness(records, { fail = false } = {}) {
  let n = 0; const asked = [];
  const state = async () => ++n;
  const request = async url => {
    asked.push(Object.fromEntries(new URL(url).searchParams));
    if (fail) throw new Error('down');
    return { ok: true, json: async () => ({ records }) };
  };
  const run = (payload, origin = 'https://campuscreaymonetiza.com') =>
    makeHandler({ state, request })({ ...config, headers: { origin }, payload: JSON.stringify(payload) });
  return { run, asked };
}

test('the owner relation wins over the current stage', () => {
  const c = { ...config, setters: { 'paola@x.com': 'paola', 'maria@x.com': 'maria' } };
  assert.equal(ownerOf({ state: 'contactada_mari', relations: rel('Paola@x.com') }, c), 'paola');
  assert.equal(ownerOf({ state: 'contactada_mari', relations: rel(null) }, c), 'maria');
  assert.equal(ownerOf({ state: 'llamada_agendada', relations: rel(null) }, c), null);
  assert.equal(ownerOf({ state: 'nuevo', relations: rel('otra@x.com') }, c), null);
  assert.equal(ownerOf(null, c), null);
});

test('answers only the setter code, looked up by the lowercased email', async () => {
  const h = harness([{ id: 1, full_name: 'Ana', state: 'en_conversacion', relations: rel('maria@x.com'), custom_fields: { secreto: 1 } }]);
  const res = await h.run({ action: 'route', email: ' Ana@Example.com ' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.result, { setter: 'maria' });
  assert.equal(h.asked[0].email, 'ana@example.com');
  assert.equal(h.asked[0].model, 'contacto');
});

test('unknown emails and bad input get null; the CRM being down also gets null so the page can still book', async () => {
  assert.deepEqual((await harness([]).run({ action: 'route', email: 'nadie@x.com' })).result, { setter: null });
  assert.deepEqual((await harness([]).run({ action: 'route', email: 'no-es-correo' })).result, { setter: null });
  assert.deepEqual((await harness([], { fail: true }).run({ action: 'route', email: 'a@x.com' })).result, { setter: null, unknown: true });
});

test('other origins and other actions are refused', async () => {
  assert.equal((await harness([]).run({ action: 'route', email: 'a@x.com' }, 'https://evil.example')).status, 403);
  assert.equal((await harness([]).run({ action: 'dump' })).status, 400);
});

test('rate limited per IP', async () => {
  const h = harness([]);
  let last;
  for (let i = 0; i < 31; i++) last = await h.run({ action: 'route', email: 'a@x.com' });
  assert.equal(last.status, 429);
});
