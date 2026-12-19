require('dotenv').config();
const path = require('path');
const express = require('express');
const axios = require('axios');
const multer = require('multer');
const { responderCliente } = require('./src/vendedor');
const { crearPublicacion } = require('./src/publicacion');
const { estadoCatalogo, obtenerHistorial, guardarMensaje } = require('./src/datos');
const gestion = require('./src/gestion');
const contenido = require('./src/contenido');
const catalogo = require('./src/catalogo');
const checkout = require('./src/checkout');

const app = express();
app.use(require('compression')()); // gzip: el catálogo y las apps bajan ~3 veces menos
app.use(express.json({ limit: '2mb' })); // 2 MB: alcanza para subir el logo de la marca
const subida = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

const { WHATSAPP_TOKEN, PHONE_NUMBER_ID, VERIFY_TOKEN, OWNER_PHONE, PANEL_PASSWORD } = process.env;

// ================= WhatsApp =================

// Envío por WhatsApp (src/whatsapp.js). Texto libre: solo dentro de las 24 h desde el último mensaje de la persona.
const wa = require('./src/whatsapp');
const postventa = require('./src/postventa');
const enviarWhatsApp = (to, body) => wa.enviarTexto(to, body);
const enviarImagen = (to, link, caption) => wa.enviarImagen(to, link, caption);

app.get('/webhook', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === VERIFY_TOKEN) {
    console.log('Webhook verificado correctamente');
    return res.status(200).send(req.query['hub.challenge']);
  }
  res.sendStatus(403);
});

const procesados = new Set(); // evita responder dos veces si Meta reenvía el mismo mensaje

// Descarga una foto que mandó el cliente (Meta da un ID, hay que pedir la URL y después bajarla).
async function descargarMedia(mediaId) {
  const auth = { Authorization: `Bearer ${WHATSAPP_TOKEN}` };
  const { data: info } = await axios.get(`https://graph.facebook.com/v21.0/${mediaId}`, { headers: auth });
  const { data } = await axios.get(info.url, { headers: auth, responseType: 'arraybuffer' });
  return { base64: Buffer.from(data).toString('base64'), mimeType: info.mime_type };
}

const AVISO_AUDIO = 'Por ahora no puedo escuchar audios 🙏 ¿Me lo escribís? Así te respondo al toque.';
const CATALOGO_WEB_TXT = '🛍️ Este es nuestro catálogo: todos los productos con fotos y precios actualizados. Elegí lo que te guste y lo pedís por acá 👇';
const CATALOGO_TXT = 'Si preferís, también podés armar el carrito sin salir de WhatsApp 👇 Lo mandás y te confirmamos al toque.';

