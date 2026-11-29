const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('calendario/index.html', 'utf8');
const dayFunction = html.slice(html.indexOf('window.diaDeHoy = function'), html.indexOf('window.estaBloqueada ='));

test('public query parameters cannot advance the release date or enable student mode', () => {
  const context = { window: {}, ALUMNAS: false, PREVIEW: false, modoAlumna: () => 'todo',
    ANIO: 2026, AdventClock: { localDay: () => 0 }, location: { search: '?dia=24&vista' }, LS: { get: () => '24' }, K: { dia: 'day' } };
  vm.runInNewContext(dayFunction, context);
  assert.equal(context.window.diaDeHoy(), 1);
});

test('approved student version retains both daily and all-open modes', () => {
  let mode = 'dia';
  const context = { window: {}, ALUMNAS: true, PREVIEW: false, modoAlumna: () => mode,
    ANIO: 2026, AdventClock: { localDay: () => 6 } };
  vm.runInNewContext(dayFunction, context);
  assert.equal(context.window.diaDeHoy(), 6);
  mode = 'todo';
  assert.equal(context.window.diaDeHoy(), 24);
});

test('requires reconfirmation after 48 hours and supports disabling reconfirmation', () => {
  const fn = html.slice(html.indexOf('  function registrada(){'), html.indexOf('  const eventQueue'));
  let elapsed = 47 * 3600000;
  const context = { REGISTRO: { activo: true, volverAPedirHoras: 48 }, leerReg: () => ({ correo: 'test@example.com', confirmado: 1000 }), Date: { now: () => 1000 + elapsed } };
  vm.runInNewContext(fn, context);
  assert.equal(context.registrada(), true);
  elapsed = 48 * 3600000;
  assert.equal(context.registrada(), false);
  context.REGISTRO.volverAPedirHoras = 0;
  assert.equal(context.registrada(), true);
});

test('keeps the approved campus destination and marks unfinished gift CTAs', () => {
  assert.match(html, /campus:\s*'https:\/\/campuscreaymonetiza\.com\/'/);
  assert.match(html, /if \(!day.enlace\) day.pendiente = true/);
  assert.doesNotMatch(html, /const PREVIEW = .*location.search/);
});

test('records the first daily visit after registration and preserves retry ordering', () => {
  const source = fs.readFileSync('calendario/index.html', 'utf8');
  const fn = source.slice(source.indexOf('  function guardarReg('), source.indexOf('  (function contarVisita()'));
  const events = [];
  let record = null;
  const context = { leerReg: () => record, escribirReg: value => { record = value; }, hoyISO: () => '2026-12-01',
    enviar: type => events.push(type), Date, Math };
  vm.runInNewContext(fn, context);
  context.guardarReg('test@example.com', 'Test');
  assert.deepEqual(events, ['registro', 'visita']);
  context.guardarReg('test@example.com', 'Test');
  assert.deepEqual(events, ['registro', 'visita', 'reconfirmacion']);
});


test('early access opens only gift one while preserving subsequent local release dates', () => {
  let today = 0;
  const context = { window: {}, ALUMNAS: false, PREVIEW: false, modoAlumna: () => 'dia',
    ANIO: 2026, AdventClock: { localDay: () => today } };
  vm.runInNewContext(dayFunction, context);
  assert.equal(context.window.diaDeHoy(), 1);
  today = 1;
  assert.equal(context.window.diaDeHoy(), 1);
  today = 2;
  assert.equal(context.window.diaDeHoy(), 2);
  today = 24;
  assert.equal(context.window.diaDeHoy(), 24);
  // Students get the same early access: gift one is open before December too.
  context.ALUMNAS = true;
  today = 0;
  assert.equal(context.window.diaDeHoy(), 1);
});

test('student mode needs the ?alumnas link as well as a valid token', () => {
  const fn = html.slice(html.indexOf('  const VERSION = (function(){'), html.indexOf('  const VENTA ='));
  const payload = Buffer.from(JSON.stringify({ aud: 'cym-advent-2026', scope: 'student', exp: Date.now() / 1000 + 3600 })).toString('base64url');
  const run = search => {
    const context = { location: { search }, localStorage: { getItem: () => payload + '.sig' }, atob: s => Buffer.from(s, 'base64').toString('binary'), URLSearchParams, JSON, Date };
    vm.runInNewContext(fn + ';this.VERSION = VERSION;', context);
    return context.VERSION;
  };
  assert.equal(run(''), 'gratis');
  assert.equal(run('?alumnas'), 'alumnas');
});
