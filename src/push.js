// NOTIFICACIONES DE LA APP DE GESTIÓN (Web Push)
// El dueño toca "Activar avisos" en /gestion y su celular recibe una notificación por cada aviso del bot
// (venta, pedido web, cliente que necesita atención, consulta). Es un segundo canal: no reemplaza a WhatsApp.
// Las claves VAPID se generan solas la primera vez y quedan guardadas en "ajustes" (nunca se mandan al navegador
// salvo la pública). Las suscripciones también viven en "ajustes".
const webpush = require('web-push');
const { supabase } = require('./datos');

let claves = null;
async function leerClaves() {
  if (claves) return claves;
  const { data } = await supabase.from('ajustes').select('valor').eq('clave', 'push_vapid').maybeSingle();
  if (data?.valor?.publicKey && data?.valor?.privateKey) claves = data.valor;
  else {
    claves = webpush.generateVAPIDKeys();
    await supabase.from('ajustes').upsert({ clave: 'push_vapid', valor: claves }, { onConflict: 'clave' });
  }
  webpush.setVapidDetails('https://tecnoriv-bot.onrender.com/gestion', claves.publicKey, claves.privateKey);
  return claves;
}

async function leerSuscripciones() {
  const { data } = await supabase.from('ajustes').select('valor').eq('clave', 'push_subs').maybeSingle();
  return Array.isArray(data?.valor) ? data.valor : [];
}
const guardarSuscripciones = (subs) => supabase.from('ajustes').upsert({ clave: 'push_subs', valor: subs.slice(-10) }, { onConflict: 'clave' });

async function suscribir(sub, aparato = '') {
  if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) throw Object.assign(new Error('Suscripción inválida'), { status: 400 });
  const subs = (await leerSuscripciones()).filter((s) => s.endpoint !== sub.endpoint);
  subs.push({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, aparato: String(aparato).slice(0, 80), desde: new Date().toISOString() });
  await guardarSuscripciones(subs);
  return { ok: true, aparatos: subs.length };
}

// Manda una notificación a todos los celulares suscriptos. Borra las suscripciones vencidas.
async function avisar(titulo, cuerpo = '', url = '/gestion') {
  if (!supabase) return { enviados: 0 };
  await leerClaves();
  const subs = await leerSuscripciones();
  if (!subs.length) return { enviados: 0 };
  const carga = JSON.stringify({ titulo: String(titulo).slice(0, 120), cuerpo: String(cuerpo).slice(0, 400), url });
  let enviados = 0;
  const vivas = [];
  for (const s of subs) {
    try {
      await webpush.sendNotification(s, carga, { TTL: 24 * 3600, urgency: 'high' });
      enviados++; vivas.push(s);
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) continue; // el celular se desuscribió
      console.error('Push:', e.statusCode || '', e.body || e.message);
      vivas.push(s);
    }
  }
  if (vivas.length !== subs.length) await guardarSuscripciones(vivas);
  return { enviados };
}

// Convierte el texto de un aviso de WhatsApp (primera línea = título) en notificación.
function avisarTexto(texto) {
  const [primera, ...resto] = String(texto || '').split('\n');
  return avisar(primera.trim() || 'Tecno Riv', resto.join('\n').trim()).catch((e) => console.error('Push:', e.message));
}

function router(express) {
  const r = express.Router();
  r.get('/push/clave', async (req, res) => {
    try { res.json({ publicKey: (await leerClaves()).publicKey, aparatos: (await leerSuscripciones()).length }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  r.post('/push/suscribir', async (req, res) => {
    try { res.json(await suscribir(req.body?.suscripcion, req.body?.aparato)); }
    catch (e) { res.status(e.status || 500).json({ error: e.message }); }
  });
  r.post('/push/probar', async (req, res) => {
    try { res.json(await avisar('🔔 Avisos activados', 'Así te van a llegar las ventas, los pedidos y las consultas de Tecno Riv.')); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  return r;
}

module.exports = { router, avisar, avisarTexto };
