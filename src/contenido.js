// API del estudio de contenido (/contenido): crear, guardar, programar y publicar piezas.
// Instagram se publica solo si está IG_TOKEN (la cuenta se encuentra sola); si no, queda todo listo para subir a mano
// y el día programado te llega un recordatorio por WhatsApp. Marketplace siempre es manual
// (Facebook no permite publicar ahí con programas).
const express = require('express');
const axios = require('axios');
const { supabase } = require('./datos');
const { promoVigente, hoyAR } = require('./promo');

const FORMATOS = ['carrusel', 'post', 'historias', 'marketplace'];
const ESTADOS = ['borrador', 'programado', 'publicado'];
const GRAPH = 'https://graph.facebook.com/v21.0';

let ultimaUrl = '';
// PUBLIC_URL es opcional: Render ya define RENDER_EXTERNAL_URL con la dirección del servidor.
const urlPublica = () => (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || ultimaUrl).replace(/\/$/, '');

// Cuenta de Instagram a la que se publica. Con IG_USER_ID la usa directo; si no, la busca entre las
// páginas de Facebook del token (prefiere la que se llama "Tecno…"). Se guarda 1 hora.
let cacheIG = { t: 0, cuenta: null, error: null };
async function cuentaIG() {
  if (!process.env.IG_TOKEN) return null;
  if (Date.now() - cacheIG.t < 60 * 60 * 1000 && (cacheIG.cuenta || cacheIG.error)) {
    if (cacheIG.error) throw new Error(cacheIG.error);
    return cacheIG.cuenta;
  }
  try {
    let cuenta;
    if (process.env.IG_USER_ID) {
      const r = await graph('get', process.env.IG_USER_ID, { fields: 'id,username' });
      cuenta = { id: r.id, username: r.username };
    } else {
      const { data = [] } = await graph('get', 'me/accounts', { fields: 'name,instagram_business_account{id,username}', limit: 50 });
      const conIG = data.filter((p) => p.instagram_business_account);
      const elegida = conIG.find((p) => /tecno/i.test(p.name) || /tecno/i.test(p.instagram_business_account.username || '')) || conIG[0];
      if (!elegida) throw new Error('El token no ve ninguna página de Facebook con un Instagram profesional vinculado. Vinculá @tecno_riv a la página Tecno Riv y asigná la página al token.');
      cuenta = { id: elegida.instagram_business_account.id, username: elegida.instagram_business_account.username };
    }
    cacheIG = { t: Date.now(), cuenta, error: null };
    return cuenta;
  } catch (e) {
    cacheIG = { t: Date.now(), cuenta: null, error: e.message };
    throw e;
  }
}
const igListo = async () => Boolean(await cuentaIG().catch(() => null));

const avisoTabla = (e) => (/schema cache|does not exist/i.test(e.message) ? 'Falta correr supabase-contenido.sql en Supabase' : e.message);

// ───────── guardar ─────────

async function guardarPieza(fila, imagenes) {
  const { miniatura, aDataUrl } = require('./estudio');
  const { data: pieza, error } = await supabase
    .from('piezas')
    .insert({ ...fila, miniatura: imagenes[0] ? await miniatura(imagenes[0]) : null })
    .select('id')
    .single();
  if (error) throw new Error(avisoTabla(error));
  await guardarImagenes(pieza.id, imagenes, aDataUrl);
  return pieza.id;
}

async function guardarImagenes(piezaId, imagenes, aDataUrl) {
  await supabase.from('pieza_imagenes').delete().eq('pieza_id', piezaId);
  for (let i = 0; i < imagenes.length; i++) {
    const { error } = await supabase.from('pieza_imagenes').insert({ pieza_id: piezaId, orden: i, imagen: aDataUrl(imagenes[i]) });
    if (error) throw new Error(error.message);
  }
}

// ───────── Instagram ─────────

async function graph(metodo, ruta, params = {}) {
  try {
    const { data } = await axios({ method: metodo, url: `${GRAPH}/${ruta}`, params: { ...params, access_token: process.env.IG_TOKEN }, timeout: 60000 });
    return data;
  } catch (e) {
    throw new Error('Instagram: ' + (e.response?.data?.error?.error_user_msg || e.response?.data?.error?.message || e.message));
  }
}