// Primero el catálogo web propio y después el de WhatsApp. Devuelve true si llegó al menos uno.
async function mandarCatalogos(to) {
  let ok = false;
  await wa.enviarCatalogoWeb(to, CATALOGO_WEB_TXT).then(() => { ok = true; }, (e) => console.error('No se pudo mandar el catálogo web:', e.response?.data?.error?.message || e.message));
  await wa.enviarCatalogo(to, CATALOGO_TXT).then(() => { ok = true; }, (e) => console.error('No se pudo mandar el catálogo de WhatsApp:', e.response?.data?.error?.message || e.message));
  if (!ok) throw new Error('No se pudo mandar ningún catálogo');
  return ok;
}
// ───────── Asistente del dueño por WhatsApp ─────────
// El dueño le escribe al bot y le contesta el asistente de /gestion con los datos reales del negocio.
// Los cambios (cargar venta, gasto, stock, precios…) quedan esperando un "sí" antes de hacerse.
const asistente = require('./src/asistente');
const accionesPendientes = new Map(); // dueño -> { acciones, hasta }
const HIST_DUENO = (tel) => 'asistente:' + tel; // historial aparte del chat de ventas
// Markdown del asistente (**negrita**) al formato de WhatsApp (*negrita*)
const aWhatsapp = (t) => String(t || '').replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/^#+\s*/gm, '').trim();
async function asistenteDueno(from, texto) {
  try {
    const pend = accionesPendientes.get(from);
    if (pend && Date.now() < pend.hasta) {
      if (/^(s[ií]+|dale|confirmo|confirmar|ok|okey|hacelo|de una)(?=[\s.!,]|$)/i.test(texto)) {
        accionesPendientes.delete(from);
        const hechos = [];
        for (const a of pend.acciones) {
          try {
            await asistente.ACCIONES[a.herramienta](a.datos || {});
            hechos.push(`✅ ${a.titulo}${a.detalle ? ': ' + a.detalle.split('\n')[0] : ''}`);
          } catch (e) { hechos.push(`❌ ${a.titulo}: ${e.message}`); }
        }
        const r = hechos.join('\n');
        await enviarWhatsApp(from, r);
        await guardarMensaje(HIST_DUENO(from), 'user', texto);
        await guardarMensaje(HIST_DUENO(from), 'assistant', r);
        return;
      }
      if (/^(no|cancel[aá]|cancelar|dej[aá])(?=[\s.!,]|$)/i.test(texto)) {
        accionesPendientes.delete(from);
        await enviarWhatsApp(from, 'Listo, no hice ningún cambio 👌');
        return;
      }
      accionesPendientes.delete(from); // escribió otra cosa: la propuesta anterior se descarta
    }
    const historial = await obtenerHistorial(HIST_DUENO(from)).catch(() => []);
    const r = await asistente.conversar({ mensajes: [...historial, { role: 'user', content: texto }], app: 'gestion' });
    let salida = aWhatsapp(r.texto);
    if (r.acciones?.length) {
      accionesPendientes.set(from, { acciones: r.acciones, hasta: Date.now() + 30 * 60e3 });
      salida += `${salida ? '\n\n' : ''}*Para confirmar:*\n${r.acciones.map((a) => `• ${a.titulo}${a.detalle ? ': ' + a.detalle.replace(/\n/g, ' · ') : ''}`).join('\n')}\n\nRespondé *SÍ* para hacerlo o *NO* para cancelar.`;
    }
    await enviarWhatsApp(from, salida.slice(0, 3900));
    await guardarMensaje(HIST_DUENO(from), 'user', texto);
    await guardarMensaje(HIST_DUENO(from), 'assistant', salida);
  } catch (e) {
    console.error('Asistente del dueño:', e.response?.data || e.message);
    await enviarWhatsApp(from, `No pude responder ahora (${explicarError(e)}). Probá de nuevo en un rato o usá el asistente en /gestion.`).catch(() => {});
  }
}

const consultasAvisadas = new Map(); // cliente|tema -> cuándo se avisó al dueño
const AVISO_OTRO = 'Por ahora solo puedo leer mensajes de texto y fotos. ¿Me escribís tu consulta? 🙌';

// Si el cliente manda varios mensajes seguidos ("hola" + "una consulta", "a qué hora?" + "?"), se espera unos
// segundos y se responden juntos, en vez de contestar dos veces lo mismo. Devuelve null al mensaje que quedó absorbido.
const ESPERA_MS = Number(process.env.ESPERA_MENSAJES_MS || 4000);
const esperas = new Map();
function juntarMensajes(from, texto) {
  return new Promise((resolve) => {
    const prev = esperas.get(from);
    if (prev) { clearTimeout(prev.timer); prev.resolve(null); }
    const textos = [...(prev?.textos || []), texto];
    esperas.set(from, { textos, resolve, timer: setTimeout(() => { esperas.delete(from); resolve(textos.join('\n')); }, ESPERA_MS) });
  });
}

// Texto libre si el dueño escribió en las últimas 23 h; si no, plantilla tr_aviso (ver src/postventa.js).
// Convierte el carrito de WhatsApp en un texto que entiende el bot de ventas.
async function textoPedidoCatalogo(order = {}) {
  const items = order.product_items || [];
  const ids = items.map((i) => catalogo.idDesdeMeta(i.product_retailer_id)).filter(Boolean);
  const { supabase } = require('./src/datos');
  const { data: prods } = ids.length && supabase ? await supabase.from('productos').select('id, nombre').in('id', ids) : { data: [] };
  let total = 0;
  const lineas = items.map((i) => {
    const p = (prods || []).find((x) => x.id === catalogo.idDesdeMeta(i.product_retailer_id));
    const cant = Number(i.quantity) || 1;
    total += (Number(i.item_price) || 0) * cant;
    return `${cant}x ${p ? p.nombre : i.product_retailer_id} (${gestion.fmt(i.item_price)} c/u)`;
  });
  return `[PEDIDO DESDE EL CATÁLOGO DE WHATSAPP] ${lineas.join(', ')}. Total del carrito: ${gestion.fmt(total)}.${order.text ? ' Nota del cliente: ' + order.text : ''}`;
}

