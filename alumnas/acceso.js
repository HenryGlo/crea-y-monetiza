// Acceso de alumnas. La landing habla directo con el Activepieces del cliente:
// el flujo «Calendario de Adviento · Acceso de alumnas y registro CRM» pregunta
// a PerfectFlow si el correo es una alumna y, si lo es, le manda el código.
// La página de alumnas es /calendario/alumnas/ (sus regalos van sin CTA de venta).
// El acceso guarda el token que esa página pide para mostrarse; no protege archivos.
(() => {
  const ENDPOINT = 'https://automation.creaymonetiza.perfectflow.cloud/api/v1/webhooks/jcYp3yEe3GHSoyglbdaFG/sync';
  const KEY = 'cym-alumna-acceso';

  // Si ya entró antes y su acceso sigue vigente, la mandamos directo a sus regalos.
  try {
    const t = localStorage.getItem(KEY), b = t && t.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
    const c = b && JSON.parse(atob(b + '==='.slice((b.length + 3) % 4)));
    if (c && c.aud === 'cym-advent-2026' && c.scope === 'student' && c.exp * 1000 > Date.now()) {
      location.replace('/calendario/alumnas/');
      return;
    }
  } catch (_) {}

  async function callAccess(payload) {
    try {
      const response = await fetch(ENDPOINT, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      let result = {};
      try { result = await response.json(); } catch (_) {}
      if (!response.ok || !result.ok) {
        return { ok: false, msg: result.message || 'No pudimos completar el acceso. Intenta de nuevo en un minuto.' };
      }
      return { ok: true, token: result.token };
    } catch (_) {
      return { ok: false, msg: 'No pudimos conectar. Revisa tu conexión e intenta de nuevo en un minuto.' };
    }
  }

  window.ACCESO = {
    enviarCodigo: async (correo) => callAccess({ action: 'request', email: correo }),
    verificarCodigo: async (correo, codigo) => {
      const r = await callAccess({ action: 'verify', email: correo, otp: codigo });
      if (r.ok && r.token) {
        try { localStorage.setItem(KEY, r.token); } catch (_) {}
      }
      return r;
    },
    alEntrar: () => { location.replace('/calendario/alumnas/'); }
  };
})();
