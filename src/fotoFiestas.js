// Foto de perfil de WhatsApp de fiestas (con gorrito): a partir del 7/1 vuelve sola a la original.
// Revisa cada hora; cuando la cambia lo anota en "ajustes" para no repetirlo y le avisa al dueño.
const fs = require('fs');
const path = require('path');
const { supabase } = require('./datos');
const wa = require('./whatsapp');

const VUELVE_EL = '2027-01-07'; // el día siguiente al 6/1
const MARCA = 'perfil_fiestas_restaurada';
const ORIGINAL = path.join(__dirname, '..', 'public', 'app', 'perfil-whatsapp-original.jpg');

const hoyAR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Argentina/Cordoba' }).format(new Date());

async function revisar(avisar) {
  if (hoyAR() < VUELVE_EL) return;
  const { data } = await supabase.from('ajustes').select('valor').eq('clave', MARCA).maybeSingle();
  if (data) return;
  await supabase.from('ajustes').upsert({ clave: MARCA, valor: { v: new Date().toISOString() } }, { onConflict: 'clave' });
  try {
    await wa.subirFotoPerfil(fs.readFileSync(ORIGINAL));
    console.log('Foto de perfil de WhatsApp: volvió a la original (sin gorrito)');
    avisar?.('🎄 Terminaron las fiestas: la foto de perfil del bot volvió a la original (sin gorrito).');
  } catch (e) {
    await supabase.from('ajustes').delete().eq('clave', MARCA); // reintenta en la próxima vuelta
    console.error('Foto de perfil de fiestas:', e.response?.data || e.message);
  }
}

function iniciar(avisar) {
  const tick = () => revisar(avisar).catch((e) => console.error('Foto de perfil de fiestas:', e.message));
  setTimeout(tick, 60 * 1000);
  setInterval(tick, 60 * 60 * 1000);
}

module.exports = { iniciar, revisar };