async function avisarDueno(texto) {
  const r = await postventa.avisarDueno(texto).catch((e) => ({ ok: false, error: e.message }));
  if (!r.ok) console.error('No se pudo avisar al dueño:', r.error);
}

app.post('/webhook', async (req, res) => {
  res.sendStatus(200); // respondemos a Meta al instante, después procesamos

  try {
    if (req.body.object !== 'whatsapp_business_account') return;
    // Estados de mensajes enviados: si una plantilla o un aviso falla, queda registrado en /gestion.
    for (const st of req.body.entry?.[0]?.changes?.[0]?.value?.statuses || []) {
      await postventa.registrarEstado(st).catch(() => {});
    }
    const message = req.body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    if (!message || procesados.has(message.id)) return;
    procesados.add(message.id);
    if (procesados.size > 1000) procesados.clear();

    const from = message.from;
    const nombrePerfil = req.body.entry?.[0]?.changes?.[0]?.value?.contacts?.[0]?.profile?.name || null;

    // Comandos del dueño (gasto, resumen, ayuda): se responden sin pasar por la IA.
    if (gestion.esDueno(from)) postventa.duenoEscribio(); // abre la ventana de 24 h para el resumen completo
    // "catalogo" desde el WhatsApp del dueño: te manda el botón para probar el catálogo.
    if (message.type === 'text' && gestion.esDueno(from) && /^cat[aá]logo$/i.test(message.text.body.trim())) {
      await mandarCatalogos(from).catch(async (e) => {
        await enviarWhatsApp(from, `No se pudo mandar el catálogo: ${wa.explicarErrorWA(e)}`);
      });
      return;
    }
    if (message.type === 'text' && gestion.esDueno(from)) {
      const cuerpo = message.text.body.trim();
      const respuesta = await gestion.comandoDueno(cuerpo).catch((e) => `Error: ${e.message}`);
      if (respuesta) {
        await enviarWhatsApp(from, respuesta);
        return;
      }
      // "#cliente …": el dueño prueba el bot de ventas como si fuera un cliente.
      if (/^#cliente\b/i.test(cuerpo)) {
        message.text.body = cuerpo.replace(/^#cliente\b\s*/i, '') || 'hola';
      } else {
        // Todo lo demás lo contesta el asistente del negocio (ventas, pedidos, stock, finanzas).
        await asistenteDueno(from, cuerpo);
        return;
      }
    }

    // Todo el que escribe queda como cliente en el sistema de gestión.
    await gestion.registrarContacto(from, nombrePerfil).catch((e) => console.error('Error registrando cliente:', e.message));

    // "BAJA": deja de recibir ofertas automáticas.
    if (message.type === 'text') {
      const baja = await postventa.procesarBaja(from, message.text.body).catch(() => null);
      if (baja) {
        await enviarWhatsApp(from, baja);
        await guardarMensaje(from, 'user', message.text.body);
        await guardarMensaje(from, 'assistant', baja);
        return;
      }
    }

    // Reacciones (❤️, 👍 sobre un mensaje): no hace falta contestar.
    if (message.type === 'reaction') return;

    // Audios, stickers, ubicaciones, etc.: respuesta fija, sin gastar IA.
    if (!['text', 'image', 'order'].includes(message.type)) {
      console.log(`Mensaje de ${from}: [${message.type}]`);
      const aviso = message.type === 'audio' ? AVISO_AUDIO : AVISO_OTRO;
      await enviarWhatsApp(from, aviso);
      await guardarMensaje(from, 'user', `[El cliente mandó un ${message.type}]`);
      await guardarMensaje(from, 'assistant', aviso);
      return;
    }

    let text;
    let imagen = null;
    if (message.type === 'order') {
      // Carrito armado desde el catálogo del perfil de WhatsApp
      text = await textoPedidoCatalogo(message.order).catch(() => '[El cliente mandó un pedido desde el catálogo de WhatsApp]');
    } else if (message.type === 'image') {
      const caption = message.image.caption?.trim() || '';
      text = `[El cliente mandó una foto]${caption ? ' ' + caption : ''}`;
      try {
        imagen = await descargarMedia(message.image.id);
      } catch (e) {
        console.error('No se pudo descargar la foto:', e.response?.data?.error?.message || e.message);
      }
    } else {
      text = await juntarMensajes(from, message.text.body.trim());
      if (text === null) return; // se responde junto con el mensaje que llegó después
    }
    console.log(`Mensaje de ${from}: ${text}`);

    const historial = await obtenerHistorial(from);
    await guardarMensaje(from, 'user', text);
    const conocido = await gestion.origenDe(from).catch(() => null);
    const extra = (await postventa.contextoCliente(from).catch(() => '')) +
      (await checkout.contextoCliente(from, text).catch(() => '')) +
      (conocido ? `\nCÓMO NOS CONOCIÓ: ya lo sabemos (${conocido}), no lo preguntes.` : '');
    const { texto, nada, ventas, humano, fotos, origen, consulta, catalogo: verCatalogo } = await responderCliente([...historial, { role: 'user', content: text }], imagen, extra);

    const enviadas = [];
    for (const foto of fotos) {
      await enviarImagen(from, foto.url, foto.nombre).then(
        () => enviadas.push(foto.nombre),
        (e) => console.error('No se pudo mandar la foto:', e.response?.data?.error?.message || e.message)
      );
    }
    if (nada && !fotos.length) {
      console.log(`Sin respuesta para ${from} (la charla ya estaba cerrada)`);
      return;
    }
    await enviarWhatsApp(from, texto);
    let catalogoEnviado = false;
    if (verCatalogo) {
      catalogoEnviado = await mandarCatalogos(from).catch(() => false);
    }
    // Nota interna en el historial (el cliente no la ve) para que el bot no repita las fotos ni el catálogo.
    await guardarMensaje(from, 'assistant', texto + (enviadas.length ? `\n[Fotos ya enviadas: ${enviadas.join(', ')}]` : '') + (catalogoEnviado ? '\n[Catálogo enviado]' : ''));
    console.log(`Respuesta enviada a ${from}`);

    if (ventas.length) {
      // Una marca [VENTA] por producto: si el cliente sumó un complemento, entran los dos.
      const lineas = [];
      let total = 0;
      let ids = [];
      const items = [];
      for (const venta of ventas) {
        console.log(`VENTA CERRADA con ${from}: ${venta}`);
        const { pedido, duplicado, venta: v } = await gestion.registrarVenta(from, venta, nombrePerfil);
        if (duplicado) { console.log(`Venta repetida de ${from}, no se cargó de nuevo`); continue; }
        if (pedido) ids.push('#' + pedido.id);
        if (v) {
          total += v.monto;
          if (pedido && v.producto) items.push({ id: pedido.id, producto_id: v.producto.id, cantidad: v.cantidad, lista: Number(v.producto.precio) * v.cantidad, monto: v.monto });
          lineas.push(`${v.cantidad > 1 ? v.cantidad + 'x ' : ''}${v.productoTexto} · ${v.regalo ? '🎁 regalo promo' : gestion.fmt(v.monto)}${v.producto ? '' : ' ⚠️ no está en el catálogo, revisalo'}`);
          if (!lineas.datos) lineas.datos = `${v.nombre || ''}${v.entrega ? ' · ' + v.entrega : ''}${v.pago ? ' · ' + v.pago : ''}`;
        } else lineas.push(venta);
      }
      // Combos: ajusta los montos de los pedidos y el total del aviso.
      const antes = items.reduce((a, x) => a + x.monto, 0);
      const combos = await gestion.aplicarCombos(items).catch((e) => { console.error('Combos:', e.message); return []; });
      if (combos.length) {
        total = total - antes + items.reduce((a, x) => a + x.monto, 0);
        lineas.push(...combos.map((c) => `🎁 ${c.nombre}: precio combo ${gestion.fmt(c.precio)}`));
      }
      if (lineas.length) {
        const extra = lineas.length > 1 ? `\nTotal: ${gestion.fmt(total)}` : '';
        await avisarDueno(`🛒 NUEVA VENTA ${ids.join(' ')}\nCliente: +${from}\n${lineas.join('\n')}${extra}\n${lineas.datos || ''}\nYa está en /gestion como pendiente.`);
      }
    }
    // Consultas que el bot atiende solo (precio, stock, combos): aviso al dueño, uno por cliente y tema cada 12 h.
    if (consulta && !humano && !ventas.length) {
      const clave = `${from}|${consulta.toLowerCase()}`;
      const ahora = Date.now();
      for (const [k, t] of consultasAvisadas) if (ahora - t > 12 * 3600e3) consultasAvisadas.delete(k);
      if (!consultasAvisadas.has(clave)) {
        consultasAvisadas.set(clave, ahora);
        await avisarDueno(`💬 CONSULTA\nCliente: ${nombrePerfil ? nombrePerfil + ' ' : ''}+${from}\nPregunta por: ${consulta}\nMensaje: ${String(text).slice(0, 160)}`);
      }
    }
    if (humano) {
      console.log(`DERIVADO A HUMANO ${from}: ${humano}`);
      await avisarDueno(`🙋 UN CLIENTE NECESITA ATENCIÓN\nCliente: +${from}\nMotivo: ${humano}\nÚltimo mensaje: ${text}`);
    }
    if (origen && !conocido) {
      const o = await gestion.guardarOrigen(from, origen, nombrePerfil).catch((e) => console.error('Error guardando origen:', e.message));
      if (o) console.log(`${from} nos conoció por: ${o}`);
    }
  } catch (error) {
    console.error('Error:', error.response?.data || error.message);
    // Si la IA falla (clave vencida, sin saldo, caída), el cliente no queda sin respuesta y el dueño se entera.
    const from = req.body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0]?.from;
    if (from && !gestion.esDueno(from) && error.config?.url?.includes('anthropic.com')) await fallaIA(from, error).catch(() => {});
  }
});