// Instagram procesa cada imagen antes de dejar publicarla: esperamos a que diga FINISHED.
async function esperarContenedor(id) {
  for (let i = 0; i < 20; i++) {
    const { status_code } = await graph('get', id, { fields: 'status_code' });
    if (status_code === 'FINISHED') return;
    if (status_code === 'ERROR' || status_code === 'EXPIRED') throw new Error(`Instagram rechazó la imagen (${status_code})`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error('Instagram tardó demasiado en procesar las imágenes. Probá de nuevo.');
}

async function publicarEnInstagram(pieza) {
  if (!process.env.IG_TOKEN) throw new Error('Instagram no está conectado: falta IG_TOKEN en Render.');
  const cuenta = await cuentaIG();
  const base = urlPublica();
  if (!/^https:\/\//.test(base)) throw new Error('Falta PUBLIC_URL en Render (ej: https://tecnoriv-bot.onrender.com). Instagram necesita bajar las imágenes desde ahí.');
  const { data: imgs, error } = await supabase.from('pieza_imagenes').select('clave, orden').eq('pieza_id', pieza.id).order('orden');
  if (error || !imgs?.length) throw new Error('La pieza no tiene imágenes');
  const url = (i) => `${base}/contenido/img/${i.clave}.jpg`;
  const yo = cuenta.id;
  let mediaId;

  if (pieza.formato === 'historias') {
    for (const i of imgs) {
      const c = await graph('post', `${yo}/media`, { image_url: url(i), media_type: 'STORIES' });
      await esperarContenedor(c.id);
      mediaId = (await graph('post', `${yo}/media_publish`, { creation_id: c.id })).id;
    }
  } else if (imgs.length === 1) {
    const c = await graph('post', `${yo}/media`, { image_url: url(imgs[0]), caption: pieza.caption || '' });
    await esperarContenedor(c.id);
    mediaId = (await graph('post', `${yo}/media_publish`, { creation_id: c.id })).id;
  } else {
    const hijos = [];
    for (const i of imgs.slice(0, 10)) {
      const c = await graph('post', `${yo}/media`, { image_url: url(i), is_carousel_item: true });
      hijos.push(c.id);
    }
    for (const h of hijos) await esperarContenedor(h);
    const c = await graph('post', `${yo}/media`, { media_type: 'CAROUSEL', children: hijos.join(','), caption: pieza.caption || '' });
    await esperarContenedor(c.id);
    mediaId = (await graph('post', `${yo}/media_publish`, { creation_id: c.id })).id;
  }
  const { permalink } = await graph('get', mediaId, { fields: 'permalink' }).catch(() => ({}));
  const cambios = { estado: 'publicado', publicado_at: new Date().toISOString(), ig_media_id: mediaId, ig_permalink: permalink || null, error: null };
  await supabase.from('piezas').update(cambios).eq('id', pieza.id);
  return cambios;
}

// ───────── programador ─────────
// Cada 1 minuto: publica lo programado (si Instagram está conectado) o te avisa por WhatsApp.
// "ocupado" evita que una publicación lenta se superponga con la siguiente revisión y salga dos veces.
let ocupado = false;
function iniciarProgramador(avisarDueno) {
  if (!supabase) return;
  const revisar = async () => {
    if (ocupado) return;
    ocupado = true;
    try { await revisarAhora(); } finally { ocupado = false; }
  };
  const revisarAhora = async () => {
    const { data, error } = await supabase
      .from('piezas')
      .select('id, formato, titulo, caption, programado_para, avisado')
      .eq('estado', 'programado')
      .lte('programado_para', new Date().toISOString())
      .limit(10);
    if (error) return;
    for (const p of data) {
      const automatica = p.formato !== 'marketplace' && (await igListo());
      if (automatica) {
        // Se marca antes de publicar: si el servidor se reinicia a mitad, no queda en "programado" y no se repite.
        const { data: tomada } = await supabase.from('piezas').update({ estado: 'borrador', error: 'Publicando…' }).eq('id', p.id).eq('estado', 'programado').select('id');
        if (!tomada?.length) continue;
        try {
          await publicarEnInstagram(p);
          await avisarDueno(`✅ Publicado en Instagram: ${p.titulo}`);
        } catch (e) {
          await supabase.from('piezas').update({ estado: 'borrador', error: e.message }).eq('id', p.id);
          await avisarDueno(`⚠️ No se pudo publicar "${p.titulo}": ${e.message}\nEntrá a /contenido para reintentar.`);
        }
      } else if (!p.avisado) {
        await supabase.from('piezas').update({ avisado: true }).eq('id', p.id);
        const donde = p.formato === 'marketplace' ? 'Marketplace' : 'Instagram';
        await avisarDueno(`📅 Hoy toca publicar en ${donde}: ${p.titulo}\nAbrí /contenido → la pieza → Guardar imágenes y Copiar texto.`);
      }
    }
  };
  setInterval(() => revisar().catch((e) => console.error('Programador de contenido:', e.message)), 60 * 1000);
  setTimeout(() => revisar().catch(() => {}), 20000);
}

// ───────── API ─────────

// Crea una pieza nueva: { formato, plantilla, tema, producto_ids, programado_para? }. Devuelve el id.
// Combos (negocio.combos) como productos "virtuales" para el estudio: id negativo (-1, -2…), foto del combo y precio del combo.
const BASE_URL = (process.env.RENDER_EXTERNAL_URL || 'https://tecnoriv-bot.onrender.com').replace(/\/$/, '');
function conCombos(productos) {
  if (!productos) return productos;
  const combos = (require('./negocio').combos || []).map((c, i) => {
    const ps = c.ids.map((id) => productos.find((p) => p.id === id));
    if (ps.some((p) => !p)) return null;
    const separado = ps.reduce((a, p) => a + Number(p.precio || 0), 0);
    const nombre = c.nombre.replace(/^combo\s+/i, '');
    return {
      id: -(i + 1), nombre: `Combo ${nombre}`, categoria: 'Combos', precio: c.precio,
      stock: Math.min(...ps.map((p) => Number(p.stock) || 0)), activo: true,
      imagen_url: c.imagen ? (/^https?:/.test(c.imagen) ? c.imagen : BASE_URL + c.imagen) : ps[0].imagen_url,
      descripcion: `Combo: ${ps.map((p) => p.nombre).join(' + ')}. Precio combo $${c.precio.toLocaleString('es-AR')} (por separado $${separado.toLocaleString('es-AR')}, ahorrás $${(separado - c.precio).toLocaleString('es-AR')}). Mismo precio con cualquier medio de pago.`,
    };
  }).filter(Boolean);
  return [...combos, ...productos];
}

async function crearPieza(body) {
  const malo = (m) => Object.assign(new Error(m), { status: 400 });
  const { formato, plantilla = 'libre', tema = '', programado_para = null } = body;
  if (!FORMATOS.includes(formato)) throw malo('Formato inválido');
  const ids = (body.producto_ids || []).map(Number).filter(Boolean).slice(0, 8);
  const [{ data: prods, error }, promo] = await Promise.all([supabase.from('productos').select('*'), promoVigente()]);
  if (error) throw error;
  const productos = conCombos(prods);
  const elegidos = ids.map((id) => productos.find((p) => p.id === id)).filter(Boolean);
  const estudio = require('./estudio');
  let fila, imagenes;
  if (formato === 'marketplace') {
    if (!elegidos[0]) throw malo('Elegí el producto para Marketplace');
    const m = await estudio.crearPiezaMarketplace({ producto: elegidos[0], promo, detalles: tema });
    fila = { formato, plantilla: 'producto', titulo: m.titulo, titulo_mkp: m.titulo_mkp, caption: m.caption };
    imagenes = m.imagenes;
  } else {
    if (['producto', 'coleccion', 'comparativa'].includes(plantilla) && !elegidos.length) throw malo('Elegí al menos un producto para esta plantilla');
    if (plantilla === 'comparativa' && elegidos.length < 2) throw malo('Para comparar elegí 2 productos');
    // Galería: una foto distinta por slide, las menos usadas, para no repetir en el feed.
    const galeria = require('./fotos');
    const g = await estudio.crearPiezaInstagram({ formato, plantilla, tema, elegidos, productos, promo, elegirFotos: (c) => galeria.elegirVarias(c) });
    fila = { formato, plantilla, titulo: g.titulo, caption: g.caption, guion: { slides: g.slides, fotos: g.galeria || {} } };
    await galeria.marcarUso(g.galeria).catch(() => {});
    imagenes = g.imagenes;
  }
  fila.tema = tema || null;
  fila.producto_ids = elegidos.map((p) => p.id);
  if (programado_para) Object.assign(fila, { estado: 'programado', programado_para });
  return guardarPieza(fila, imagenes);
}

function router(chequearClave, explicarError = (e) => e.message) {
  const r = express.Router();
  r.use((req, res, next) => {
    if (req.get('host') && !/localhost|127\.0\.0\.1/.test(req.get('host'))) ultimaUrl = `https://${req.get('host')}`;
    next();
  });
  r.use(chequearClave);
  r.use((req, res, next) => (supabase ? next() : res.status(503).json({ error: 'Faltan SUPABASE_URL o SUPABASE_KEY en Render.' })));
  const fallar = (res, e) => {
    console.error('Contenido:', e.response?.data || e.message);
    res.status(500).json({ error: explicarError(e) });
  };

  r.get('/estado', async (req, res) => {
    const [productos, piezas, promo, logo, ig] = await Promise.all([
      supabase.from('productos').select('id, nombre, categoria, precio, stock, imagen_url, activo').order('nombre'),
      supabase.from('piezas').select('id, formato, plantilla, titulo, estado, programado_para, publicado_at, ig_permalink, error, miniatura, producto_ids, created_at').order('created_at', { ascending: false }).limit(300),
      promoVigente(),
      supabase.from('ajustes').select('valor->v').eq('clave', 'logo_marca').maybeSingle(),
      cuentaIG().then((c) => ({ cuenta: c }), (e) => ({ error: e.message })),
    ]);
    if (productos.error) return res.status(500).json({ error: productos.error.message });
    res.json({
      productos: conCombos(productos.data),
      piezas: piezas.error ? [] : piezas.data,
      faltaTabla: piezas.error ? avisoTabla(piezas.error) : null,
      promo,
      instagram: Boolean(ig.cuenta),
      instagramUsuario: ig.cuenta?.username || null,
      instagramError: ig.error || null,
      hoy: hoyAR(),
      logo: logo.data?.v ? String(logo.data.v) : null,
    });
  });

  r.get('/piezas/:id', async (req, res) => {
    const [{ data: pieza, error }, { data: imagenes }] = await Promise.all([
      supabase.from('piezas').select('*').eq('id', req.params.id).single(),
      supabase.from('pieza_imagenes').select('id, orden, imagen').eq('pieza_id', req.params.id).order('orden'),
    ]);
    if (error) return res.status(404).json({ error: 'No existe esa pieza' });
    res.json({ ...pieza, imagenes: imagenes || [] });
  });

  // Crea una pieza nueva: { formato, plantilla, tema, producto_ids, programado_para? }
  r.post('/piezas', async (req, res) => {
    try { res.json({ id: await crearPieza(req.body) }); }
    catch (e) { e.status === 400 ? res.status(400).json({ error: e.message }) : fallar(res, e); }
  });

  // Cambios simples: título, caption, estado, fecha
  r.patch('/piezas/:id', async (req, res) => {
    const c = {};
    for (const k of ['titulo', 'caption', 'titulo_mkp']) if (k in req.body) c[k] = String(req.body[k] ?? '');
    if ('estado' in req.body) {
      if (!ESTADOS.includes(req.body.estado)) return res.status(400).json({ error: 'Estado inválido' });
      c.estado = req.body.estado;
      if (c.estado === 'publicado') c.publicado_at = new Date().toISOString();
      if (c.estado !== 'publicado') c.publicado_at = null;
    }
    if ('programado_para' in req.body) {
      c.programado_para = req.body.programado_para || null;
      c.avisado = false;
      c.error = null;
      if (c.programado_para && !c.estado) c.estado = 'programado';
      if (!c.programado_para && !c.estado) c.estado = 'borrador';
    }
    const { data, error } = await supabase.from('piezas').update(c).eq('id', req.params.id).select('id').single();
    if (error) return res.status(400).json({ error: error.message });
    res.json(data);
  });

  // Estudio IA: crear y editar imágenes con Nano Banana (Gemini)
  r.use('/ia', require('./ia').router());

  // ── Galería de fotos para el editor de slides ──
  // GET /galeria?ids=41,42 → fotos de esos productos (las más nuevas primero)
  r.get('/galeria', async (req, res) => {
    const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean).slice(0, 20);
    if (!ids.length) return res.json([]);
    const { data, error } = await supabase.from('producto_fotos').select('id, producto_id, url, usos').in('producto_id', ids).order('created_at', { ascending: false }).limit(400);
    if (error) return res.status(500).json({ error: error.message });
    res.json(data);
  });
  // POST /galeria/libre { imagen: dataURL } → foto suelta para una publicación sin producto (tips, promo general).
  // No queda en la galería de ningún producto: solo devuelve la url para usarla en la slide.
  r.post('/galeria/libre', async (req, res) => {
    const img = String(req.body.imagen || '');
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(img)) return res.status(400).json({ error: 'Subí una imagen JPG, PNG o WEBP' });
    try {
      res.json({ url: await require('./fotos').subirLibre(Buffer.from(img.split(',')[1], 'base64')) });
    } catch (e) { fallar(res, e); }
  });
  // POST /galeria/:producto_id { imagen: dataURL } → sube una foto nueva a la galería del producto
  r.post('/galeria/:producto_id', async (req, res) => {
    const img = String(req.body.imagen || '');
    if (!/^data:image\/(png|jpeg|webp);base64,/.test(img)) return res.status(400).json({ error: 'Subí una imagen JPG, PNG o WEBP' });
    try {
      res.json(await require('./fotos').agregar({ producto_id: Number(req.params.producto_id), buffer: Buffer.from(img.split(',')[1], 'base64') }));
    } catch (e) { fallar(res, e); }
  });

  // Rehace las imágenes con los textos editados: { slides }
  r.post('/piezas/:id/rehacer', async (req, res) => {
    try {
      const { data: pieza, error } = await supabase.from('piezas').select('*').eq('id', req.params.id).single();
      if (error) return res.status(404).json({ error: 'No existe esa pieza' });
      if (pieza.formato === 'marketplace') return res.status(400).json({ error: 'Para Marketplace creá una nueva' });
      const [{ data: prods }, promo] = await Promise.all([supabase.from('productos').select('*'), promoVigente()]);
      const productos = conCombos(prods);
      const estudio = require('./estudio');
      const elegidos = productos.filter((p) => (pieza.producto_ids || []).map(Number).includes(p.id));
      const slides = estudio.normalizarSlides(req.body.slides || pieza.guion?.slides, pieza.formato, elegidos);
      // Mantiene las fotos que eligió la pieza al crearse (o las cambia si piden otras: { otrasFotos: true }).
      const galeria = require('./fotos');
      let fotos = pieza.guion?.fotos || {};
      if (req.body.otrasFotos) {
        const antes = Object.values(fotos).flat();
        fotos = await galeria.elegirVarias(estudio.fotosNecesarias(slides), antes).catch(() => ({}));
        await galeria.marcarUso(fotos).catch(() => {});
      }
      const imagenes = await estudio.dibujarGuion({ formato: pieza.formato, slides, productos, promo, galeria: fotos });
      await guardarImagenes(pieza.id, imagenes, estudio.aDataUrl);
      await supabase.from('piezas').update({ guion: { slides, fotos }, miniatura: await estudio.miniatura(imagenes[0]) }).eq('id', pieza.id);
      res.json({ ok: true });
    } catch (e) { fallar(res, e); }
  });

  r.post('/piezas/:id/publicar', async (req, res) => {
    try {
      const { data: pieza, error } = await supabase.from('piezas').select('*').eq('id', req.params.id).single();
      if (error) return res.status(404).json({ error: 'No existe esa pieza' });
      if (pieza.formato === 'marketplace') return res.status(400).json({ error: 'Marketplace se publica a mano' });
      res.json(await publicarEnInstagram(pieza));
    } catch (e) {
      await supabase.from('piezas').update({ error: e.message }).eq('id', req.params.id);
      res.status(500).json({ error: e.message });
    }
  });

  r.delete('/piezas/:id', async (req, res) => {
    const { error } = await supabase.from('piezas').delete().eq('id', req.params.id);
    if (error) return res.status(400).json({ error: error.message });
    res.json({ ok: true });
  });

  // Logo de la marca (se ve en la moneda 3D). { imagen: dataURL png/jpg/webp/svg }
  r.put('/logo', async (req, res) => {
    const img = String(req.body.imagen || '');
    if (!/^data:image\/(png|jpeg|webp|svg\+xml);base64,/.test(img)) return res.status(400).json({ error: 'Subí una imagen PNG, JPG, WEBP o SVG' });
    if (img.length > 1.5 * 1024 * 1024) return res.status(400).json({ error: 'El logo es muy pesado (máx ~1 MB)' });
    const valor = { data: img, v: Date.now() };
    const { error } = await supabase.from('ajustes').upsert({ clave: 'logo_marca', valor }, { onConflict: 'clave' });
    if (error) return res.status(400).json({ error: error.message });
    res.json({ logo: String(valor.v) });
  });
  r.delete('/logo', async (req, res) => {
    const { error } = await supabase.from('ajustes').delete().eq('clave', 'logo_marca');
    if (error) return res.status(400).json({ error: error.message });
    res.json({ logo: null });
  });

  // Plan de la semana con IA (7 ideas listas para crear)
  r.post('/plan', async (req, res) => {
    try {
      const [{ data: prods }, promo, { data: ultimas }] = await Promise.all([
        supabase.from('productos').select('*'),
        promoVigente(),
        supabase.from('piezas').select('titulo').order('created_at', { ascending: false }).limit(12),
      ]);
      const { planSemanal } = require('./estudio');
      res.json(await planSemanal({ productos: conCombos(prods), promo, publicadas: (ultimas || []).map((u) => u.titulo), desde: hoyAR() }));
    } catch (e) { fallar(res, e); }
  });

  return r;
}

// Imagen pública (sin contraseña) para que Instagram la descargue. La clave es imposible de adivinar.
async function imagenPublica(req, res) {
  if (!supabase || !/^[a-f0-9]{32}$/.test(req.params.clave)) return res.sendStatus(404);
  const { data } = await supabase.from('pieza_imagenes').select('imagen').eq('clave', req.params.clave).maybeSingle();
  if (!data) return res.sendStatus(404);
  const [cab, b64] = data.imagen.split(',');
  res.set('Content-Type', (cab.match(/data:([^;]+)/) || [])[1] || 'image/jpeg');
  res.set('Cache-Control', 'public, max-age=86400');
  res.send(Buffer.from(b64, 'base64'));
}

// Logo público (lo usan la moneda 3D y la pantalla de entrada, antes de poner la contraseña).
async function logoPublico(req, res) {
  if (!supabase) return res.sendStatus(404);
  const { data } = await supabase.from('ajustes').select('valor').eq('clave', 'logo_marca').maybeSingle();
  const img = data?.valor?.data;
  if (!img) return res.sendStatus(404);
  const [cab, b64] = img.split(',');
  res.set('Content-Type', (cab.match(/data:([^;]+)/) || [])[1] || 'image/png');
  res.set('Cache-Control', req.query.v ? 'public, max-age=604800' : 'no-cache');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  res.send(Buffer.from(b64, 'base64'));
}

module.exports = { router, imagenPublica, iniciarProgramador, logoPublico, crearPieza, FORMATOS };
