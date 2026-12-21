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

test('the form is asked once per device: no reconfirmation', () => {
  const fn = html.slice(html.indexOf('  function registrada(){'), html.indexOf('  // Los eventos van por una cola'));
  const context = { REGISTRO: { activo: true }, leerReg: () => ({ correo: 'test@example.com', confirmado: 1000 }) };
  vm.runInNewContext(fn, context);
  assert.equal(context.registrada(), true);
  context.leerReg = () => null;
  assert.equal(context.registrada(), false);
  context.REGISTRO.activo = false;
  assert.equal(context.registrada(), true);
});

test('keeps the approved campus destination and marks unfinished gift CTAs', () => {
  assert.match(html, /campus:\s*'https:\/\/campuscreaymonetiza\.com\/hoja-de-ruta\/'/);
  assert.match(html, /if \(!day.enlace\) day.pendiente = true/);
  assert.doesNotMatch(html, /const PREVIEW = .*location.search/);
});

test('registration sends the answers first, then the day visit, in that order', () => {
  const at = html.indexOf("enviar('registro', {");
  const block = html.slice(at, html.indexOf("seguir(", at));
  assert.ok(block.indexOf("enviar('registro'") < block.indexOf("enviar('visita'"));
  for (const k of ['instagram', 'edad', 'pais', 'ocupacion', 'punto', 'dificultad', 'meta_2027', 'ingreso_deseado']) assert.match(block, new RegExp(k + ':'));
});

test('events map to the flow types and carry the form answers', () => {
  const fn = html.slice(html.indexOf('  const TIPOS ='), html.indexOf('  const hoyISO'));
  const sent = [];
  const context = { REGISTRO: { url: 'x', etiqueta: 'Calendario de Adviento' }, eventQueue: { enqueue: e => sent.push(e) },
    leerReg: () => ({ correo: 'a@b.co', nombre: 'Ana', id: 'dev12345' }), crypto: { randomUUID: () => 'id-12345678' },
    location: { origin: 'https://x', pathname: '/calendario/' }, document: { querySelector: () => ({ textContent: ' Acepto ' }) } };
  vm.runInNewContext(fn, context);
  context.enviar('registro', { instagram: '@ana', edad: '30', pais: 'España', ocupacion: 'x', punto: 'Vivo de esto', dificultad: 'y', meta_2027: 'z', ingreso_deseado: '1.500 €', acepto: 'sí' });
  context.enviar('recurso', { dia: 5, boton: 'artefacto' });
  context.enviar('acceso', { verificado: 'sí' });
  context.enviar('reconfirmacion');
  assert.deepEqual(sent.map(e => e.event_type), ['registration', 'resource', 'access']);
  assert.equal(sent[0].consent, true);
  assert.equal(sent[0].answers.punto, 'Vivo de esto');
  assert.equal(sent[1].day, 5); assert.equal(sent[1].button, 'artefacto');
  assert.equal(sent[2].verified, 'sí');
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

test('the public page is always the public version; old ?alumnas links go to the student page', () => {
  assert.match(html, /has\('alumnas'\)\) \{ location.replace\('alumnas\/'\); return; \}\n  const VERSION = 'gratis';/);
});

test('the student page is a separate copy, gated by the access token, without registration', () => {
  const st = fs.readFileSync('calendario/alumnas/index.html', 'utf8');
  assert.match(st, /const VERSION = 'alumnas';/);
  assert.match(st, /<meta name="robots" content="noindex,nofollow">/);
  const gate = st.slice(st.indexOf('<script>\n// Sólo con un acceso'), st.indexOf('</script>', st.indexOf('// Sólo con un acceso')));
  const run = token => {
    let went = null;
    const context = { localStorage: { getItem: () => token }, atob: s => Buffer.from(s, 'base64').toString('binary'), JSON, Date,
      location: { replace: u => { went = u; } } };
    vm.runInNewContext(gate.replace('<script>', ''), context);
    return went;
  };
  const ok = Buffer.from(JSON.stringify({ aud: 'cym-advent-2026', scope: 'student', exp: Date.now() / 1000 + 3600 })).toString('base64url');
  const old = Buffer.from(JSON.stringify({ aud: 'cym-advent-2026', scope: 'student', exp: Date.now() / 1000 - 1 })).toString('base64url');
  assert.equal(run(ok + '.sig'), null);
  assert.equal(run(old + '.sig'), '/alumnas/');
  assert.equal(run(null), '/alumnas/');
  for (const day of ['dia-03/index.html', 'dia-13.html', 'dia-16/index.html', 'dia-17.html', 'dia-19/index.html', 'dia-24.html'])
    assert.match(fs.readFileSync('calendario/alumnas/regalos/' + day, 'utf8'), /const SIN_CTA\s*=\s*true/);
});

test('every inline script in the public and student calendars parses cleanly', () => {
  for (const file of ['calendario/index.html', 'calendario/alumnas/index.html', 'alumnas/index.html']) {
    const html = fs.readFileSync(file, 'utf8');
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m, count = 0;
    while ((m = re.exec(html))) {
      if (/src\s*=/.test(m[1] || '')) continue;
      count++;
      new vm.Script(m[2], { filename: `${file}#script-${count}` });
    }
    assert.ok(count > 0, `expected inline scripts in ${file}`);
  }
  new vm.Script(fs.readFileSync('alumnas/acceso.js', 'utf8'), { filename: 'alumnas/acceso.js' });
  const gate = fs.readFileSync('alumnas/index.html', 'utf8');
  assert.match(gate, /<script src="acceso\.js"><\/script>/);
  assert.match(gate, /href="\/calendario\/"/);
});