const FALLA_CLIENTE = '¡Hola! Gracias por escribirnos 🙌 En un ratito te respondemos por acá.';
const fallas = { dueno: 0, clientes: new Map() };
async function fallaIA(from, error) {
  const ahora = Date.now();
  if (ahora - (fallas.clientes.get(from) || 0) > 3 * 3600e3) { // como mucho un aviso por cliente cada 3 h
    fallas.clientes.set(from, ahora);
    await enviarWhatsApp(from, FALLA_CLIENTE);
    await guardarMensaje(from, 'assistant', FALLA_CLIENTE);
  }
  if (ahora - fallas.dueno > 3600e3) { // al dueño, como mucho uno por hora
    fallas.dueno = ahora;
    await avisarDueno(`⚠️ EL BOT NO ESTÁ RESPONDIENDO: ${explicarError(error)} Hay un cliente esperando: +${from}`);
  }
}

// ================= Panel (Marketplace) =================

// "25.999" o "$25,999" -> 25999 (en Argentina el punto es separador de miles)
function aNumero(valor) {
  return Number(String(valor || '').replace(/\D/g, '')) || 0;
}

// Traduce los errores comunes a algo que se entienda desde el panel.
function explicarError(error) {
  const status = error.response?.status;
  const mensaje = error.response?.data?.error?.message || error.message || '';
  if (error.config?.url?.includes('anthropic.com')) {
    if (status === 401) return 'La clave de Claude (CLAUDE_API_KEY) es incorrecta. Revisala en Render.';
    if (/credit balance/i.test(mensaje)) return 'Tu cuenta de Claude no tiene saldo. Cargá crédito en console.anthropic.com → Billing.';
    if (status === 429) return 'Claude está saturado o llegaste al límite. Probá de nuevo en un minuto.';
    return `Error de Claude: ${mensaje}`;
  }
  if (/unsupported image format|Input buffer/i.test(mensaje)) {
    return 'No se pudo leer la foto. Probá con otra en formato JPG o PNG.';
  }
  return `Error: ${mensaje}`;
}

function chequearClave(req, res, next) {
  if (!PANEL_PASSWORD) {
    return res.status(503).json({ error: 'Falta configurar PANEL_PASSWORD en el hosting' });
  }
  if (req.get('x-panel-key') !== PANEL_PASSWORD) {
    return res.status(401).json({ error: 'Contraseña incorrecta' });
  }
  next();
}

app.get('/panel', (req, res) => res.sendFile(path.join(__dirname, 'public', 'panel.html')));

// Sistema de gestión: clientes, ventas, pedidos, stock y gastos (misma base que el bot)
app.get('/gestion', (req, res) => res.sendFile(path.join(__dirname, 'public', 'gestion.html')));
app.get('/gestion.js', (req, res) => res.sendFile(path.join(__dirname, 'public', 'gestion.js')));
// App instalable: el service worker no se cachea para que siempre tome la última versión.
app.get('/gestion-sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'gestion-sw.js'));
});
app.use('/app', express.static(path.join(__dirname, 'public', 'app'), { maxAge: '7d' }));
app.use('/api/gestion', gestion.router(chequearClave, explicarError));

// Catálogo público para clientes (sin contraseña): productos y precios en vivo
// Link corto al WhatsApp del bot para la bio de Instagram, Facebook y anuncios: tecnoriv-bot.onrender.com/wa
// Redirige a wa.me con el mensaje ya escrito y bien codificado (Instagram rompe los %20 si se pega el link de wa.me con texto).
// Opcional: /wa?t=Texto propio
app.get('/wa', (req, res) => {
  const num = '549' + require('./src/negocio').whatsapp.replace(/\D/g, '');
  const texto = String(req.query.t || '¡Hola! Quiero ver los productos y la promo 🙌').slice(0, 300);
  res.redirect(302, `https://wa.me/${num}?text=${encodeURIComponent(texto)}`);
});
app.get('/catalogo', (req, res) => res.sendFile(path.join(__dirname, 'public', 'catalogo.html')));
// Service worker del catálogo (para instalarlo como app en el celu)
app.get('/catalogo/img/:id.jpg', catalogo.miniatura);
app.get('/catalogo-sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'catalogo-sw.js'));
});
app.get('/catalogo.js', (req, res) => res.sendFile(path.join(__dirname, 'public', 'catalogo.js')));
app.get('/api/catalogo', catalogo.api);
// Carrito del catálogo: pedidos con tarjeta (Mercado Pago), transferencia o efectivo. Ver src/checkout.js
app.use('/api', checkout.router(avisarDueno));
// Feed para el catálogo de Meta (WhatsApp / Instagram): Meta lo lee solo cada hora
app.get('/catalogo/meta.csv', catalogo.feedMeta);

// Estudio de contenido: carruseles, posts, historias y Marketplace (app aparte, misma contraseña)
app.get('/contenido', (req, res) => res.sendFile(path.join(__dirname, 'public', 'contenido.html')));
app.get('/contenido.js', (req, res) => res.sendFile(path.join(__dirname, 'public', 'contenido.js')));
app.get('/contenido-videos.js', (req, res) => res.sendFile(path.join(__dirname, 'public', 'contenido-videos.js')));
app.get('/contenido-sw.js', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'contenido-sw.js'));
});
app.get('/contenido/img/:clave.jpg', contenido.imagenPublica);
app.get('/marca/logo', contenido.logoPublico);
app.use('/api/contenido', contenido.router(chequearClave, explicarError));
// Asistente IA (chat con datos reales + acciones con confirmación), compartido por /gestion y /contenido
// Automatizaciones: postventa por WhatsApp y resumen diario
app.use('/api/auto', postventa.router(chequearClave, explicarError));
app.use('/api/asistente', require('./src/asistente').router(chequearClave, explicarError));

app.get('/api/estado', chequearClave, async (req, res) => res.json(await estadoCatalogo()));

// Crea las plantillas de WhatsApp que faltan y muestra el estado de todas
app.post('/api/whatsapp/plantillas', chequearClave, async (req, res) => {
  const wabaId = String(req.body.wabaId || '').replace(/\D/g, '');
  if (!wabaId) return res.status(400).json({ error: 'Falta el ID de la cuenta de WhatsApp.' });
  try {
    res.json({ plantillas: await wa.crearPlantillas(wabaId) });
  } catch (error) {
    console.error('Error con las plantillas:', error.response?.data || error.message);
    res.status(500).json({ error: wa.explicarErrorWA(error) });
  }
});

// Activa el número de WhatsApp del bot (registro con PIN + suscripción de la app a la cuenta)
app.post('/api/whatsapp/activar', chequearClave, async (req, res) => {
  const pin = String(req.body.pin || '').trim();
  const wabaId = String(req.body.wabaId || '').replace(/\D/g, '');
  if (!/^\d{6}$/.test(pin)) return res.status(400).json({ error: 'El PIN tiene que tener 6 números.' });
  if (!process.env.PHONE_NUMBER_ID) return res.status(400).json({ error: 'Falta PHONE_NUMBER_ID en Render.' });
  try {
    res.json(await wa.activarNumero({ pin, wabaId }));
  } catch (error) {
    console.error('Error activando número:', error.response?.data || error.message);
    res.status(500).json({ error: wa.explicarErrorWA(error) });
  }
});

// ── Perfil de WhatsApp del bot (foto, info, descripción, dirección, web) ──
function perfilSugerido(req) {
  const negocio = require('./src/negocio');
  const base = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `https://${req.get('host')}`).replace(/\/$/, '');
  const ig = 'https://www.instagram.com/' + negocio.instagram.replace('@', '');
  const desc = [
    `Tienda de tecnología en ${negocio.ciudad}: smartwatches, auriculares inalámbricos, AirPods, cargadores y accesorios para Android y iPhone.`,
    `✅ ${negocio.garantia}`,
    '🚚 Envío gratis dentro de Río Cuarto o retiro a coordinar',
    negocio.descuentoEfectivo ? `💵 ${negocio.descuentoEfectivo}% OFF pagando en efectivo${(negocio.efectivoEspecial || []).map((r) => ` (${r.nombre.toLowerCase()} ${r.descuento}%)`).join('')}` : '',
    '💳 Efectivo, transferencia, Mercado Pago y tarjetas',
    `🕘 ${negocio.horario}`,
    'Catálogo con precios actualizados en nuestra web 👇',
  ].filter(Boolean).join('\n');
  return {
    about: 'Tecnología con garantía en Río Cuarto ⚡ Escribinos y te respondemos al toque',
    description: desc,
    address: `${negocio.ciudad} · Envío gratis en la ciudad`,
    email: '',
    websites: [negocio.web || `${base}/catalogo`, ig],
    vertical: 'RETAIL',
  };
}

app.get('/api/whatsapp/perfil', chequearClave, async (req, res) => {
  const sugerido = perfilSugerido(req);
  if (!process.env.PHONE_NUMBER_ID || !process.env.WHATSAPP_TOKEN) return res.json({ conectado: false, sugerido, limites: wa.LIMITES, rubros: wa.RUBROS, error: 'Faltan WHATSAPP_TOKEN o PHONE_NUMBER_ID en Render.' });
  try {
    res.json({ conectado: true, ...(await wa.leerPerfil()), sugerido, limites: wa.LIMITES, rubros: wa.RUBROS });
  } catch (error) {
    console.error('Perfil WhatsApp:', error.response?.data || error.message);
    res.json({ conectado: false, sugerido, limites: wa.LIMITES, rubros: wa.RUBROS, error: wa.explicarErrorWA(error) });
  }
});

app.put('/api/whatsapp/perfil', chequearClave, async (req, res) => {
  try {
    res.json(await wa.guardarPerfil(req.body || {}));
  } catch (error) {
    console.error('Guardar perfil WhatsApp:', error.response?.data || error.message);
    res.status(500).json({ error: wa.explicarErrorWA(error) });
  }
});

// Catálogo de Meta en WhatsApp: estado y conexión (ícono de tienda + carrito)
app.get('/api/whatsapp/catalogo', chequearClave, async (req, res) => {
  const negocio = require('./src/negocio');
  const base = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `https://${req.get('host')}`).replace(/\/$/, '');
  const info = { catalogId: process.env.META_CATALOG_ID || negocio.catalogoMeta || '', feedUrl: `${base}/catalogo/meta.csv` };
  if (!process.env.PHONE_NUMBER_ID || !process.env.WHATSAPP_TOKEN) return res.json({ ...info, error: 'Faltan WHATSAPP_TOKEN o PHONE_NUMBER_ID en Render.' });
  try {
    res.json({ ...info, ...(await wa.estadoCatalogoWA(String(req.query.wabaId || '').replace(/\D/g, ''))) });
  } catch (error) {
    res.json({ ...info, error: wa.explicarErrorWA(error) });
  }
});

app.post('/api/whatsapp/catalogo', chequearClave, async (req, res) => {
  const wabaId = String(req.body.wabaId || '').replace(/\D/g, '');
  const catalogId = String(req.body.catalogId || '').replace(/\D/g, '');
  if (req.body.visible !== false && !wabaId) return res.status(400).json({ error: 'Falta el ID de la cuenta de WhatsApp (WhatsApp Business Account ID).' });
  try {
    res.json(await wa.conectarCatalogoWA({ wabaId, catalogId, visible: req.body.visible !== false }));
  } catch (error) {
    console.error('Catálogo WhatsApp:', error.response?.data || error.message);
    const e = error.response?.data?.error;
    res.status(500).json({ error: e?.error_user_msg || wa.explicarErrorWA(error) });
  }
});

// Foto: la que mandes (dataURL) o, si no mandás ninguna, el logo TECNO riv. Se deja en 640x640 JPG.
app.post('/api/whatsapp/perfil/foto', chequearClave, async (req, res) => {
  try {
    const sharp = require('sharp');
    const img = String(req.body?.imagen || '');
    let origen;
    if (img) {
      if (!/^data:image\/(png|jpeg|webp);base64,/.test(img)) return res.status(400).json({ error: 'Subí una imagen PNG, JPG o WEBP' });
      origen = Buffer.from(img.split(',')[1], 'base64');
    } else {
      origen = path.join(__dirname, 'public', 'app', 'icono-maskable-512.png');
    }
    const jpeg = await sharp(origen).resize(640, 640, { fit: 'cover' }).flatten({ background: '#05070d' }).jpeg({ quality: 90 }).toBuffer();
    res.json(await wa.subirFotoPerfil(jpeg));
  } catch (error) {
    console.error('Foto perfil WhatsApp:', error.response?.data || error.message);
    res.status(500).json({ error: wa.explicarErrorWA(error) });
  }
});

// Crea imagen + título + descripción para publicar en Marketplace
app.post('/api/publicacion', chequearClave, subida.single('foto'), async (req, res) => {
  try {
    const { nombre, precio, precioAnterior, cuotas, detalles } = req.body;
    if (!req.file || !nombre || !aNumero(precio)) {
      return res.status(400).json({ error: 'Faltan la foto, el nombre o el precio' });
    }
    const pub = await crearPublicacion({
      foto: req.file.buffer,
      nombre,
      precio: aNumero(precio),
      precioAnterior: aNumero(precioAnterior) || null,
      cuotas: aNumero(cuotas),
      detalles,
    });
    res.json({
      titulo: pub.titulo,
      descripcion: pub.descripcion,
      imagen: 'data:image/jpeg;base64,' + pub.imagen.toString('base64'),
    });
  } catch (error) {
    console.error('Error creando publicación:', error.response?.data || error.message);
    res.status(500).json({ error: explicarError(error) });
  }
});

// Sugiere la respuesta para una consulta que llegó por Marketplace
app.post('/api/responder', chequearClave, async (req, res) => {
  try {
    const { conversacion } = req.body; // [{role, content}]
    if (!Array.isArray(conversacion) || !conversacion.length) {
      return res.status(400).json({ error: 'Pegá el mensaje del cliente' });
    }
    const { texto, venta } = await responderCliente(conversacion);
    res.json({ texto, venta });
  } catch (error) {
    console.error('Error respondiendo:', error.response?.data || error.message);
    res.status(500).json({ error: explicarError(error) });
  }
});

app.get('/privacidad', (req, res) => res.sendFile(path.join(__dirname, 'public', 'privacidad.html')));
app.get('/eliminar-datos', (req, res) => res.sendFile(path.join(__dirname, 'public', 'eliminar-datos.html')));

app.get('/', (req, res) => res.send('TecnoRiv Bot activo! Panel en /panel · Gestión en /gestion · Contenido en /contenido · Catálogo en /catalogo'));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Servidor corriendo en puerto ${PORT}`));
contenido.iniciarProgramador(avisarDueno);
postventa.iniciar();
checkout.iniciar(avisarDueno);
require('./src/fotoFiestas').iniciar(avisarDueno);
