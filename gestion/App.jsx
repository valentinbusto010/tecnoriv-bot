import { useState, useEffect, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { Fondo, Marca3D, MiniLogo, card, fieldSt, chipSt, btnFondo } from "../compartido/tema.jsx";
import Asistente from "../compartido/Asistente.jsx";

// Sistema de gestión TecnoRiv conectado al bot.
// Los datos viven en Supabase y pasan por el servidor del bot (/api/gestion),
// así que las ventas que cierra el bot por WhatsApp aparecen acá solas.

// ─── API ───────────────────────────────────────────────────────────────────────
const getClave = () => { try { return localStorage.getItem("clavePanel") || ""; } catch { return ""; } };
const setClaveLS = (v) => { try { localStorage.setItem("clavePanel", v); } catch {} };

async function api(ruta, metodo = "GET", body) {
  const r = await fetch("/api/gestion" + ruta, {
    method: metodo,
    headers: { "Content-Type": "application/json", "x-panel-key": getClave() },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.error || `Error ${r.status}`); e.status = r.status; throw e; }
  return data;
}

// ─── UTILS ─────────────────────────────────────────────────────────────────────
const fmt = (n) => new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", maximumFractionDigits: 0 }).format(Number(n) || 0);
const fmtDate = (d) => { if (!d) return ""; const [y, m, dia] = String(d).slice(0, 10).split("-"); return `${dia}/${m}/${y}`; };
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
const inicioMes = () => today().slice(0, 8) + "01";
const nombreMes = () => { const s = new Date().toLocaleDateString("es-AR", { month: "long", year: "numeric", timeZone: "America/Argentina/Buenos_Aires" }); return s[0].toUpperCase() + s.slice(1); };
const mesCorto = () => nombreMes().split(" ")[0];
const waLink = (tel) => tel ? `https://wa.me/${String(tel).replace(/\D/g, "")}` : null;
const fmtTel = (tel) => tel ? "+" + String(tel).replace(/\D/g, "") : "";

const ESTADO_COLORS = { pendiente: "#f59e0b", "en camino": "#0066FF", entregado: "#10b981", cancelado: "#ef4444" };
const ESTADO_LABELS = ["pendiente", "en camino", "entregado", "cancelado"];
const CATS_PRODUCTO = ["Cables", "Cargadores", "Audio", "Wearables", "Accesorios", "Otro"];
const CATS_GASTO = ["Stock", "Marketing", "Envíos", "Operativo", "Impuestos", "Otro"];
const validos = (pedidos) => pedidos.filter(p => p.estado !== "cancelado");
const sum = (arr, k = "monto") => arr.reduce((a, x) => a + (Number(x[k]) || 0), 0);

// ─── MARGEN ────────────────────────────────────────────────────────────────────
// Ganancia real = ventas − costo de lo vendido − gastos que no son compra de mercadería.
// Los gastos "Stock" no se restan: esa plata ya está en el costo de cada venta.
const margenReal = (peds, gastos) => {
  const ventas = sum(peds);
  const costoVendido = peds.reduce((a, p) => a + (Number(p.costo) || 0), 0);
  const gastosOperativos = sum(gastos.filter(g => g.categoria !== "Stock"));
  const sinCosto = peds.filter(p => p.costo === null || p.costo === undefined).length;
  return { ventas, costoVendido, gastosOperativos, ganancia: ventas - costoVendido - gastosOperativos, sinCosto };
};
const tieneCosto = (p) => p.costo !== null && p.costo !== undefined && p.costo !== "";
const margenProd = (p) => {
  const precio = Number(p.precio), costo = Number(p.costo);
  if (!tieneCosto(p) || !(precio > 0)) return null;
  return { unit: precio - costo, pct: Math.round(((precio - costo) / precio) * 100) };
};
const precioSugerido = (costo, aj) => {
  if (!(Number(costo) > 0)) return null;
  const r = Number(aj.redondeo_precio) || 1;
  const objetivo = Math.min(Number(aj.margen_objetivo) || 0, 95);
  return Math.ceil(Number(costo) / (1 - objetivo / 100) / r) * r;
};
const diasDesde = (ts) => ts ? Math.floor((Date.now() - new Date(ts).getTime()) / 86400000) : null;
// Qué revisar de un producto: sin costo, margen bajo o costo viejo (precio atrasado por inflación).
const revisarPrecio = (p, aj) => {
  if (p.activo === false) return null;
  if (!tieneCosto(p)) return "sin costo";
  const m = margenProd(p);
  if (m && m.pct < aj.margen_objetivo) return "margen bajo";
  const d = diasDesde(p.costo_actualizado);
  if (d !== null && d > aj.dias_costo_viejo) return "costo viejo";
  return null;
};
// Promo vigente: mismo cálculo que el bot (descuento redondeado al peso).
const promoDe = (aj) => {
  const d = Number(aj.promo_descuento) || 0, hasta = aj.promo_hasta || "", regaloId = Number(aj.promo_regalo_id) || null;
  if (!hasta || today() > hasta || (!d && !regaloId)) return null;
  return { descuento: d, hasta, regaloId, regaloCategoria: aj.promo_regalo_categoria || "Wearables" };
};
const precioPromo = (precio, promo) => promo && promo.descuento ? Math.round(Number(precio) * (1 - promo.descuento / 100)) : Number(precio);
// % en efectivo de un producto, con las reglas del servidor (general y especiales, ej. fundas 15%). 0 si hoy no corre.
const pctEfectivo = (p, aj) => {
  const r = aj?._efectivo; if (!r || !p) return 0;
  const t = `${p.nombre || ""} ${p.categoria || ""}`.toLowerCase();
  const e = (r.especiales || []).find(x => t.includes(String(x.palabra).toLowerCase()));
  return Number(e ? e.descuento : r.general) || 0;
};
const precioEfectivoDe = (precio, p, aj) => { const d = pctEfectivo(p, aj); return d ? Math.round(Number(precio) * (1 - d / 100)) : Number(precio); };
const REVISAR_COLOR = { "sin costo": "#6b7280", "margen bajo": "#ef4444", "costo viejo": "#f59e0b" };
const pctDe = (a, b) => b ? Math.round((a / b) * 100) + "%" : "—";
const colorMargen = (pct, aj) => pct >= aj.margen_objetivo ? "#10b981" : pct >= aj.margen_objetivo / 2 ? "#f59e0b" : "#ef4444";

// ─── ICONS ─────────────────────────────────────────────────────────────────────
const Icon = ({ name, size = 18 }) => {
  const p = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2 };
  const icons = {
    dashboard: <svg {...p}><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>,
    pedidos: <svg {...p}><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="M9 12h6M9 16h4"/></svg>,
    stock: <svg {...p}><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>,
    finanzas: <svg {...p}><line x1="12" y1="1" x2="12" y2="23"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>,
    clientes: <svg {...p}><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>,
    plus: <svg {...p} strokeWidth="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>,
    trash: <svg {...p}><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>,
    edit: <svg {...p}><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>,
    warning: <svg {...p}><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>,
    close: <svg {...p} strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>,
    trend: <svg {...p}><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"/><polyline points="17 6 23 6 23 12"/></svg>,
    wa: <svg {...p}><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>,
    megafono: <svg {...p}><path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>,
    download: <svg {...p}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>,
    refresh: <svg {...p}><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>,
  };
  return icons[name] || null;
};

// ─── UI ────────────────────────────────────────────────────────────────────────
const labelSt = { display: "block", color: "#9ca3af", fontSize: "12px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: "6px" };
const iconBtn = { background: "none", border: "none", color: "#6b7280", cursor: "pointer", padding: "4px", display: "flex" };
const statsRow = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "12px", marginBottom: "20px" };
const sectionLabel = { color: "#6b7280", fontSize: "11px", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em" };

const Modal = ({ title, onClose, children, ancho }) => (
  <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", backdropFilter: "blur(4px)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
    <div style={{ ...card, borderRadius: "16px", width: "100%", maxWidth: ancho || "480px", padding: "24px", maxHeight: "90vh", overflowY: "auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
        <h3 style={{ margin: 0, color: "#fff", fontSize: "18px", fontWeight: 700 }}>{title}</h3>
        <button onClick={onClose} style={iconBtn}><Icon name="close" size={20} /></button>
      </div>
      {children}
    </div>
  </div>
);

const Input = ({ label, ...props }) => (
  <div style={{ marginBottom: "14px" }}>
    {label && <label style={labelSt}>{label}</label>}
    <input {...props} style={{ ...fieldSt, ...(props.style || {}) }} />
  </div>
);

const Select = ({ label, children, ...props }) => (
  <div style={{ marginBottom: "14px" }}>
    {label && <label style={labelSt}>{label}</label>}
    <select {...props} style={fieldSt}>{children}</select>
  </div>
);

const Btn = ({ children, onClick, variant = "primary", disabled, style = {} }) => (
  <button onClick={onClick} disabled={disabled} style={{
    ...btnFondo(variant),
    color: variant === "danger" ? "#ef4444" : "#fff", border: variant === "danger" ? "1px solid #ef444444" : variant === "ghost" ? "1px solid rgba(255,255,255,0.08)" : "none",
    borderRadius: "10px", padding: "10px 18px", fontSize: "14px", fontWeight: 600, cursor: disabled ? "default" : "pointer",
    display: "inline-flex", alignItems: "center", gap: "6px", fontFamily: "inherit", opacity: disabled ? 0.5 : 1, ...style
  }}>{children}</button>
);

const Badge = ({ color, children }) => (
  <span style={{ fontSize: "10px", fontWeight: 700, background: color + "22", color, padding: "2px 7px", borderRadius: "100px", whiteSpace: "nowrap" }}>{children}</span>
);

const StatCard = ({ label, value, sub, accent, icon }) => (
  <div style={{ ...card, padding: "16px", minWidth: 0 }}>
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "10px" }}>
      <span style={{ color: "#6b7280", fontSize: "11px", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em" }}>{label}</span>
      <span style={{ color: accent || "#0066FF", opacity: 0.8 }}><Icon name={icon || "trend"} size={16} /></span>
    </div>
    <div style={{ fontSize: "20px", fontWeight: 800, color: accent || "#fff", letterSpacing: "-0.02em", overflowWrap: "anywhere" }}>{value}</div>
    {sub && <div style={{ fontSize: "12px", color: "#6b7280", marginTop: "4px" }}>{sub}</div>}
  </div>
);

const Header = ({ kicker, title, action }) => (
  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "20px", flexWrap: "wrap", gap: "12px" }}>
    <div>
      <div style={{ color: "#1EB6FF", fontSize: "11px", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.14em", marginBottom: "6px" }}>{kicker}</div>
      <h2 style={{ margin: 0, fontSize: "28px", fontWeight: 700, color: "#fff", letterSpacing: "-0.03em" }}>{title}</h2>
    </div>
    {action}
  </div>
);

const Botones = ({ onCancel, onOk, okLabel, disabled }) => (
  <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end", marginTop: "8px" }}>
    <Btn variant="ghost" onClick={onCancel}>Cancelar</Btn>
    <Btn onClick={onOk} disabled={disabled}>{okLabel}</Btn>
  </div>
);

const Fila = ({ children, last }) => (
  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 18px", borderBottom: last ? "none" : "1px solid rgba(255,255,255,0.07)", flexWrap: "wrap", gap: "10px" }}>{children}</div>
);

// ─── DASHBOARD ─────────────────────────────────────────────────────────────────
// ─── AVISOS EN EL CELULAR (notificaciones de la app) ───────────────────────────
const b64aBytes = (b64) => { const p = "=".repeat((4 - b64.length % 4) % 4); const s = atob((b64 + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(s, c => c.charCodeAt(0)); };
function AvisosCelular() {
  const soporta = typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const iphoneSinInstalar = /iphone|ipad/i.test(navigator.userAgent) && !(window.navigator.standalone || window.matchMedia?.("(display-mode: standalone)").matches);
  const [estado, setEstado] = useState(() => !soporta ? "no" : Notification.permission === "denied" ? "bloqueado" : "?");
  const [msg, setMsg] = useState("");
  useEffect(() => {
    if (!soporta) return;
    navigator.serviceWorker.ready.then(r => r.pushManager.getSubscription()).then(s => setEstado(e => e === "bloqueado" ? e : s ? "activo" : "inactivo")).catch(() => setEstado("inactivo"));
  }, []); // eslint-disable-line
  const activar = async () => {
    setMsg("");
    try {
      setEstado("activando");
      const permiso = await Notification.requestPermission();
      if (permiso !== "granted") { setEstado(permiso === "denied" ? "bloqueado" : "inactivo"); return; }
      const { publicKey } = await api("/push/clave");
      const reg = await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64aBytes(publicKey) });
      await api("/push/suscribir", "POST", { suscripcion: sub.toJSON(), aparato: navigator.userAgent.slice(0, 80) });
      await api("/push/probar", "POST");
      setEstado("activo"); setMsg("Listo: te mandamos una notificación de prueba.");
    } catch (e) { setEstado("inactivo"); setMsg(e.message || "No se pudo activar"); }
  };
  if (estado === "activo" && !msg) return null;
  return (
    <div style={{ ...card, padding: "14px 16px", marginBottom: "14px", display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap", borderColor: "rgba(30,182,255,0.35)" }}>
      <span style={{ fontSize: "22px" }}>🔔</span>
      <div style={{ flex: 1, minWidth: "200px", fontSize: "14px", lineHeight: 1.45 }}>
        <div style={{ color: "#fff", fontWeight: 700 }}>{estado === "activo" ? "Avisos activados en este celular" : "Recibí los avisos en este celular"}</div>
        <div style={{ color: "#9ca3af", fontSize: "13px" }}>
          {msg || (estado === "no" ? (iphoneSinInstalar ? "En iPhone: abrí /gestion en Safari, tocá Compartir → \"Agregar a inicio\" y activalos desde esa app." : "Este navegador no permite notificaciones.")
            : estado === "bloqueado" ? "Las notificaciones están bloqueadas: habilitalas en los ajustes del celular para esta app."
            : iphoneSinInstalar ? "En iPhone: primero agregá Gestión a la pantalla de inicio (Compartir → \"Agregar a inicio\") y activalos desde ahí."
            : "Ventas, pedidos del catálogo y consultas, como notificación (además de WhatsApp).")}
        </div>
      </div>
      {["inactivo", "activando", "?"].includes(estado) && !(iphoneSinInstalar) && <Btn onClick={activar} disabled={estado === "activando"} style={{ padding: "9px 16px", fontSize: "14px" }}>{estado === "activando" ? "Activando…" : "Activar avisos"}</Btn>}
    </div>
  );
}

const Dashboard = ({ pedidos, productos, gastos, clientes, ajustes, irA }) => {
  const ini = inicioMes();
  const delMes = validos(pedidos).filter(p => p.fecha >= ini);
  const m = margenReal(delMes, gastos.filter(g => g.fecha >= ini));
  const pendientes = pedidos.filter(p => p.estado === "pendiente").length;
  const enCamino = pedidos.filter(p => p.estado === "en camino").length;
  const stockBajo = productos.filter(p => p.activo !== false && p.stock <= p.alerta);
  const aRevisar = productos.filter(p => revisarPrecio(p, ajustes));
  const sinCostoProd = aRevisar.filter(p => revisarPrecio(p, ajustes) === "sin costo").length;
  const delBot = delMes.filter(p => p.origen === "bot").length;
  const nuevosClientes = clientes.filter(c => (c.created_at || "").slice(0, 10) >= ini).length;

  return (
    <div>
      <AvisosCelular />
      <div className="tr-hero" style={card}>
        <div style={{ position: "relative", zIndex: 1 }}>
          <div style={{ color: "#1EB6FF", fontSize: "11px", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.16em", marginBottom: "12px" }}>Resumen · {nombreMes()}</div>
          <h1>Tu negocio,<br /><span>en vivo.</span></h1>
          <p style={{ color: "#8b93a7", fontSize: "14px", lineHeight: 1.55, margin: "14px 0 0", maxWidth: "320px" }}>Vendiste <b style={{ color: "#fff" }}>{fmt(m.ventas)}</b> este mes en {delMes.length} pedido{delMes.length === 1 ? "" : "s"}{delBot ? `, ${delBot} cerrado${delBot === 1 ? "" : "s"} por el bot` : ""}.</p>
        </div>
        <Marca3D />
      </div>
      <div style={statsRow}>
        <StatCard label="Ventas del mes" value={fmt(m.ventas)} sub={`${nombreMes()} · ${delMes.length} pedidos`} accent="#10b981" />
        <StatCard label="Ganancia real" value={fmt(m.ganancia)} sub={m.sinCosto ? `⚠️ ${m.sinCosto} venta${m.sinCosto > 1 ? "s" : ""} sin costo` : `Margen ${pctDe(m.ganancia, m.ventas)} de lo vendido`} accent={m.ganancia >= 0 ? "#0066FF" : "#ef4444"} icon="finanzas" />
        <StatCard label="Pendientes" value={pendientes} sub={`${enCamino} en camino`} accent="#f59e0b" icon="pedidos" />
        <StatCard label="Ventas del bot" value={delBot} sub={`${nuevosClientes} clientes nuevos este mes`} accent="#a78bfa" icon="wa" />
      </div>

      {promoDe(ajustes) && (() => {
        const pr = promoDe(ajustes);
        const reg = productos.find(p => p.id === pr.regaloId);
        return (
          <div style={alertaSt("#0066FF")}>
            <span style={{ fontSize: "16px" }}>🔥</span>
            <div style={{ color: "#93c5fd", fontSize: "13px" }}>
              <b style={{ color: "#60a5fa" }}>Promo activa hasta el {fmtDate(pr.hasta).slice(0, 5)}:</b>{pr.descuento ? ` ${pr.descuento}% OFF en todo` : ""}{reg ? `${pr.descuento ? " +" : ""} ${reg.nombre} de regalo con ${pr.regaloCategoria} (quedan ${reg.stock})` : ""}. El bot ya la aplica.
            </div>
          </div>
        );
      })()}

      {aRevisar.length > 0 && (
        <button onClick={() => irA("stock", "revisar")} style={{ ...alertaSt("#ef4444"), width: "100%", textAlign: "left", cursor: "pointer", fontFamily: "inherit" }}>
          <span style={{ color: "#ef4444", flexShrink: 0, marginTop: "2px" }}><Icon name="finanzas" size={16} /></span>
          <div>
            <div style={{ color: "#ef4444", fontWeight: 700, fontSize: "13px", marginBottom: "4px" }}>Revisá precios: {aRevisar.length} producto{aRevisar.length > 1 ? "s" : ""}</div>
            <div style={{ color: "#9ca3af", fontSize: "12px" }}>
              {sinCostoProd > 0 ? `${sinCostoProd} sin costo cargado (sin costo no se puede calcular la ganancia real). ` : ""}
              {aRevisar.length - sinCostoProd > 0 ? `${aRevisar.length - sinCostoProd} con margen bajo o costo desactualizado. ` : ""}Tocá para verlos →
            </div>
          </div>
        </button>
      )}

      {stockBajo.length > 0 && (
        <div style={alertaSt("#f59e0b")}>
          <span style={{ color: "#f59e0b", flexShrink: 0, marginTop: "2px" }}><Icon name="warning" size={16} /></span>
          <div>
            <div style={{ color: "#f59e0b", fontWeight: 700, fontSize: "13px", marginBottom: "4px" }}>Stock bajo en {stockBajo.length} producto{stockBajo.length > 1 ? "s" : ""}</div>
            <div style={{ color: "#9ca3af", fontSize: "12px" }}>{stockBajo.map(p => `${p.nombre} (${p.stock} ud.)`).join(" · ")}</div>
          </div>
        </div>
      )}

      <div style={{ ...card, padding: "20px" }}>
        <h3 style={{ margin: "0 0 12px", fontSize: "14px", fontWeight: 700, color: "#fff", textTransform: "uppercase", letterSpacing: "0.05em" }}>Últimos pedidos</h3>
        {pedidos.length === 0 ? <p style={{ color: "#6b7280", fontSize: "14px" }}>Sin pedidos aún.</p> : pedidos.slice(0, 6).map(p => (
          <div key={p.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 0", borderBottom: "1px solid rgba(255,255,255,0.07)", gap: "10px" }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ color: "#fff", fontSize: "14px", fontWeight: 600 }}>{p.origen === "bot" && "🤖 "}{p.cliente || fmtTel(p.telefono)}</div>
              <div style={{ color: "#6b7280", fontSize: "12px" }}>{p.cantidad > 1 ? `${p.cantidad}x ` : ""}{p.producto} · {fmtDate(p.fecha)}</div>
            </div>
            <div style={{ textAlign: "right", flexShrink: 0 }}>
              <div style={{ color: "#10b981", fontWeight: 700, fontSize: "14px" }}>{fmt(p.monto)}</div>
              <Badge color={ESTADO_COLORS[p.estado] || "#6b7280"}>{p.estado}</Badge>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
const alertaSt = (c) => ({ background: c + "11", border: `1px solid ${c}33`, borderRadius: "12px", padding: "14px 18px", marginBottom: "16px", display: "flex", gap: "10px", alignItems: "flex-start" });

// ─── PEDIDOS ───────────────────────────────────────────────────────────────────
const pedidoVacio = () => ({ cliente: "", telefono: "", producto_id: "", cantidad: 1, monto: "", estado: "pendiente", fecha: today(), canal: "Instagram", entrega: "", pago: "" });

const Pedidos = ({ pedidos, productos, accion, ajustes }) => {
  const promo = promoDe(ajustes);
  const [modal, setModal] = useState(false);
  const [filtro, setFiltro] = useState("todos");
  const [form, setForm] = useState(pedidoVacio);
  const lista = filtro === "todos" ? pedidos : filtro === "bot" ? pedidos.filter(p => p.origen === "bot") : filtro === "web" ? pedidos.filter(p => p.origen === "catalogo") : pedidos.filter(p => p.estado === filtro);
  // Compras del carrito del catálogo web: estado del pago (ver src/checkout.js)
  const PAGO_WEB = { aprobado: ["#10b981", "Pagado"], a_confirmar: ["#f59e0b", "Pago a confirmar"], link: ["#f59e0b", "Mandar link de pago"], esperando: ["#60a5fa", "Pagando con tarjeta…"], vencido: ["#6b7280", "Venció sin pago"] };
  const marcarPagado = (p) => confirm(`¿Confirmás que recibiste el pago de la compra ${p.compra}?`) && accion(async () => {
    for (const x of pedidos.filter(y => y.compra === p.compra)) await api(`/pedidos/${x.id}`, "PATCH", { pago_estado: "aprobado" });
  });

  // Monto sugerido: precio promo y, si paga en efectivo, con su descuento (las fundas tienen el suyo).
  const montoDe = (id, cantidad, pago) => {
    const prod = productos.find(p => String(p.id) === String(id));
    if (!prod) return null;
    const unidad = precioPromo(prod.precio, promo);
    return (/efectivo/i.test(pago || "") ? precioEfectivoDe(unidad, prod, ajustes) : unidad) * (Number(cantidad) || 1);
  };
  const elegirProducto = (id, cantidad = form.cantidad) => {
    const m = montoDe(id, cantidad, form.pago);
    setForm({ ...form, producto_id: id, cantidad, monto: m ?? form.monto });
  };

  const guardar = async () => {
    if (!form.cliente || !form.producto_id || !form.monto) return;
    const ok = await accion(() => api("/pedidos", "POST", form));
    if (ok) { setModal(false); setForm(pedidoVacio()); }
  };

  return (
    <div>
      <Header kicker="Gestión de pedidos" title="Pedidos" action={<Btn onClick={() => setModal(true)}><Icon name="plus" size={16} /> Nuevo pedido</Btn>} />
      <div style={{ display: "flex", gap: "8px", marginBottom: "16px", flexWrap: "wrap" }}>
        {["todos", "bot", "web", ...ESTADO_LABELS].map(e => (
          <button key={e} onClick={() => setFiltro(e)} style={{ background: filtro === e ? "#0066FF" : "rgba(255,255,255,0.07)", color: filtro === e ? "#fff" : "#9ca3af", border: "none", borderRadius: "100px", padding: "6px 14px", fontSize: "12px", fontWeight: 600, cursor: "pointer", textTransform: "capitalize" }}>{e === "bot" ? "🤖 del bot" : e === "web" ? "🛒 del catálogo" : e}</button>
        ))}
      </div>

      <div style={{ ...card, overflow: "hidden" }}>
        {lista.length === 0 ? <p style={{ color: "#6b7280", fontSize: "14px", padding: "20px", margin: 0 }}>Sin pedidos.</p> : lista.map((p, i) => (
          <Fila key={p.id} last={i === lista.length - 1}>
            <div style={{ flex: 1, minWidth: "180px" }}>
              <div style={{ color: "#fff", fontWeight: 700, fontSize: "14px", display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                {p.origen === "bot" && <span title="Venta cerrada por el bot">🤖</span>}
                {p.origen === "catalogo" && <span title="Compra hecha desde el carrito del catálogo">🛒</span>}
                {p.cliente || fmtTel(p.telefono)}
                {p.telefono && <a href={waLink(p.telefono)} target="_blank" rel="noreferrer" style={{ color: "#10b981", display: "flex" }}><Icon name="wa" size={14} /></a>}
              </div>
              <div style={{ color: "#9ca3af", fontSize: "13px", marginTop: "2px" }}>{p.cantidad > 1 ? `${p.cantidad}x ` : ""}{p.producto}{!p.producto_id && p.origen === "bot" && <> <Badge color="#f59e0b">sin vincular al stock</Badge></>}</div>
              <div style={{ color: "#6b7280", fontSize: "12px", marginTop: "2px" }}>{[p.compra, p.canal, fmtDate(p.fecha), p.entrega, p.pago].filter(Boolean).join(" · ")}</div>
              {PAGO_WEB[p.pago_estado] && (
                <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap", marginTop: "5px" }}>
                  <Badge color={PAGO_WEB[p.pago_estado][0]}>{PAGO_WEB[p.pago_estado][1]}</Badge>
                  {["a_confirmar", "link"].includes(p.pago_estado) && p.estado !== "cancelado" && <button onClick={() => marcarPagado(p)} style={{ background: "rgba(16,185,129,0.15)", color: "#34d399", border: "1px solid rgba(16,185,129,0.4)", borderRadius: "100px", padding: "3px 10px", fontSize: "11px", fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>✓ Pago recibido</button>}
                </div>
              )}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <div style={{ textAlign: "right" }}><div style={{ color: "#10b981", fontWeight: 800, fontSize: "15px" }}>{fmt(p.monto)}</div>{tieneCosto(p) && <div style={{ color: "#6b7280", fontSize: "11px" }}>ganás {fmt(Number(p.monto) - Number(p.costo))}</div>}</div>
              <select value={p.estado} onChange={e => accion(() => api(`/pedidos/${p.id}`, "PATCH", { estado: e.target.value }))} style={{ background: (ESTADO_COLORS[p.estado] || "#6b7280") + "22", color: ESTADO_COLORS[p.estado], border: `1px solid ${ESTADO_COLORS[p.estado]}44`, borderRadius: "100px", padding: "4px 10px", fontSize: "12px", fontWeight: 700, cursor: "pointer", outline: "none" }}>
                {ESTADO_LABELS.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
              <button onClick={() => confirm("¿Borrar este pedido?") && accion(() => api(`/pedidos/${p.id}`, "DELETE"))} style={iconBtn}><Icon name="trash" size={14} /></button>
            </div>
          </Fila>
        ))}
      </div>

      {modal && (
        <Modal title="Nuevo pedido" onClose={() => setModal(false)}>
          <Input label="Cliente" value={form.cliente} onChange={e => setForm({ ...form, cliente: e.target.value })} placeholder="Nombre del cliente" />
          <Input label="WhatsApp (opcional)" inputMode="tel" value={form.telefono} onChange={e => setForm({ ...form, telefono: e.target.value })} placeholder="5493584123456" />
          <Select label="Producto" value={form.producto_id} onChange={e => elegirProducto(e.target.value)}>
            <option value="">Seleccionar...</option>
            {productos.map(p => <option key={p.id} value={p.id}>{p.nombre} ({fmt(p.precio)} · {p.stock} ud.)</option>)}
          </Select>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: "12px" }}>
            <Input label="Cantidad" type="number" min="1" value={form.cantidad} onChange={e => elegirProducto(form.producto_id, e.target.value)} />
            <Input label={promo?.descuento ? `Monto (con ${promo.descuento}% promo)` : "Monto total ($)"} type="number" value={form.monto} onChange={e => setForm({ ...form, monto: e.target.value })} />
          </div>
          <Select label="Canal" value={form.canal} onChange={e => setForm({ ...form, canal: e.target.value })}>
            {["Instagram", "WhatsApp", "Marketplace", "Web", "Presencial"].map(c => <option key={c}>{c}</option>)}
          </Select>
          <Input label="Entrega (opcional)" value={form.entrega} onChange={e => setForm({ ...form, entrega: e.target.value })} placeholder="Envío a ... / retiro" />
          <Input label="Pago (opcional)" value={form.pago} onChange={e => { const pago = e.target.value; const m = montoDe(form.producto_id, form.cantidad, pago); setForm({ ...form, pago, monto: m ?? form.monto }); }} placeholder="Transferencia, efectivo..." />
          <Input label="Fecha" type="date" value={form.fecha} onChange={e => setForm({ ...form, fecha: e.target.value })} />
          <Botones onCancel={() => setModal(false)} onOk={guardar} okLabel="Guardar pedido" disabled={!form.cliente || !form.producto_id || !form.monto} />
        </Modal>
      )}
    </div>
  );
};

// ─── STOCK ─────────────────────────────────────────────────────────────────────
const productoVacio = { nombre: "", categoria: "Cables", precio: "", costo: "", stock: "", alerta: "1", descripcion: "", cuotas_sin_interes: "0", imagen_url: "", activo: true };

// Muestra el margen en vivo y el precio sugerido mientras editás.
const AyudaPrecio = ({ precio, costo, ajustes, onUsar }) => {
  const m = margenProd({ precio, costo });
  const sug = precioSugerido(costo, ajustes);
  if (!m && !sug) return null;
  return (
    <div style={{ background: "rgba(255,255,255,0.04)", borderRadius: "8px", padding: "10px 12px", marginBottom: "14px", fontSize: "13px", color: "#9ca3af", display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
      <span>{m ? <>Ganás <b style={{ color: colorMargen(m.pct, ajustes) }}>{fmt(m.unit)} ({m.pct}%)</b> por unidad</> : "Cargá el precio"}</span>
      {sug && Number(precio) !== sug && <button onClick={() => onUsar(sug)} style={{ ...chipSt(false), background: "#0066FF22", color: "#60a5fa" }}>Usar {fmt(sug)} ({ajustes.margen_objetivo}%)</button>}
    </div>
  );
};

// ─── GALERÍA DE FOTOS DE UN PRODUCTO ──────────────────────────────────────────
// Achica en el celu antes de subir (rápido con datos móviles): 1600 px, JPG.
// Fotos HEIC del iPhone: Chrome en Windows/Android no las puede abrir, así que se convierten a JPG en el navegador
// con heic2any (se descarga solo la primera vez que hace falta).
const esHeic = (f) => /heic|heif/i.test(f.type || "") || /\.(heic|heif)$/i.test(f.name || "");
let heic2anyCarga = null;
function cargarHeic2any() {
  if (window.heic2any) return Promise.resolve(window.heic2any);
  heic2anyCarga = heic2anyCarga || new Promise((ok, ko) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js";
    s.onload = () => (window.heic2any ? ok(window.heic2any) : ko(new Error("No se pudo cargar el conversor de fotos HEIC")));
    s.onerror = () => { heic2anyCarga = null; ko(new Error("No se pudo cargar el conversor de fotos HEIC. Revisá la conexión.")); };
    document.head.appendChild(s);
  });
  return heic2anyCarga;
}
async function aJpgSiHeic(file) {
  if (!esHeic(file)) return file;
  try {
    const conv = await cargarHeic2any();
    const r = await conv({ blob: file, toType: "image/jpeg", quality: 0.9 });
    return Array.isArray(r) ? r[0] : r;
  } catch (e) { throw new Error(`No se pudo convertir ${file.name} (foto HEIC del iPhone): ${e.message || e}`); }
}

async function achicarImagen(original, lado = 1600) {
  const file = await aJpgSiHeic(original);
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ko(new Error(`No se pudo leer ${original.name}. Probá con una foto JPG o PNG.`)); i.src = url; });
    const k = Math.min(1, lado / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL("image/jpeg", 0.85);
  } finally { URL.revokeObjectURL(url); }
}

function Galeria({ producto, fotos, onClose, onCambio }) {
  const [subiendo, setSubiendo] = useState("");
  const [error, setError] = useState("");
  const [ver, setVer] = useState(null);
  const subir = async (e) => {
    const archivos = [...(e.target.files || [])]; e.target.value = "";
    setError("");
    for (let i = 0; i < archivos.length; i++) {
      setSubiendo(`Subiendo ${i + 1} de ${archivos.length}…`);
      try { await api(`/productos/${producto.id}/fotos`, "POST", { imagen: await achicarImagen(archivos[i]) }); }
      catch (err) { setError(err.message); }
    }
    setSubiendo(""); await onCambio();
  };
  const hacer = async (fn) => { setError(""); try { await fn(); await onCambio(); } catch (err) { setError(err.message); } };
  const ordenadas = [...fotos].sort((a, b) => (b.url === producto.imagen_url) - (a.url === producto.imagen_url) || String(b.created_at).localeCompare(String(a.created_at)));
  return (
    <Modal title={`Fotos · ${producto.nombre}`} onClose={onClose} ancho="640px">
      <p style={{ color: "#9ca3af", fontSize: "13px", margin: "0 0 14px", lineHeight: 1.5 }}>
        La <b style={{ color: "#fff" }}>principal</b> se usa en el catálogo, WhatsApp y Marketplace. En /contenido se rota: cada pieza nueva usa la foto menos usada, así el feed no repite.
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: "10px" }}>
        <label style={{ aspectRatio: "1", borderRadius: "12px", border: "1.5px dashed rgba(96,165,250,0.5)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "6px", color: "#60a5fa", fontSize: "13px", fontWeight: 600, cursor: subiendo ? "default" : "pointer", textAlign: "center", padding: "8px" }}>
          <Icon name="plus" size={22} />{subiendo || "Agregar fotos"}
          <input type="file" accept="image/*,.heic,.heif" multiple onChange={subir} disabled={Boolean(subiendo)} style={{ display: "none" }} />
        </label>
        {ordenadas.map(f => {
          const principal = f.url === producto.imagen_url;
          return (
            <div key={f.id} style={{ position: "relative", aspectRatio: "1", borderRadius: "12px", overflow: "hidden", border: principal ? "2px solid #1EB6FF" : "1px solid rgba(255,255,255,0.08)", background: "#0b0f19" }}>
              <img src={f.url} alt="" loading="lazy" onClick={() => setVer(f)} style={{ width: "100%", height: "100%", objectFit: "cover", cursor: "zoom-in", display: "block" }} />
              <div style={{ position: "absolute", top: 6, left: 6, display: "flex", gap: "4px" }}>
                {principal && <Badge color="#1EB6FF">PRINCIPAL</Badge>}
                <span style={{ fontSize: "10px", fontWeight: 700, background: "rgba(0,0,0,0.7)", color: "#d1d5db", padding: "2px 6px", borderRadius: "100px" }}>{f.usos ? `usada ${f.usos}×` : "sin usar"}</span>
              </div>
              <div style={{ position: "absolute", bottom: 6, left: 6, right: 6, display: "flex", gap: "4px", justifyContent: "flex-end" }}>
                {!principal && <button onClick={() => hacer(() => api(`/fotos/${f.id}/principal`, "POST"))} style={{ background: "rgba(0,0,0,0.75)", color: "#fff", border: "none", borderRadius: "8px", padding: "4px 8px", fontSize: "11px", fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>★ Principal</button>}
                {!principal && <button onClick={() => confirm("¿Borrar esta foto?") && hacer(() => api(`/fotos/${f.id}`, "DELETE"))} title="Borrar" style={{ background: "rgba(0,0,0,0.75)", color: "#fca5a5", border: "none", borderRadius: "8px", padding: "4px 7px", cursor: "pointer", display: "flex" }}><Icon name="trash" size={12} /></button>}
              </div>
            </div>
          );
        })}
      </div>
      {fotos.length < 4 && <div style={{ color: "#f59e0b", fontSize: "12px", marginTop: "12px" }}>Tiene {fotos.length} foto{fotos.length === 1 ? "" : "s"}: con 4 o más el feed varía mucho más.</div>}
      {error && <div style={{ color: "#fca5a5", fontSize: "13px", marginTop: "10px" }}>{error}</div>}
      {ver && <Visor items={[{ src: ver.url, nombre: producto.nombre }]} onClose={() => setVer(null)} />}
    </Modal>
  );
}

const Stock = ({ productos, ajustes, accion, filtroInicial, faltaMargen }) => {
  const [modal, setModal] = useState(null); // "producto" | "costos" | "ajustes" | "marketplace"
  const [pubProducto, setPubProducto] = useState(null);
  const [verFoto, setVerFoto] = useState(null);
  const [galeria, setGaleria] = useState(null); // producto con la galería abierta
  const [fotos, setFotos] = useState([]);
  const cargarFotos = useCallback(() => api("/fotos").then(setFotos).catch(() => {}), []);
  useEffect(() => { cargarFotos(); }, [cargarFotos]);
  const cantFotos = useMemo(() => fotos.reduce((m, f) => ({ ...m, [f.producto_id]: (m[f.producto_id] || 0) + 1 }), {}), [fotos]);
  const [editando, setEditando] = useState(null);
  const [form, setForm] = useState(productoVacio);
  const [filtro, setFiltro] = useState(filtroInicial || "todos");
  const [lote, setLote] = useState({});
  const [aj, setAj] = useState(ajustes);
  useEffect(() => { if (filtroInicial) setFiltro(filtroInicial); }, [filtroInicial]);

  const abrir = (p) => {
    setEditando(p ? p.id : null);
    setForm(p ? { ...productoVacio, ...Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v ?? ""])) } : productoVacio);
    setModal("producto");
  };
  const guardar = async () => {
    if (!form.nombre || form.precio === "" || form.stock === "") return;
    const body = { nombre: form.nombre, categoria: form.categoria, precio: form.precio, costo: form.costo, stock: form.stock, alerta: form.alerta, descripcion: form.descripcion, cuotas_sin_interes: form.cuotas_sin_interes || 0, imagen_url: form.imagen_url, activo: form.activo };
    const ok = await accion(() => editando ? api(`/productos/${editando}`, "PATCH", body) : api("/productos", "POST", body));
    if (ok) setModal(null);
  };

  const activos = productos.filter(p => p.activo !== false);
  const conCosto = activos.filter(tieneCosto);
  const aRevisar = activos.filter(p => revisarPrecio(p, ajustes));
  const margenProm = conCosto.length ? Math.round(conCosto.reduce((a, p) => a + margenProd(p).pct, 0) / conCosto.length) : null;
  const visibles = filtro === "revisar" ? aRevisar : filtro === "bajo" ? activos.filter(p => p.stock <= p.alerta) : productos;
  const cats = [...new Set(visibles.map(p => p.categoria || "Otro"))];

  // Carga rápida: arranca con los valores actuales de cada producto activo.
  const abrirLote = () => {
    setLote(Object.fromEntries(activos.map(p => [p.id, { costo: tieneCosto(p) ? String(Number(p.costo)) : "", precio: String(Number(p.precio)) }])));
    setModal("costos");
  };
  const cambiosLote = activos
    .filter(p => lote[p.id] && (String(lote[p.id].costo) !== (tieneCosto(p) ? String(Number(p.costo)) : "") || String(lote[p.id].precio) !== String(Number(p.precio))))
    .map(p => ({ id: p.id, costo: lote[p.id].costo, precio: lote[p.id].precio }));
  const guardarLote = async () => {
    if (!cambiosLote.length) return setModal(null);
    if (await accion(() => api("/productos/lote", "POST", cambiosLote))) setModal(null);
  };
  const guardarAjustes = async () => {
    const ok = await accion(async () => { for (const k of Object.keys(aj)) if (String(aj[k] ?? "") !== String(ajustes[k] ?? "")) await api(`/ajustes/${k}`, "PUT", { valor: aj[k] }); });
    if (ok) setModal(null);
  };

  return (
    <div>
      <Header kicker="Inventario · el bot vende lo que está acá" title="Stock" action={
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <Btn variant="ghost" onClick={() => { setPubProducto(null); setModal("marketplace"); }}><Icon name="megafono" size={16} /> Publicar</Btn>
          <Btn variant="ghost" onClick={abrirLote}><Icon name="finanzas" size={16} /> Costos y precios</Btn>
          <Btn onClick={() => abrir(null)}><Icon name="plus" size={16} /> Producto</Btn>
        </div>} />

      {faltaMargen && <div style={alertaSt("#ef4444")}><div style={{ color: "#fca5a5", fontSize: "13px" }}>Falta correr <b>supabase-margen.sql</b> en Supabase para guardar los costos de cada venta y los ajustes.</div></div>}

      <div style={statsRow}>
        <StatCard label="Productos activos" value={activos.length} sub={`${sum(activos, "stock")} unidades`} icon="stock" />
        <StatCard label="Margen promedio" value={margenProm === null ? "—" : margenProm + "%"} sub={`Objetivo ${ajustes.margen_objetivo}% · ${conCosto.length}/${activos.length} con costo`} accent={margenProm === null ? "#6b7280" : colorMargen(margenProm, ajustes)} icon="trend" />
        <StatCard label="Inventario" value={fmt(activos.reduce((a, p) => a + Number(p.precio) * p.stock, 0))} sub={conCosto.length ? `Te costó ${fmt(conCosto.reduce((a, p) => a + Number(p.costo) * p.stock, 0))}` : "a precio de venta"} accent="#a78bfa" icon="finanzas" />
        <StatCard label="Precios a revisar" value={aRevisar.length} sub={`${activos.filter(p => p.stock <= p.alerta).length} con stock bajo`} accent={aRevisar.length ? "#ef4444" : "#10b981"} icon="warning" />
      </div>

      <div style={{ display: "flex", gap: "8px", marginBottom: "16px", flexWrap: "wrap", alignItems: "center" }}>
        {[["todos", "Todos"], ["revisar", `Revisar precios (${aRevisar.length})`], ["bajo", "Stock bajo"]].map(([k, l]) => (
          <button key={k} onClick={() => setFiltro(k)} style={chipSt(filtro === k)}>{l}</button>
        ))}
        <button onClick={() => { setAj(ajustes); setModal("ajustes"); }} style={{ ...chipSt(false), marginLeft: "auto" }}>⚙️ Margen {ajustes.margen_objetivo}%{promoDe(ajustes) ? " · 🔥 Promo activa" : " · Promo"}</button>
      </div>

      {visibles.length === 0 && <p style={{ color: "#6b7280" }}>{filtro === "revisar" ? "✅ Todos tus precios están bien." : "No hay productos."}</p>}
      {cats.map(cat => {
        const items = visibles.filter(p => (p.categoria || "Otro") === cat);
        return (
          <div key={cat} style={{ marginBottom: "20px" }}>
            <div style={{ ...sectionLabel, marginBottom: "8px" }}>{cat}</div>
            <div style={{ ...card, overflow: "hidden" }}>
              {items.map((p, i) => {
                const m = margenProd(p);
                const rev = revisarPrecio(p, ajustes);
                const dias = diasDesde(p.costo_actualizado);
                const sug = precioSugerido(p.costo, ajustes);
                return (
                  <Fila key={p.id} last={i === items.length - 1}>
                    <div style={{ flex: 1, minWidth: "200px", display: "flex", alignItems: "center", gap: "12px", opacity: p.activo === false ? 0.5 : 1 }}>
                      <button onClick={() => setGaleria(p)} title="Fotos del producto" style={{ width: 52, height: 52, flexShrink: 0, padding: 0, borderRadius: "12px", overflow: "hidden", cursor: "pointer", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", display: "flex", alignItems: "center", justifyContent: "center", color: "#4b5563", position: "relative" }}>
                        {p.imagen_url ? <img src={p.imagen_url} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} onError={e => { e.currentTarget.style.display = "none"; }} /> : <Icon name="plus" size={20} />}
                        {(cantFotos[p.id] || 0) > 0 && <span style={{ position: "absolute", right: 2, bottom: 2, background: "rgba(0,0,0,0.75)", color: "#fff", fontSize: "10px", fontWeight: 800, borderRadius: "6px", padding: "1px 5px" }}>{cantFotos[p.id]}</span>}
                      </button>
                      <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ color: "#fff", fontWeight: 600, fontSize: "14px", display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                        {p.nombre}
                        {p.activo !== false && p.stock <= p.alerta && <Badge color="#f59e0b">BAJO</Badge>}
                        {p.activo === false && <Badge color="#6b7280">OCULTO AL BOT</Badge>}
                        {rev && <Badge color={REVISAR_COLOR[rev]}>{rev === "costo viejo" ? `COSTO DE HACE ${dias} DÍAS` : rev.toUpperCase()}</Badge>}
                        {p.cuotas_sin_interes > 0 && <Badge color="#10b981">{p.cuotas_sin_interes} cuotas</Badge>}
                      </div>
                      <div style={{ color: "#6b7280", fontSize: "12px", marginTop: "3px" }}>
                        {fmt(p.precio)}
                        {pctEfectivo(p, ajustes) > 0 && <span style={{ color: "#34d399" }}> · 💵 {fmt(precioEfectivoDe(p.precio, p, ajustes))} efectivo ({pctEfectivo(p, ajustes)}%)</span>}
                        {m ? <> · costo {fmt(p.costo)} · <span style={{ color: colorMargen(m.pct, ajustes), fontWeight: 700 }}>ganás {fmt(m.unit)} ({m.pct}%)</span></> : " · sin costo"}
                        {rev === "margen bajo" && sug && <> · <span style={{ color: "#60a5fa" }}>sugerido {fmt(sug)}</span></>}
                      </div>
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                        <button onClick={() => accion(() => api(`/productos/${p.id}/stock`, "POST", { delta: -1 }))} style={stockBtn}>−</button>
                        <span style={{ color: p.stock <= p.alerta ? "#f59e0b" : "#fff", fontWeight: 800, fontSize: "16px", minWidth: "28px", textAlign: "center" }}>{p.stock}</span>
                        <button onClick={() => accion(() => api(`/productos/${p.id}/stock`, "POST", { delta: 1 }))} style={stockBtn}>+</button>
                      </div>
                      {p.imagen_url && p.activo !== false && <button onClick={() => { setPubProducto(p.id); setModal("marketplace"); }} title="Publicación de Marketplace" style={iconBtn}><Icon name="megafono" size={14} /></button>}
                      <button onClick={() => abrir(p)} style={iconBtn}><Icon name="edit" size={14} /></button>
                      <button onClick={() => confirm(`¿Borrar ${p.nombre}? Si solo no lo vendés más, mejor editalo y ocultalo.`) && accion(() => api(`/productos/${p.id}`, "DELETE"))} style={iconBtn}><Icon name="trash" size={14} /></button>
                    </div>
                  </Fila>
                );
              })}
            </div>
          </div>
        );
      })}

      {verFoto && <Visor items={[{ src: verFoto.imagen_url, nombre: verFoto.nombre }]} onClose={() => setVerFoto(null)} />}
      {galeria && <Galeria producto={productos.find(x => x.id === galeria.id) || galeria} fotos={fotos.filter(f => f.producto_id === galeria.id)} onClose={() => setGaleria(null)} onCambio={async () => { await cargarFotos(); await accion(async () => {}); }} />}

      {modal === "producto" && (
        <Modal title={editando ? "Editar producto" : "Nuevo producto"} onClose={() => setModal(null)}>
          <Input label="Nombre (así lo nombra el bot)" value={form.nombre} onChange={e => setForm({ ...form, nombre: e.target.value })} placeholder="Ej: Cable USB-C 2m" />
          <Select label="Categoría" value={form.categoria} onChange={e => setForm({ ...form, categoria: e.target.value })}>
            {[...new Set([...CATS_PRODUCTO, form.categoria])].map(c => <option key={c}>{c}</option>)}
          </Select>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <Input label="Costo ($)" type="number" inputMode="numeric" value={form.costo} onChange={e => setForm({ ...form, costo: e.target.value })} placeholder="Lo que te sale" />
            <Input label="Precio venta ($)" type="number" inputMode="numeric" value={form.precio} onChange={e => setForm({ ...form, precio: e.target.value })} placeholder="0" />
          </div>
          <AyudaPrecio precio={form.precio} costo={form.costo} ajustes={ajustes} onUsar={(v) => setForm({ ...form, precio: String(v) })} />
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <Input label="Stock" type="number" value={form.stock} onChange={e => setForm({ ...form, stock: e.target.value })} placeholder="0" />
            <Input label="Alerta (mín.)" type="number" value={form.alerta} onChange={e => setForm({ ...form, alerta: e.target.value })} placeholder="1" />
          </div>
          <Input label="Detalle para el bot" value={form.descripcion} onChange={e => setForm({ ...form, descripcion: e.target.value })} placeholder="Bluetooth 5.3, 30 hs, negro y blanco" />
          <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: "12px" }}>
            <Input label="Cuotas s/int." type="number" value={form.cuotas_sin_interes} onChange={e => setForm({ ...form, cuotas_sin_interes: e.target.value })} />
            <Input label="URL de foto (opcional)" value={form.imagen_url} onChange={e => setForm({ ...form, imagen_url: e.target.value })} placeholder="https://..." />
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: "8px", color: "#9ca3af", fontSize: "14px", marginBottom: "14px" }}>
            <input type="checkbox" checked={form.activo !== false} onChange={e => setForm({ ...form, activo: e.target.checked })} /> El bot lo puede vender
          </label>
          <Botones onCancel={() => setModal(null)} onOk={guardar} okLabel={editando ? "Guardar cambios" : "Agregar producto"} disabled={!form.nombre || form.precio === "" || form.stock === ""} />
        </Modal>
      )}

      {modal === "costos" && (
        <Modal title="Costos y precios" onClose={() => setModal(null)} ancho="640px">
          <p style={{ color: "#9ca3af", fontSize: "13px", margin: "-8px 0 14px" }}>Cargá lo que te sale cada producto (en pesos). Cuando tu proveedor aumente, actualizalo acá: el sistema te avisa qué precios quedaron atrasados.</p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 92px 92px", gap: "8px", ...sectionLabel, marginBottom: "6px" }}><span>Producto</span><span>Costo</span><span>Precio</span></div>
          <div style={{ maxHeight: "52vh", overflowY: "auto", marginBottom: "12px" }}>
            {activos.map(p => {
              const f = lote[p.id] || { costo: "", precio: "" };
              const m = margenProd({ precio: f.precio, costo: f.costo === "" ? null : f.costo });
              const sug = precioSugerido(f.costo, ajustes);
              const set = (k, v) => setLote({ ...lote, [p.id]: { ...f, [k]: v } });
              return (
                <div key={p.id} style={{ display: "grid", gridTemplateColumns: "1fr 92px 92px", gap: "8px", alignItems: "center", padding: "6px 0", borderBottom: "1px solid rgba(255,255,255,0.07)" }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ color: "#fff", fontSize: "13px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.nombre}</div>
                    <div style={{ fontSize: "11px", color: "#6b7280" }}>
                      {m ? <span style={{ color: colorMargen(m.pct, ajustes) }}>{m.pct}% · {fmt(m.unit)}</span> : "—"}
                      {sug && Number(f.precio) < sug && <button onClick={() => set("precio", String(sug))} style={{ background: "none", border: "none", color: "#60a5fa", fontSize: "11px", cursor: "pointer", padding: "0 0 0 6px", fontFamily: "inherit" }}>usar {fmt(sug)}</button>}
                    </div>
                  </div>
                  <input type="number" inputMode="numeric" value={f.costo} onChange={e => set("costo", e.target.value)} placeholder="—" style={{ ...fieldSt, padding: "8px", fontSize: "14px" }} />
                  <input type="number" inputMode="numeric" value={f.precio} onChange={e => set("precio", e.target.value)} style={{ ...fieldSt, padding: "8px", fontSize: "14px" }} />
                </div>
              );
            })}
          </div>
          <Botones onCancel={() => setModal(null)} onOk={guardarLote} okLabel={cambiosLote.length ? `Guardar ${cambiosLote.length} cambio${cambiosLote.length > 1 ? "s" : ""}` : "Listo"} />
        </Modal>
      )}

      {modal === "marketplace" && <Publicar productos={productos} inicial={pubProducto} ajustes={ajustes} onClose={() => setModal(null)} />}

      {modal === "ajustes" && (
        <Modal title="Margen y promo" onClose={() => setModal(null)}>
          <Input label="Margen objetivo (% sobre el precio de venta)" type="number" value={aj.margen_objetivo} onChange={e => setAj({ ...aj, margen_objetivo: e.target.value })} />
          <p style={{ color: "#6b7280", fontSize: "12px", margin: "-8px 0 14px" }}>Ej: 40% → si te sale {fmt(10000)}, el precio sugerido es {fmt(precioSugerido(10000, aj) || 0)}. Por debajo de este margen el producto aparece en "Revisar precios".</p>
          <Input label="Avisar si el costo no se actualiza en (días)" type="number" value={aj.dias_costo_viejo} onChange={e => setAj({ ...aj, dias_costo_viejo: e.target.value })} />
          <Input label="Redondear precio sugerido a ($)" type="number" value={aj.redondeo_precio} onChange={e => setAj({ ...aj, redondeo_precio: e.target.value })} />
          <div style={{ ...sectionLabel, margin: "20px 0 10px", color: "#60a5fa" }}>🔥 Promo (el bot la aplica sola)</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <Input label="Descuento (%)" type="number" value={aj.promo_descuento} onChange={e => setAj({ ...aj, promo_descuento: e.target.value })} placeholder="0 = sin descuento" />
            <Input label="Vale hasta (inclusive)" type="date" value={aj.promo_hasta || ""} onChange={e => setAj({ ...aj, promo_hasta: e.target.value })} />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <Select label="Regalo" value={aj.promo_regalo_id || 0} onChange={e => setAj({ ...aj, promo_regalo_id: e.target.value })}>
              <option value={0}>Sin regalo</option>
              {productos.filter(p => p.activo !== false).map(p => <option key={p.id} value={p.id}>{p.nombre} ({p.stock} ud.)</option>)}
            </Select>
            <Select label="Con la compra de" value={aj.promo_regalo_categoria || "Wearables"} onChange={e => setAj({ ...aj, promo_regalo_categoria: e.target.value })}>
              {CATS_PRODUCTO.map(c => <option key={c}>{c}</option>)}
            </Select>
          </div>
          <p style={{ color: "#6b7280", fontSize: "12px", margin: "-6px 0 14px" }}>Para terminar la promo antes, poné descuento 0 y "Sin regalo", o una fecha pasada.</p>
          <Botones onCancel={() => setModal(null)} onOk={guardarAjustes} okLabel="Guardar" />
        </Modal>
      )}
    </div>
  );
};
const stockBtn = { width: 30, height: 30, background: "rgba(255,255,255,0.07)", border: "none", borderRadius: "6px", color: "#fff", cursor: "pointer", fontSize: "16px", display: "flex", alignItems: "center", justifyContent: "center" };

// ─── MARKETPLACE ───────────────────────────────────────────────────────────────
// Publicaciones listas para copiar y pegar en Facebook Marketplace (imagen + título + descripción).
const Publicar = ({ productos, inicial, onClose, ajustes }) => {
  const [vista, setVista] = useState(inicial ? "marketplace" : "instagram");
  return (
    <Modal title="Publicar" onClose={onClose} ancho="680px">
      <div style={{ display: "flex", gap: "8px", margin: "-6px 0 14px" }}>
        <button onClick={() => setVista("instagram")} style={chipSt(vista === "instagram")}>Instagram</button>
        <button onClick={() => setVista("marketplace")} style={chipSt(vista === "marketplace")}>Marketplace</button>
      </div>
      {vista === "instagram" ? <Instagram ajustes={ajustes} /> : <Marketplace productos={productos} inicial={inicial} />}
    </Modal>
  );
};

const Marketplace = ({ productos, inicial }) => {
  const [pubs, setPubs] = useState(null);
  const [error, setError] = useState("");
  const [generando, setGenerando] = useState(null);
  const [sel, setSel] = useState(inicial ? String(inicial) : "");
  const [copiado, setCopiado] = useState("");
  const [visor, setVisor] = useState(null);
  const conFoto = productos.filter(p => p.activo !== false && p.imagen_url);

  const cargar = useCallback(async () => {
    try { setPubs(await api("/publicaciones")); } catch (e) { setError(e.message); setPubs([]); }
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  const generar = async (id) => {
    setGenerando(String(id)); setError("");
    try { await api("/publicaciones", "POST", { producto_id: id }); await cargar(); }
    catch (e) { setError(e.message); }
    finally { setGenerando(null); }
  };
  const copiar = async (clave, texto) => {
    try { await navigator.clipboard.writeText(texto); } catch {
      const t = document.createElement("textarea"); t.value = texto; document.body.appendChild(t); t.select(); try { document.execCommand("copy"); } catch {} t.remove();
    }
    setCopiado(clave); setTimeout(() => setCopiado(""), 1500);
  };
  const precioActual = (pub) => productos.find(p => p.id === pub.producto_id)?.precio;
  const yaTiene = (id) => (pubs || []).some(x => String(x.producto_id) === String(id));

  return (
    <div>
      <p style={{ color: "#9ca3af", fontSize: "13px", margin: "0 0 14px" }}>Generá la publicación con la foto del producto. Después, desde el celu: tocá "Guardar imagen" (se abre Compartir → Guardar imagen), copiá título y descripción, y pegalos en Marketplace.</p>
      <div style={{ display: "flex", gap: "8px", marginBottom: "12px", flexWrap: "wrap" }}>
        <select value={sel} onChange={e => setSel(e.target.value)} style={{ ...fieldSt, flex: 1, minWidth: "200px" }}>
          <option value="">Elegí un producto…</option>
          {conFoto.map(p => <option key={p.id} value={p.id}>{yaTiene(p.id) ? "✓ " : ""}{p.nombre} · {fmt(p.precio)}</option>)}
        </select>
        <Btn onClick={() => sel && generar(sel)} disabled={!sel || Boolean(generando)}>{generando ? "Generando… (~20 s)" : yaTiene(sel) ? "Regenerar" : "Generar"}</Btn>
      </div>
      {error && <div style={{ color: "#fca5a5", fontSize: "13px", marginBottom: "12px" }}>{error}</div>}
      {pubs === null ? <p style={{ color: "#6b7280" }}>Cargando…</p> : pubs.length === 0 ? <p style={{ color: "#6b7280", fontSize: "14px" }}>Todavía no generaste publicaciones.</p> :
        <div style={{ maxHeight: "60vh", overflowY: "auto" }}>
          {pubs.map(pub => {
            const cambio = precioActual(pub) !== undefined && Number(precioActual(pub)) !== Number(pub.precio);
            return (
              <div key={pub.id} style={{ borderTop: "1px solid rgba(255,255,255,0.07)", padding: "14px 0" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginBottom: "8px", flexWrap: "wrap" }}>
                  <span style={{ color: "#fff", fontWeight: 700, fontSize: "14px" }}>{pub.producto} {cambio && <Badge color="#f59e0b">EL PRECIO CAMBIÓ · REGENERÁ</Badge>}</span>
                  <span style={{ display: "flex", gap: "4px" }}>
                    <button onClick={() => generar(pub.producto_id)} disabled={Boolean(generando)} title="Regenerar" style={iconBtn}><Icon name="refresh" size={14} /></button>
                    <button onClick={async () => { if (confirm("¿Borrar esta publicación?")) { await api(`/publicaciones/${pub.id}`, "DELETE").catch(e => setError(e.message)); cargar(); } }} title="Borrar" style={iconBtn}><Icon name="trash" size={14} /></button>
                  </span>
                </div>
                <img src={pub.imagen} alt={pub.titulo} onClick={() => setVisor([{ src: pub.imagen, nombre: pub.producto }])} style={{ width: "100%", maxWidth: "360px", borderRadius: "10px", display: "block", marginBottom: "10px", cursor: "zoom-in" }} />
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "10px" }}>
                  <button onClick={() => guardarImagenes([{ src: pub.imagen, nombre: pub.producto }], setVisor)} style={{ ...chipSt(true), display: "inline-flex", alignItems: "center", gap: "4px" }}><Icon name="download" size={12} /> Guardar imagen</button>
                  <button onClick={() => copiar("t" + pub.id, pub.titulo)} style={chipSt(false)}>{copiado === "t" + pub.id ? "✓ Copiado" : "Copiar título"}</button>
                  <button onClick={() => copiar("d" + pub.id, pub.descripcion)} style={chipSt(false)}>{copiado === "d" + pub.id ? "✓ Copiada" : "Copiar descripción"}</button>
                </div>
                <div style={{ color: "#fff", fontSize: "14px", fontWeight: 600, marginBottom: "4px" }}>{pub.titulo}</div>
                <div style={{ color: "#9ca3af", fontSize: "13px", whiteSpace: "pre-wrap", background: "rgba(255,255,255,0.04)", borderRadius: "8px", padding: "10px", maxHeight: "140px", overflowY: "auto" }}>{pub.descripcion}</div>
              </div>
            );
          })}
        </div>}
      {visor && <Visor items={visor} onClose={() => setVisor(null)} />}
    </div>
  );
};

// ─── GUARDAR IMÁGENES ──────────────────────────────────────────────────────────
// En el celu, los navegadores bloquean las descargas de imágenes generadas (sobre todo con la app instalada).
// Por eso en el celu se abre el menú Compartir del teléfono ("Guardar imagen" / "Guardar en Fotos").
// En la compu se descarga normal. Si nada de eso funciona, se abre la imagen grande para guardarla a mano.
const nombreArchivo = (n, mime) => (n || "imagen").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + (/png/.test(mime) ? ".png" : ".jpg");
// Convierte la imagen (data URL) en archivo sin esperar nada: el teléfono exige que Compartir salga "al toque" del tap.
function aArchivo(src, nombre) {
  const [cab, datos] = String(src).split(",");
  const mime = (cab.match(/data:([^;]+)/) || [])[1] || "image/jpeg";
  const bin = atob(datos || "");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], nombreArchivo(nombre, mime), { type: mime });
}
const esCelu = () => typeof window !== "undefined" && (window.matchMedia?.("(pointer: coarse)").matches || /android|iphone|ipad|ipod/i.test(navigator.userAgent));

// items: [{ src, nombre }]. Devuelve "compartido" | "descargado" | "cancelado" | "visor".
async function guardarImagenes(items, abrirVisor) {
  let archivos;
  try { archivos = items.map(i => aArchivo(i.src, i.nombre)); } catch { abrirVisor?.(items); return "visor"; }
  if (esCelu() && navigator.canShare?.({ files: archivos })) {
    try { await navigator.share({ files: archivos }); return "compartido"; }
    catch (e) { if (e?.name === "AbortError") return "cancelado"; }
  }
  if (!esCelu()) {
    for (const f of archivos) {
      const url = URL.createObjectURL(f);
      const a = document.createElement("a"); a.href = url; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      await new Promise(r => setTimeout(r, 350));
    }
    return "descargado";
  }
  abrirVisor?.(items);
  return "visor";
}

// Imagen a pantalla completa: en el celu se guarda manteniéndola apretada.
const Visor = ({ items, onClose }) => {
  const [i, setI] = useState(0);
  if (!items?.length) return null;
  const it = items[Math.min(i, items.length - 1)];
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.94)", zIndex: 3000, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "16px", gap: "12px" }}>
      <div style={{ color: "#fff", fontSize: "14px", fontWeight: 700, textAlign: "center" }}>Mantené apretada la imagen y elegí <span style={{ color: "#60a5fa" }}>"Guardar imagen"</span> o <span style={{ color: "#60a5fa" }}>"Agregar a Fotos"</span></div>
      <img src={it.src} alt={it.nombre} onClick={e => e.stopPropagation()} style={{ maxWidth: "100%", maxHeight: "72vh", borderRadius: "10px", WebkitTouchCallout: "default", userSelect: "auto" }} />
      <div onClick={e => e.stopPropagation()} style={{ display: "flex", gap: "10px", alignItems: "center" }}>
        {items.length > 1 && <button onClick={() => setI(Math.max(0, i - 1))} disabled={i === 0} style={chipSt(false)}>‹ Anterior</button>}
        {items.length > 1 && <span style={{ color: "#9ca3af", fontSize: "13px" }}>{i + 1} de {items.length}</span>}
        {items.length > 1 && <button onClick={() => setI(Math.min(items.length - 1, i + 1))} disabled={i === items.length - 1} style={chipSt(false)}>Siguiente ›</button>}
      </div>
      <button onClick={onClose} style={chipSt(true)}>Cerrar</button>
    </div>
  );
};

// ─── INSTAGRAM ─────────────────────────────────────────────────────────────────
// Pack de regreso: 3 historias + carrusel + caption, armado con las fotos reales y la promo vigente.
const Instagram = ({ ajustes }) => {
  const [piezas, setPiezas] = useState(null);
  const [error, setError] = useState("");
  const [generando, setGenerando] = useState(false);
  const [copiado, setCopiado] = useState(false);
  const [visor, setVisor] = useState(null);
  const promo = promoDe(ajustes);

  const cargar = useCallback(async () => {
    try { setPiezas(await api("/instagram?grupo=regreso")); } catch (e) { setError(e.message); setPiezas([]); }
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  const generar = async () => {
    setGenerando(true); setError("");
    try { await api("/instagram", "POST", { grupo: "regreso" }); await cargar(); }
    catch (e) { setError(e.message); }
    finally { setGenerando(false); }
  };
  const items = (lista) => lista.map(p => ({ src: p.imagen, nombre: p.nombre }));
  const descargar = (p) => guardarImagenes(items([p]), setVisor);
  const descargarTodo = (lista) => guardarImagenes(items(lista), setVisor);
  const historias = (piezas || []).filter(p => p.formato === "historia");
  const carrusel = (piezas || []).filter(p => p.formato === "carrusel");
  const cap = (piezas || []).find(p => p.formato === "caption");
  const copiar = async () => {
    try { await navigator.clipboard.writeText(cap.texto); } catch { const t = document.createElement("textarea"); t.value = cap.texto; document.body.appendChild(t); t.select(); try { document.execCommand("copy"); } catch {} t.remove(); }
    setCopiado(true); setTimeout(() => setCopiado(false), 1500);
  };
  const miniatura = (p, alto) => (
    <div key={p.id} style={{ textAlign: "center" }}>
      <img src={p.imagen} alt={p.nombre} onClick={() => setVisor(items([p]))} style={{ height: alto, borderRadius: "8px", display: "block", marginBottom: "6px", cursor: "zoom-in" }} />
      <button onClick={() => descargar(p)} style={{ ...chipSt(false), padding: "4px 10px", fontSize: "11px" }}>Guardar</button>
    </div>
  );

  return (
    <div>
      {!promo && <div style={{ ...alertaSt("#f59e0b"), marginBottom: "12px" }}><div style={{ color: "#fcd34d", fontSize: "13px" }}>Primero activá la promo en Stock → ⚙️ (descuento, fecha y regalo). El contenido toma esos datos.</div></div>}
      <div style={{ display: "flex", gap: "8px", marginBottom: "12px", flexWrap: "wrap", alignItems: "center" }}>
        <Btn onClick={generar} disabled={generando || !promo}>{generando ? "Armando… (~15 s)" : piezas?.length ? "Regenerar con precios actuales" : "Generar contenido de regreso"}</Btn>
        {piezas?.length > 0 && <span style={{ color: "#6b7280", fontSize: "12px" }}>Generado el {fmtDate(piezas[0].created_at)}</span>}
      </div>
      {error && <div style={{ color: "#fca5a5", fontSize: "13px", marginBottom: "12px" }}>{error}</div>}
      {piezas === null ? <p style={{ color: "#6b7280" }}>Cargando…</p> : piezas.length === 0 ? <p style={{ color: "#6b7280", fontSize: "14px" }}>Todavía no generaste el contenido.</p> : (
        <div style={{ maxHeight: "62vh", overflowY: "auto" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "4px 0 8px" }}>
            <span style={sectionLabel}>Historias · subilas en orden</span>
            <button onClick={() => descargarTodo(historias)} style={chipSt(true)}>Guardar las {historias.length}</button>
          </div>
          <div style={{ display: "flex", gap: "10px", overflowX: "auto", paddingBottom: "6px" }}>{historias.map(p => miniatura(p, "240px"))}</div>
          <p style={{ color: "#6b7280", fontSize: "12px", margin: "6px 0 16px" }}>En la historia 3 agregá el sticker <b>Enlace</b> con tu link de WhatsApp (wa.me/5493585178319).</p>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "4px 0 8px" }}>
            <span style={sectionLabel}>Carrusel · {carrusel.length} fotos en este orden</span>
            <button onClick={() => descargarTodo(carrusel)} style={chipSt(true)}>Guardar las {carrusel.length}</button>
          </div>
          <div style={{ display: "flex", gap: "10px", overflowX: "auto", paddingBottom: "6px", marginBottom: "16px" }}>{carrusel.map(p => miniatura(p, "200px"))}</div>

          {cap && <>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "4px 0 8px" }}>
              <span style={sectionLabel}>Caption del carrusel</span>
              <button onClick={copiar} style={chipSt(true)}>{copiado ? "✓ Copiado" : "Copiar caption"}</button>
            </div>
            <div style={{ color: "#d1d5db", fontSize: "13px", whiteSpace: "pre-wrap", background: "rgba(255,255,255,0.04)", borderRadius: "8px", padding: "12px" }}>{cap.texto}</div>
          </>}
        </div>
      )}
      {visor && <Visor items={visor} onClose={() => setVisor(null)} />}
    </div>
  );
};

// ─── FINANZAS ──────────────────────────────────────────────────────────────────
const Finanzas = ({ pedidos, gastos, accion }) => {
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState({ descripcion: "", monto: "", categoria: "Stock", fecha: today() });
  const ini = inicioMes();

  const delMes = validos(pedidos).filter(p => p.fecha >= ini);
  const gastosMesLista = gastos.filter(g => g.fecha >= ini);
  const m = margenReal(delMes, gastosMesLista);
  const historico = margenReal(validos(pedidos), gastos);
  const conCostoMes = delMes.filter(tieneCosto);
  const gastosMes = sum(gastosMesLista);
  const comprasMes = sum(gastosMesLista.filter(g => g.categoria === "Stock"));
  const catGastos = gastosMesLista.reduce((acc, g) => { acc[g.categoria] = (acc[g.categoria] || 0) + Number(g.monto); return acc; }, {});

  // Ganancia por producto en el mes (solo ventas con costo).
  const porProducto = Object.values(delMes.filter(p => tieneCosto(p)).reduce((acc, p) => {
    const k = p.producto_id || p.producto;
    acc[k] = acc[k] || { nombre: p.producto, unidades: 0, ventas: 0, ganancia: 0 };
    acc[k].unidades += Number(p.cantidad) || 1; acc[k].ventas += Number(p.monto); acc[k].ganancia += Number(p.monto) - Number(p.costo);
    return acc;
  }, {})).sort((a, b) => b.ganancia - a.ganancia);

  const guardar = async () => {
    if (!form.descripcion || !form.monto) return;
    const ok = await accion(() => api("/gastos", "POST", form));
    if (ok) { setModal(false); setForm({ descripcion: "", monto: "", categoria: "Stock", fecha: today() }); }
  };

  const linea = (label, valor, color, signo = "") => (
    <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid rgba(255,255,255,0.07)", fontSize: "14px" }}>
      <span style={{ color: "#9ca3af" }}>{label}</span><span style={{ color, fontWeight: 700, whiteSpace: "nowrap" }}>{signo}{fmt(valor)}</span>
    </div>
  );

  return (
    <div>
      <Header kicker="Caja y movimientos" title="Finanzas" action={<Btn onClick={() => setModal(true)}><Icon name="plus" size={16} /> Registrar gasto</Btn>} />
      <div style={statsRow}>
        <StatCard label={`Ganancia real ${mesCorto()}`} value={fmt(m.ganancia)} sub={`Margen ${pctDe(m.ganancia, m.ventas)}`} accent={m.ganancia >= 0 ? "#0066FF" : "#ef4444"} />
        <StatCard label="Ventas del mes" value={fmt(m.ventas)} sub={`${delMes.length} pedidos`} accent="#10b981" />
        <StatCard label="Margen bruto" value={pctDe(sum(conCostoMes) - m.costoVendido, sum(conCostoMes))} sub={m.sinCosto ? `De ${conCostoMes.length} ventas con costo` : "Antes de gastos"} accent="#a78bfa" icon="trend" />
        <StatCard label="Ganancia histórica" value={fmt(historico.ganancia)} sub={`Ventas ${fmt(historico.ventas)}`} accent={historico.ganancia >= 0 ? "#a78bfa" : "#ef4444"} icon="finanzas" />
      </div>

      <div style={{ ...card, padding: "18px", marginBottom: "20px" }}>
        <div style={{ ...sectionLabel, marginBottom: "6px" }}>Cómo se calcula la ganancia de {mesCorto()}</div>
        {linea("Ventas", m.ventas, "#10b981")}
        {linea("Costo de lo vendido", m.costoVendido, "#ef4444", "−")}
        {linea("Gastos operativos (marketing, envíos, etc.)", m.gastosOperativos, "#ef4444", "−")}
        <div style={{ display: "flex", justifyContent: "space-between", padding: "10px 0 0", fontSize: "15px" }}>
          <span style={{ color: "#fff", fontWeight: 700 }}>Ganancia real</span><span style={{ color: m.ganancia >= 0 ? "#60a5fa" : "#ef4444", fontWeight: 800 }}>{fmt(m.ganancia)}</span>
        </div>
        {m.sinCosto > 0 && <div style={{ color: "#f59e0b", fontSize: "12px", marginTop: "10px" }}>⚠️ {m.sinCosto} venta{m.sinCosto > 1 ? "s" : ""} sin costo cargado: la ganancia real es menor. Cargá los costos en Stock → Costos y precios.</div>}
        {comprasMes > 0 && <div style={{ color: "#6b7280", fontSize: "12px", marginTop: "8px" }}>Compras de mercadería del mes ({fmt(comprasMes)}) no se restan acá: esa plata está en el costo de cada venta. Sí salen de tu caja.</div>}
      </div>

      {porProducto.length > 0 && (
        <div style={{ ...card, padding: "18px", marginBottom: "20px" }}>
          <div style={{ ...sectionLabel, marginBottom: "10px" }}>Qué te dejó más plata en {mesCorto()}</div>
          {porProducto.slice(0, 8).map(p => (
            <div key={p.nombre} style={{ display: "flex", justifyContent: "space-between", gap: "10px", padding: "7px 0", borderBottom: "1px solid rgba(255,255,255,0.07)", fontSize: "13px" }}>
              <span style={{ color: "#d1d5db" }}>{p.nombre} <span style={{ color: "#6b7280" }}>· {p.unidades} ud.</span></span>
              <span style={{ color: "#10b981", fontWeight: 700, whiteSpace: "nowrap" }}>{fmt(p.ganancia)} <span style={{ color: "#6b7280", fontWeight: 400 }}>({pctDe(p.ganancia, p.ventas)})</span></span>
            </div>
          ))}
        </div>
      )}

      {gastosMes > 0 && (
        <div style={{ ...card, padding: "18px", marginBottom: "20px" }}>
          <div style={{ ...sectionLabel, marginBottom: "14px" }}>Gastos de {mesCorto()} por categoría</div>
          {Object.entries(catGastos).sort((a, b) => b[1] - a[1]).map(([cat, total]) => {
            const pct = Math.round((total / gastosMes) * 100);
            return (
              <div key={cat} style={{ marginBottom: "12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "4px" }}>
                  <span style={{ color: "#9ca3af", fontSize: "13px" }}>{cat}{cat === "Stock" ? " (compras)" : ""}</span>
                  <span style={{ color: "#fff", fontSize: "13px", fontWeight: 700 }}>{fmt(total)} <span style={{ color: "#6b7280" }}>({pct}%)</span></span>
                </div>
                <div style={{ height: "4px", background: "rgba(255,255,255,0.07)", borderRadius: "100px" }}>
                  <div style={{ height: "100%", width: `${pct}%`, background: "#0066FF", borderRadius: "100px" }} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div style={{ ...card, overflow: "hidden" }}>
        <div style={{ padding: "14px 18px", borderBottom: "1px solid rgba(255,255,255,0.07)" }}>
          <span style={sectionLabel}>Gastos registrados</span>
          <div style={{ color: "#6b7280", fontSize: "12px", marginTop: "4px" }}>Tip: desde tu WhatsApp mandale al bot "gasto 15000 marketing Meta Ads"</div>
        </div>
        {gastos.length === 0 ? <p style={{ color: "#6b7280", fontSize: "14px", padding: "20px", margin: 0 }}>Sin gastos registrados.</p> :
          gastos.map((g, i) => (
            <Fila key={g.id} last={i === gastos.length - 1}>
              <div>
                <div style={{ color: "#fff", fontWeight: 600, fontSize: "14px" }}>{g.descripcion} {g.origen === "whatsapp" && <Badge color="#10b981">WhatsApp</Badge>}</div>
                <div style={{ color: "#6b7280", fontSize: "12px", marginTop: "2px" }}>{g.categoria} · {fmtDate(g.fecha)}</div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                <span style={{ color: "#ef4444", fontWeight: 700, fontSize: "14px" }}>−{fmt(g.monto)}</span>
                <button onClick={() => confirm("¿Borrar este gasto?") && accion(() => api(`/gastos/${g.id}`, "DELETE"))} style={iconBtn}><Icon name="trash" size={14} /></button>
              </div>
            </Fila>
          ))}
      </div>

      {modal && (
        <Modal title="Registrar gasto" onClose={() => setModal(false)}>
          <Input label="Descripción" value={form.descripcion} onChange={e => setForm({ ...form, descripcion: e.target.value })} placeholder="Ej: Publicidad Meta Ads" />
          <Input label="Monto ($)" type="number" value={form.monto} onChange={e => setForm({ ...form, monto: e.target.value })} placeholder="0" />
          <Select label="Categoría" value={form.categoria} onChange={e => setForm({ ...form, categoria: e.target.value })}>
            {CATS_GASTO.map(c => <option key={c} value={c}>{c === "Stock" ? "Stock (compra de mercadería)" : c}</option>)}
          </Select>
          <Input label="Fecha" type="date" value={form.fecha} onChange={e => setForm({ ...form, fecha: e.target.value })} />
          <Botones onCancel={() => setModal(false)} onOk={guardar} okLabel="Guardar gasto" disabled={!form.descripcion || !form.monto} />
        </Modal>
      )}
    </div>
  );
};

// ─── CLIENTES ──────────────────────────────────────────────────────────────────
// ─── PERFIL DE WHATSAPP DEL BOT (foto, info, descripción, dirección, web) ─────
async function apiWa(ruta, metodo = "GET", body) {
  const r = await fetch("/api/whatsapp" + ruta, { method: metodo, headers: { "Content-Type": "application/json", "x-panel-key": getClave() }, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}
const RUBRO_TXT = { RETAIL: "Tienda", OTHER: "Otro", PROF_SERVICES: "Servicios profesionales", ENTERTAIN: "Entretenimiento", EDU: "Educación", APPAREL: "Ropa", BEAUTY: "Belleza", AUTO: "Autos" };

// Catálogo de Meta dentro de WhatsApp: el ícono de tienda en el perfil y el carrito.
function CatalogoWhatsApp() {
  const [d, setD] = useState(null);
  const [waba, setWaba] = useState(() => { try { return localStorage.getItem("wabaId") || ""; } catch { return ""; } });
  const [ocupado, setOcupado] = useState(false);
  const [msg, setMsg] = useState({ ok: "", error: "" });
  const [copiado, setCopiado] = useState(false);
  const cargar = useCallback(async (w) => { try { setD(await apiWa(`/catalogo?wabaId=${encodeURIComponent(w || "")}`)); } catch (e) { setMsg({ ok: "", error: e.message }); } }, []);
  useEffect(() => { cargar(waba); }, [cargar]); // eslint-disable-line
  const guardarWaba = (v) => { setWaba(v); try { localStorage.setItem("wabaId", v); } catch {} };
  const conectar = async (visible = true) => {
    setOcupado(true); setMsg({ ok: "", error: "" });
    try { const r = await apiWa("/catalogo", "POST", { wabaId: waba, catalogId: d?.catalogId, visible }); setD(x => ({ ...x, ...r })); setMsg({ ok: r.pasos.map(t => "✓ " + t).join("\n"), error: "" }); }
    catch (e) { setMsg({ ok: "", error: e.message }); } finally { setOcupado(false); }
  };
  if (!d) return null;
  const conectado = d.catalogos ? d.catalogos.some(c => String(c.id) === String(d.catalogId)) : null;
  const activo = d.visible && d.carrito;
  return (
    <div style={{ marginTop: "18px", paddingTop: "16px", borderTop: "1px solid rgba(255,255,255,0.07)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
        <div>
          <div style={{ color: "#fff", fontWeight: 700, fontSize: "14px" }}>🛍️ Catálogo en WhatsApp</div>
          <div style={{ color: "#6b7280", fontSize: "12px", marginTop: "2px" }}>Ícono de tienda en el perfil y el chat: el cliente elige productos, arma el carrito y el bot cierra la venta.</div>
        </div>
        <Badge color={activo ? "#10b981" : "#f59e0b"}>{activo ? "visible" : "no visible"}</Badge>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "10px", marginTop: "12px" }}>
        <div>
          <label style={labelSt}>ID de la cuenta de WhatsApp</label>
          <input value={waba} onChange={e => guardarWaba(e.target.value.replace(/\D/g, ""))} onBlur={() => cargar(waba)} inputMode="numeric" placeholder="WhatsApp Business Account ID" style={fieldSt} />
        </div>
        <div>
          <label style={labelSt}>Catálogo de Meta</label>
          <div style={{ ...fieldSt, color: "#9ca3af" }}>{d.catalogId || "—"} {conectado === true ? <span style={{ color: "#10b981" }}>· conectado</span> : conectado === false ? <span style={{ color: "#f59e0b" }}>· sin conectar</span> : ""}</div>
        </div>
      </div>
      <div style={{ display: "flex", gap: "8px", marginTop: "12px", flexWrap: "wrap" }}>
        <Btn onClick={() => conectar(true)} disabled={ocupado || !waba || !d.catalogId || Boolean(d.error && !d.catalogos)}>{ocupado ? "Conectando…" : activo && conectado ? "Volver a sincronizar" : "Conectar y mostrar catálogo"}</Btn>
        {activo && <Btn variant="ghost" onClick={() => conectar(false)} disabled={ocupado}>Ocultar</Btn>}
      </div>
      <div style={{ marginTop: "12px", fontSize: "12px", color: "#6b7280", lineHeight: 1.5 }}>
        Los productos (con foto) se cargan solos desde tu stock: Meta lee este link cada hora.{" "}
        <button onClick={() => { navigator.clipboard?.writeText(d.feedUrl); setCopiado(true); setTimeout(() => setCopiado(false), 1500); }} style={{ background: "none", border: "none", color: "#60a5fa", cursor: "pointer", padding: 0, fontSize: "12px", fontFamily: "inherit", wordBreak: "break-all" }}>{copiado ? "¡Copiado!" : d.feedUrl}</button>
        <br />El ID de la cuenta está en WhatsApp Manager → Configuración de la cuenta (o en developers.facebook.com → WhatsApp → Configuración de la API).
      </div>
      {(msg.ok || msg.error || d.error) && <div style={{ marginTop: "10px", fontSize: "13px", whiteSpace: "pre-line", color: msg.error || (!msg.ok && d.error) ? "#fca5a5" : "#6ee7b7" }}>{msg.error || msg.ok || d.error}</div>}
    </div>
  );
}

function PerfilWhatsApp() {
  const [d, setD] = useState(null);
  const [form, setForm] = useState(null);
  const [abierto, setAbierto] = useState(false);
  const [ocupado, setOcupado] = useState("");
  const [msg, setMsg] = useState({ ok: "", error: "" });

  const aForm = (p) => ({ about: p.about || "", description: p.description || "", address: p.address || "", email: p.email || "", web1: p.websites?.[0] || "", web2: p.websites?.[1] || "", vertical: p.vertical && p.vertical !== "UNDEFINED" ? p.vertical : "RETAIL" });
  const cargar = useCallback(async () => {
    try {
      const r = await apiWa("/perfil"); setD(r);
      const vacio = !r.perfil?.about && !r.perfil?.description;
      setForm(aForm(r.conectado && !vacio ? r.perfil : r.sugerido));
      if (vacio) setAbierto(true);
    } catch (e) { setMsg({ ok: "", error: e.message }); }
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  if (!d || !form) return msg.error ? <div style={{ ...card, padding: "16px", marginBottom: "20px", color: "#fca5a5", fontSize: "13px" }}>Perfil de WhatsApp: {msg.error}</div> : null;
  const L = d.limites || { about: 139, description: 512, address: 256, email: 128 };
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const hacer = async (clave, fn, ok) => { setOcupado(clave); setMsg({ ok: "", error: "" }); try { const r = await fn(); if (r?.perfil) setD(x => ({ ...x, ...r })); setMsg({ ok, error: "" }); } catch (e) { setMsg({ ok: "", error: e.message }); } finally { setOcupado(""); } };
  const guardar = () => hacer("guardar", () => apiWa("/perfil", "PUT", { about: form.about, description: form.description, address: form.address, email: form.email, websites: [form.web1, form.web2], vertical: form.vertical }), "Perfil actualizado en WhatsApp ✓ (en el celu del cliente puede tardar unos minutos)");
  const fotoLogo = () => hacer("foto", () => apiWa("/perfil/foto", "POST", {}), "Foto actualizada con el logo TECNO riv ✓");
  // Cualquier foto sirve: se achica en el navegador (1024 px, JPG) antes de subirla. WhatsApp la recorta cuadrada al centro.
  const fotoPropia = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ""; if (!f) return;
    let imagen;
    try { imagen = await achicarImagen(f, 1024); }
    catch { return setMsg({ ok: "", error: "No pude leer esa imagen. Probá con una JPG o PNG (las HEIC del iPhone, exportalas primero como JPG)." }); }
    hacer("foto", () => apiWa("/perfil/foto", "POST", { imagen }), "Foto actualizada ✓");
  };

  const p = d.perfil || {};
  const nombre = d.numero?.verified_name || "Tecno Riv";
  const tel = d.numero?.display_phone_number || "";
  const foto = p.profile_picture_url;
  const webs = [form.web1, form.web2].filter(Boolean);
  const contador = (k) => <span style={{ float: "right", color: form[k].length > L[k] ? "#ef4444" : "#6b7280", fontWeight: 500, textTransform: "none", letterSpacing: 0 }}>{form[k].length}/{L[k]}</span>;
  const fila = { display: "flex", gap: "12px", padding: "12px 16px", borderTop: "1px solid #1f2c34", alignItems: "flex-start" };

  return (
    <div style={{ ...card, padding: "18px", marginBottom: "20px" }}>
      <div onClick={() => setAbierto(a => !a)} style={{ display: "flex", alignItems: "center", gap: "12px", cursor: "pointer" }}>
        <div style={{ width: 44, height: 44, borderRadius: "50%", overflow: "hidden", flexShrink: 0, background: "#0b141a", border: "1px solid rgba(255,255,255,0.1)" }}>
          {foto ? <img src={foto} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : <img src="/app/icono-maskable-512.png" alt="" style={{ width: "100%", height: "100%", opacity: 0.45 }} />}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: "#fff", fontWeight: 700, fontSize: "16px" }}>Perfil de WhatsApp del bot</div>
          <div style={{ color: d.conectado ? "#6b7280" : "#f59e0b", fontSize: "12px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{d.conectado ? `${nombre}${tel ? " · " + tel : ""}${!foto ? " · sin foto" : ""}${!p.description ? " · sin descripción" : ""}` : d.error}</div>
        </div>
        <span style={{ color: "#6b7280", fontSize: "18px", transform: abierto ? "rotate(180deg)" : "none", transition: "transform .2s" }}>⌄</span>
      </div>

      {abierto && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "18px", marginTop: "16px" }}>
          {/* Vista previa: así lo ve el cliente al tocar el nombre del chat */}
          <div>
            <div style={{ ...sectionLabel, marginBottom: "8px" }}>Así lo ve el cliente</div>
            <div style={{ background: "#0b141a", borderRadius: "16px", overflow: "hidden", border: "1px solid rgba(255,255,255,0.08)", color: "#e9edef", fontFamily: "system-ui, -apple-system, sans-serif" }}>
              <div style={{ textAlign: "center", padding: "22px 16px 16px" }}>
                <div style={{ width: 104, height: 104, borderRadius: "50%", overflow: "hidden", margin: "0 auto 12px", background: "#202c33" }}>
                  <img src={foto || "/app/icono-maskable-512.png"} alt="Foto de perfil" style={{ width: "100%", height: "100%", objectFit: "cover", opacity: foto ? 1 : 0.5 }} />
                </div>
                <div style={{ fontSize: "20px", fontWeight: 500 }}>{nombre}</div>
                {tel && <div style={{ color: "#8696a0", fontSize: "14px", marginTop: "2px" }}>{tel}</div>}
                <div style={{ color: "#8696a0", fontSize: "12px", marginTop: "6px" }}>Cuenta de empresa · {RUBRO_TXT[form.vertical] || "Tienda"}</div>
              </div>
              {form.about && <div style={fila}><span style={{ color: "#8696a0" }}>ⓘ</span><span style={{ fontSize: "14px" }}>{form.about}</span></div>}
              {form.description && <div style={{ ...fila, whiteSpace: "pre-wrap", fontSize: "14px", lineHeight: 1.45 }}><span style={{ color: "#8696a0" }}>🏪</span><span>{form.description}</span></div>}
              {form.address && <div style={fila}><span style={{ color: "#8696a0" }}>📍</span><span style={{ fontSize: "14px" }}>{form.address}</span></div>}
              {form.email && <div style={fila}><span style={{ color: "#8696a0" }}>✉️</span><span style={{ fontSize: "14px", color: "#53bdeb" }}>{form.email}</span></div>}
              {webs.map(w => <div key={w} style={fila}><span style={{ color: "#8696a0" }}>🔗</span><span style={{ fontSize: "14px", color: "#53bdeb", wordBreak: "break-all" }}>{w.replace(/^https?:\/\/(www\.)?/, "")}</span></div>)}
            </div>
            <div style={{ display: "flex", gap: "8px", marginTop: "10px", flexWrap: "wrap" }}>
              <Btn onClick={fotoLogo} disabled={Boolean(ocupado) || !d.conectado} style={{ padding: "8px 12px", fontSize: "13px" }}>{ocupado === "foto" ? "Subiendo…" : "Poner logo TECNO riv"}</Btn>
              <label style={{ ...btnFondo("ghost"), border: "1px solid rgba(255,255,255,0.08)", borderRadius: "10px", padding: "8px 12px", fontSize: "13px", fontWeight: 600, color: "#fff", cursor: d.conectado && !ocupado ? "pointer" : "default", opacity: d.conectado && !ocupado ? 1 : 0.5 }}>
                Subir otra foto
                <input type="file" accept="image/png,image/jpeg,image/webp" onChange={fotoPropia} disabled={Boolean(ocupado) || !d.conectado} style={{ display: "none" }} />
              </label>
            </div>
          </div>

          <div>
            <label style={labelSt}>Info (frase corta) {contador("about")}</label>
            <input value={form.about} onChange={e => set("about", e.target.value)} style={{ ...fieldSt, marginBottom: "12px" }} />
            <label style={labelSt}>Descripción {contador("description")}</label>
            <textarea value={form.description} onChange={e => set("description", e.target.value)} rows={8} style={{ ...fieldSt, resize: "vertical", marginBottom: "12px", lineHeight: 1.45 }} />
            <label style={labelSt}>Dirección {contador("address")}</label>
            <input value={form.address} onChange={e => set("address", e.target.value)} style={{ ...fieldSt, marginBottom: "12px" }} />
            <label style={labelSt}>Email (opcional)</label>
            <input type="email" value={form.email} onChange={e => set("email", e.target.value)} placeholder="ventas@…" style={{ ...fieldSt, marginBottom: "12px" }} />
            <label style={labelSt}>Sitios web (hasta 2)</label>
            <input value={form.web1} onChange={e => set("web1", e.target.value)} placeholder="Catálogo" style={{ ...fieldSt, marginBottom: "8px" }} />
            <input value={form.web2} onChange={e => set("web2", e.target.value)} placeholder="Instagram" style={{ ...fieldSt, marginBottom: "12px" }} />
            <label style={labelSt}>Rubro</label>
            <select value={form.vertical} onChange={e => set("vertical", e.target.value)} style={{ ...fieldSt, marginBottom: "14px" }}>
              {(d.rubros || Object.keys(RUBRO_TXT)).map(r => <option key={r} value={r}>{RUBRO_TXT[r] || r}</option>)}
            </select>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <Btn onClick={guardar} disabled={Boolean(ocupado) || !d.conectado || ["about", "description", "address", "email"].some(k => form[k].length > L[k])}>{ocupado === "guardar" ? "Guardando…" : "Guardar en WhatsApp"}</Btn>
              <Btn variant="ghost" onClick={() => setForm(aForm(d.sugerido))} disabled={Boolean(ocupado)}>Usar textos sugeridos</Btn>
            </div>
            <div style={{ color: "#6b7280", fontSize: "11px", marginTop: "10px", lineHeight: 1.5 }}>El <b>nombre</b> que se muestra ({nombre}) se cambia desde WhatsApp Manager y lo revisa Meta. El horario de atención va en la descripción.</div>
          </div>
        </div>
      )}
      {(msg.ok || msg.error) && <div style={{ marginTop: "12px", fontSize: "13px", color: msg.error ? "#fca5a5" : "#6ee7b7" }}>{msg.error || msg.ok}</div>}
      {abierto && <CatalogoWhatsApp />}
    </div>
  );
}

// ─── AUTOMATIZACIONES (postventa + resumen diario por WhatsApp) ───────────────
async function apiAuto(ruta, metodo = "GET") {
  const r = await fetch("/api/auto" + ruta, { method: metodo, headers: { "x-panel-key": getClave() } });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}

const Interruptor = ({ on, onChange, label }) => (
  <button onClick={() => onChange(!on)} role="switch" aria-checked={on} aria-label={label} style={{ width: 44, height: 26, borderRadius: 100, border: "none", cursor: "pointer", padding: 3, background: on ? "linear-gradient(135deg,#0066FF,#1EB6FF)" : "rgba(255,255,255,0.12)", display: "flex", justifyContent: on ? "flex-end" : "flex-start", transition: "background .2s", flexShrink: 0 }}>
    <span style={{ width: 20, height: 20, borderRadius: "50%", background: "#fff", boxShadow: "0 1px 4px rgba(0,0,0,.4)" }} />
  </button>
);

const TIPO_AUTO = { seguimiento: { label: "Seguimiento", color: "#10b981" }, recompra: { label: "Oferta", color: "#a78bfa" }, resumen: { label: "Resumen", color: "#1EB6FF" } };

function Automatizaciones() {
  const [est, setEst] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [error, setError] = useState("");
  const [ok, setOk] = useState("");
  const [ocupado, setOcupado] = useState("");
  const [vista, setVista] = useState(null);
  const [verTodos, setVerTodos] = useState(false);

  const cargar = useCallback(async () => {
    try { const d = await apiAuto("/estado"); setEst(d); setCfg(d.config); setError(""); }
    catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { cargar(); }, [cargar]);
  useEffect(() => { if (!ok) return; const t = setTimeout(() => setOk(""), 3500); return () => clearTimeout(t); }, [ok]);

  if (error && !est) return <div style={{ ...card, padding: "16px", marginBottom: "20px", color: "#fca5a5", fontSize: "13px" }}>Automatizaciones: {error}</div>;
  if (!est || !cfg) return null;

  const cambiado = Object.keys(cfg).some(k => Number(cfg[k]) !== Number(est.config[k]));
  const set = (k, v) => setCfg(c => ({ ...c, [k]: v }));
  const hacer = async (clave, fn) => { setOcupado(clave); setError(""); try { await fn(); } catch (e) { setError(e.message); } finally { setOcupado(""); } };
  const guardar = () => hacer("guardar", async () => {
    for (const k of Object.keys(cfg)) if (Number(cfg[k]) !== Number(est.config[k])) await api(`/ajustes/${k}`, "PUT", { valor: Number(cfg[k]) });
    await cargar(); setOk("Guardado ✓");
  });
  const enviarAhora = () => hacer("enviar", async () => { const r = await apiAuto("/resumen", "POST"); await cargar(); setOk(r.via === "plantilla" ? "Enviado con la plantilla (respondé \"hoy\" en WhatsApp para ver el detalle)" : "Enviado a tu WhatsApp ✓"); });
  const verResumen = () => hacer("ver", async () => setVista((await apiAuto("/resumen")).texto));

  const errores = est.ultimos.filter(m => m.estado === "error");
  const faltaPlantilla = errores.some(m => /plantilla/i.test(m.error || ""));
  const lista = verTodos ? est.ultimos : est.ultimos.slice(0, 6);
  const numSt = { ...fieldSt, width: "64px", padding: "8px 10px", textAlign: "center" };
  const fila = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" };

  return (
    <div style={{ ...card, padding: "18px", marginBottom: "20px" }}>
      <div style={{ ...fila, marginBottom: "4px" }}>
        <div style={{ color: "#fff", fontWeight: 700, fontSize: "16px", display: "flex", alignItems: "center", gap: "8px" }}><Icon name="wa" size={18} /> Automatizaciones por WhatsApp</div>
        {cambiado && <Btn onClick={guardar} disabled={ocupado === "guardar"} style={{ padding: "7px 14px", fontSize: "13px" }}>{ocupado === "guardar" ? "Guardando…" : "Guardar cambios"}</Btn>}
      </div>
      {!est.whatsapp && <div style={{ color: "#f59e0b", fontSize: "12px", marginBottom: "8px" }}>⚠️ Falta WHATSAPP_TOKEN o PHONE_NUMBER_ID en Render: no se envía nada.</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "12px", marginTop: "12px" }}>
        <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)", borderRadius: "12px", padding: "14px" }}>
          <div style={fila}>
            <div><div style={{ color: "#fff", fontWeight: 700, fontSize: "14px" }}>Postventa</div><div style={{ color: "#6b7280", fontSize: "12px" }}>Seguimiento + oferta de recompra</div></div>
            <Interruptor on={Boolean(Number(cfg.postventa_activa))} onChange={v => set("postventa_activa", v ? 1 : 0)} label="Postventa" />
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginTop: "12px", fontSize: "13px", color: "#d1d5db", opacity: Number(cfg.postventa_activa) ? 1 : 0.5 }}>
            <div style={fila}><span>“¿Cómo te funciona?” a los</span><span><input type="number" min="1" max="30" value={cfg.dias_seguimiento} onChange={e => set("dias_seguimiento", e.target.value)} style={numSt} /> días</span></div>
            <div style={fila}><span>Oferta de accesorio a los</span><span><input type="number" min="7" max="120" value={cfg.dias_recompra} onChange={e => set("dias_recompra", e.target.value)} style={numSt} /> días</span></div>
            <div style={fila}><span>Descuento de la oferta</span><span><input type="number" min="1" max="50" value={cfg.recompra_descuento} onChange={e => set("recompra_descuento", e.target.value)} style={numSt} /> %</span></div>
          </div>
          <div style={{ color: "#6b7280", fontSize: "11px", marginTop: "10px", lineHeight: 1.5 }}>Lun a sáb de 10 a 20 h · cuenta desde que marcás el pedido como <b>entregado</b> · quien responde BAJA no recibe más ofertas.</div>
        </div>

        <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)", borderRadius: "12px", padding: "14px" }}>
          <div style={fila}>
            <div><div style={{ color: "#fff", fontWeight: 700, fontSize: "14px" }}>Resumen diario</div><div style={{ color: "#6b7280", fontSize: "12px" }}>A tu WhatsApp, todas las mañanas</div></div>
            <Interruptor on={Boolean(Number(cfg.resumen_activo))} onChange={v => set("resumen_activo", v ? 1 : 0)} label="Resumen diario" />
          </div>
          <div style={{ ...fila, marginTop: "12px", fontSize: "13px", color: "#d1d5db", opacity: Number(cfg.resumen_activo) ? 1 : 0.5 }}>
            <span>Hora de envío</span>
            <select value={cfg.resumen_hora} onChange={e => set("resumen_hora", e.target.value)} style={{ ...fieldSt, width: "auto", padding: "8px 10px" }}>
              {[6, 7, 8, 9, 10, 11, 12].map(h => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}
            </select>
          </div>
          <div style={{ display: "flex", gap: "8px", marginTop: "12px", flexWrap: "wrap" }}>
            <Btn variant="ghost" onClick={verResumen} disabled={Boolean(ocupado)} style={{ padding: "8px 12px", fontSize: "13px" }}>{ocupado === "ver" ? "Armando…" : "Ver el de hoy"}</Btn>
            <Btn onClick={enviarAhora} disabled={Boolean(ocupado) || !est.dueno} style={{ padding: "8px 12px", fontSize: "13px" }}>{ocupado === "enviar" ? "Enviando…" : "Enviármelo ahora"}</Btn>
          </div>
          <div style={{ color: "#6b7280", fontSize: "11px", marginTop: "10px" }}>{est.resumenUltimo ? `Último: ${fmtDate(est.resumenUltimo)}` : "Todavía no se envió ninguno"} · respondé <b>hoy</b> en WhatsApp para verlo completo.</div>
        </div>
      </div>

      {(ok || error) && <div style={{ marginTop: "12px", fontSize: "13px", color: error ? "#fca5a5" : "#6ee7b7" }}>{error || ok}</div>}
      {faltaPlantilla && <div style={{ marginTop: "12px", fontSize: "12px", color: "#fcd34d", background: "#f59e0b14", border: "1px solid #f59e0b44", borderRadius: "10px", padding: "10px 12px", lineHeight: 1.5 }}>Falta aprobar alguna plantilla en WhatsApp Manager (tr_seguimiento, tr_recompra o tr_resumen). Sin plantilla solo llegan los mensajes a quien te escribió en las últimas 24 h. Los textos exactos están en el README.</div>}

      <div style={{ marginTop: "16px" }}>
        <div style={{ ...fila, marginBottom: "6px" }}>
          <span style={sectionLabel}>Últimos envíos</span>
          <span style={{ color: "#6b7280", fontSize: "11px" }}>En espera: {est.enCola.seguimiento} seguimiento{est.enCola.seguimiento === 1 ? "" : "s"} · {est.enCola.recompra} oferta{est.enCola.recompra === 1 ? "" : "s"}</span>
        </div>
        {est.ultimos.length === 0 ? <div style={{ color: "#6b7280", fontSize: "13px" }}>Todavía no se envió nada. Arranca cuando marques pedidos como entregados.</div> : lista.map(m => (
          <div key={m.id} title={m.texto || ""} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", padding: "8px 0", borderTop: "1px solid rgba(255,255,255,0.06)", fontSize: "13px" }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                <Badge color={TIPO_AUTO[m.tipo]?.color || "#6b7280"}>{TIPO_AUTO[m.tipo]?.label || m.tipo}</Badge>
                <span style={{ color: "#e5e7eb" }}>{m.cliente || fmtTel(m.telefono)}</span>
              </div>
              {m.estado === "error" && <div style={{ color: "#fca5a5", fontSize: "12px", marginTop: "2px" }}>{m.error}</div>}
            </div>
            <span style={{ color: m.estado === "error" ? "#ef4444" : "#6b7280", fontSize: "11px", whiteSpace: "nowrap" }}>{m.estado === "error" ? "✕ falló" : `✓ ${m.via}`} · {fmtDate(m.created_at)}</span>
          </div>
        ))}
        {est.ultimos.length > 6 && <button onClick={() => setVerTodos(v => !v)} style={{ background: "none", border: "none", color: "#60a5fa", fontSize: "12px", cursor: "pointer", padding: "6px 0", fontFamily: "inherit" }}>{verTodos ? "Ver menos" : `Ver los ${est.ultimos.length}`}</button>}
      </div>

      {vista && createPortal(<div style={{ fontFamily: "'Space Grotesk', 'Inter', system-ui, sans-serif", color: "#fff" }}>
        <Modal title="Resumen de hoy" onClose={() => setVista(null)}>
          <div style={{ background: "#0b141a", border: "1px solid rgba(255,255,255,0.08)", borderRadius: "12px", padding: "14px", color: "#e9edef", fontSize: "14px", lineHeight: 1.55, whiteSpace: "pre-wrap" }}>
            {vista.split(/(\*[^*\n]+\*)/g).map((t, i) => t.startsWith("*") && t.endsWith("*") ? <b key={i}>{t.slice(1, -1)}</b> : t)}
          </div>
          <Btn onClick={() => { setVista(null); enviarAhora(); }} disabled={!est.dueno} style={{ width: "100%", justifyContent: "center", marginTop: "14px" }}>Enviármelo ahora</Btn>
        </Modal></div>, document.body
      )}
    </div>
  );
}

const Clientes = ({ clientes, pedidos, accion }) => {
  const [busca, setBusca] = useState("");
  const [abierto, setAbierto] = useState(null);
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState({ id: null, nombre: "", telefono: "", notas: "" });
  const [orden, setOrden] = useState("total");

  const filas = useMemo(() => {
    const porCliente = {};
    for (const p of validos(pedidos)) {
      const k = p.cliente_id || (p.telefono ? "t" + p.telefono : null);
      if (!k) continue;
      (porCliente[k] = porCliente[k] || []).push(p);
    }
    return clientes.map(c => {
      const ps = porCliente[c.id] || [];
      return { ...c, pedidos: ps, total: sum(ps), ultima: ps.reduce((m, p) => (p.fecha > m ? p.fecha : m), "") };
    });
  }, [clientes, pedidos]);

  const compradores = filas.filter(f => f.pedidos.length > 0);
  const recompra = compradores.filter(f => f.pedidos.length > 1).length;
  const ticket = compradores.length ? sum(compradores, "total") / compradores.reduce((a, f) => a + f.pedidos.length, 0) : 0;

  const q = busca.trim().toLowerCase();
  const lista = filas
    .filter(f => !q || (f.nombre || "").toLowerCase().includes(q) || (f.telefono || "").includes(q.replace(/\D/g, "") || "§"))
    .sort((a, b) => orden === "total" ? b.total - a.total || (b.ultimo_contacto || "").localeCompare(a.ultimo_contacto || "") : (b.ultimo_contacto || "").localeCompare(a.ultimo_contacto || ""));

  const abrir = (c) => { setForm(c ? { id: c.id, nombre: c.nombre || "", telefono: c.telefono || "", notas: c.notas || "" } : { id: null, nombre: "", telefono: "", notas: "" }); setModal(true); };
  const guardar = async () => {
    const body = { nombre: form.nombre, telefono: form.telefono, notas: form.notas };
    const ok = await accion(() => form.id ? api(`/clientes/${form.id}`, "PATCH", body) : api("/clientes", "POST", { ...body, origen: "Panel" }));
    if (ok) setModal(false);
  };

  return (
    <div>
      <Header kicker="Todos los que escribieron al bot o compraron" title="Clientes" action={<Btn onClick={() => abrir(null)}><Icon name="plus" size={16} /> Nuevo cliente</Btn>} />
      <div style={statsRow}>
        <StatCard label="Contactos" value={clientes.length} sub={`${clientes.length - compradores.length} sin compra todavía`} icon="clientes" />
        <StatCard label="Compradores" value={compradores.length} accent="#10b981" icon="clientes" />
        <StatCard label="Recompra" value={compradores.length ? Math.round(recompra / compradores.length * 100) + "%" : "—"} sub={`${recompra} compraron 2+ veces`} accent="#a78bfa" />
        <StatCard label="Ticket promedio" value={fmt(ticket)} accent="#0066FF" icon="finanzas" />
      </div>

      <PerfilWhatsApp />
      <Automatizaciones />

      <div style={{ display: "flex", gap: "8px", marginBottom: "16px", flexWrap: "wrap" }}>
        <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar por nombre o teléfono" style={{ ...fieldSt, flex: 1, minWidth: "200px" }} />
        <select value={orden} onChange={e => setOrden(e.target.value)} style={{ ...fieldSt, width: "auto" }}>
          <option value="total">Más compraron</option>
          <option value="reciente">Último contacto</option>
        </select>
      </div>

      <div style={{ ...card, overflow: "hidden" }}>
        {lista.length === 0 ? <p style={{ color: "#6b7280", fontSize: "14px", padding: "20px", margin: 0 }}>Sin clientes todavía. Aparecen solos cuando alguien le escribe al bot.</p> : lista.map((c, i) => (
          <div key={c.id} style={{ borderBottom: i === lista.length - 1 ? "none" : "1px solid rgba(255,255,255,0.07)" }}>
            <div onClick={() => setAbierto(abierto === c.id ? null : c.id)} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 18px", gap: "10px", cursor: "pointer", flexWrap: "wrap" }}>
              <div style={{ flex: 1, minWidth: "160px" }}>
                <div style={{ color: "#fff", fontWeight: 700, fontSize: "14px", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  {c.nombre || fmtTel(c.telefono) || "Sin nombre"}
                  {c.pedidos.length > 1 && <Badge color="#a78bfa">recompra</Badge>}
                  {c.pedidos.length === 0 && <Badge color="#6b7280">consulta</Badge>}
                  {c.beneficio && c.beneficio.hasta >= today() && <Badge color="#f59e0b">🎁 {c.beneficio.descuento}% en {c.beneficio.nombre}</Badge>}
                  {c.no_contactar && <Badge color="#6b7280">sin ofertas</Badge>}
                </div>
                <div style={{ color: "#6b7280", fontSize: "12px", marginTop: "2px" }}>
                  {[c.nombre && fmtTel(c.telefono), `${c.pedidos.length} pedido${c.pedidos.length === 1 ? "" : "s"}`, c.ultima ? `última compra ${fmtDate(c.ultima)}` : `escribió ${fmtDate(c.ultimo_contacto)}`].filter(Boolean).join(" · ")}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <span style={{ color: c.total ? "#10b981" : "#6b7280", fontWeight: 800, fontSize: "15px" }}>{fmt(c.total)}</span>
                {c.telefono && <a href={waLink(c.telefono)} target="_blank" rel="noreferrer" onClick={e => e.stopPropagation()} style={{ ...iconBtn, color: "#10b981" }}><Icon name="wa" size={16} /></a>}
                <button onClick={e => { e.stopPropagation(); abrir(c); }} style={iconBtn}><Icon name="edit" size={14} /></button>
              </div>
            </div>
            {abierto === c.id && (
              <div style={{ padding: "0 18px 14px", color: "#9ca3af", fontSize: "13px" }}>
                {c.notas && <div style={{ marginBottom: "8px", color: "#d1d5db" }}>📝 {c.notas}</div>}
                {c.pedidos.length === 0 ? <div>Todavía no compró.</div> : c.pedidos.map(p => (
                  <div key={p.id} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0", borderTop: "1px solid rgba(255,255,255,0.07)", gap: "10px" }}>
                    <span>{fmtDate(p.fecha)} · {p.cantidad > 1 ? `${p.cantidad}x ` : ""}{p.producto}</span>
                    <span style={{ color: "#fff", whiteSpace: "nowrap" }}>{fmt(p.monto)} <Badge color={ESTADO_COLORS[p.estado]}>{p.estado}</Badge></span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {modal && (
        <Modal title={form.id ? "Editar cliente" : "Nuevo cliente"} onClose={() => setModal(false)}>
          <Input label="Nombre" value={form.nombre} onChange={e => setForm({ ...form, nombre: e.target.value })} />
          <Input label="WhatsApp" inputMode="tel" value={form.telefono} onChange={e => setForm({ ...form, telefono: e.target.value })} placeholder="5493584123456" />
          <Input label="Notas" value={form.notas} onChange={e => setForm({ ...form, notas: e.target.value })} placeholder="Ej: usa iPhone 13, prefiere retiro" />
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: "8px", gap: "10px" }}>
            {form.id ? <Btn variant="danger" onClick={async () => { if (confirm("¿Borrar cliente? Sus pedidos quedan.") && await accion(() => api(`/clientes/${form.id}`, "DELETE"))) setModal(false); }}>Borrar</Btn> : <span />}
            <div style={{ display: "flex", gap: "10px" }}>
              <Btn variant="ghost" onClick={() => setModal(false)}>Cancelar</Btn>
              <Btn onClick={guardar} disabled={!form.nombre && !form.telefono}>Guardar</Btn>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
};

// ─── LOGIN ─────────────────────────────────────────────────────────────────────
const Login = ({ onOk, error }) => {
  const [clave, setClave] = useState("");
  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}>
      <div style={{ ...card, padding: "8px 28px 28px", width: "100%", maxWidth: "400px", boxSizing: "border-box" }}>
        <Marca3D alto={230} />
        <h2 style={{ margin: "0 0 6px", fontSize: "26px", fontWeight: 700, letterSpacing: "-0.03em" }}>Gestión <span style={{ color: "#1EB6FF" }}>Tecno Riv</span></h2>
        <p style={{ color: "#6b7280", fontSize: "14px", margin: "0 0 20px" }}>Usá la misma contraseña del panel (PANEL_PASSWORD).</p>
        <form onSubmit={e => { e.preventDefault(); setClaveLS(clave); onOk(); }}>
          <Input label="Contraseña" type="password" value={clave} onChange={e => setClave(e.target.value)} autoFocus />
          {error && <div style={{ color: "#ef4444", fontSize: "13px", marginBottom: "12px" }}>{error}</div>}
          <Btn style={{ width: "100%", justifyContent: "center" }}>Entrar</Btn>
        </form>
      </div>
    </div>
  );
};

// ─── APP SHELL ─────────────────────────────────────────────────────────────────
export default function App() {
  const [tab, setTab] = useState("dashboard");
  const [datos, setDatos] = useState(null);
  const [auth, setAuth] = useState(getClave() ? "probando" : "no");
  const [loginError, setLoginError] = useState("");
  const [aviso, setAviso] = useState(null);
  const [filtroStock, setFiltroStock] = useState(null);
  const instalar = useInstalar();

  const cargar = useCallback(async () => {
    try {
      const d = await api("/datos");
      setDatos(d); setAuth("ok"); setLoginError("");
    } catch (e) {
      if (e.status === 401) { setAuth("no"); setLoginError(getClave() ? "Contraseña incorrecta" : ""); }
      else { setAuth(a => a === "probando" ? "ok" : a); setAviso({ tipo: "error", texto: e.message }); }
    }
  }, []);

  useEffect(() => { if (auth === "probando") cargar(); }, [auth, cargar]);
  // Refresca solo cada 20 s para que entren las ventas del bot.
  useEffect(() => {
    if (auth !== "ok") return;
    const t = setInterval(() => { if (!document.hidden) cargar(); }, 20000);
    const vis = () => { if (!document.hidden) cargar(); };
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", vis); };
  }, [auth, cargar]);
  useEffect(() => { if (!aviso) return; const t = setTimeout(() => setAviso(null), 4000); return () => clearTimeout(t); }, [aviso]);

  // Ejecuta un cambio y recarga. Devuelve true si salió bien.
  const accion = useCallback(async (fn) => {
    try { await fn(); await cargar(); return true; }
    catch (e) { setAviso({ tipo: "error", texto: e.message }); return false; }
  }, [cargar]);

  if (auth === "no") return <Shell><Login error={loginError} onOk={() => setAuth("probando")} /></Shell>;
  if (!datos) return <Shell><div style={{ padding: "40px", textAlign: "center", color: "#6b7280" }}>{aviso ? <span style={{ color: "#ef4444" }}>{aviso.texto}</span> : "Cargando…"}</div></Shell>;

  const { pedidos, productos, gastos, clientes, faltaMargen } = datos;
  const ajustes = { margen_objetivo: 40, dias_costo_viejo: 30, redondeo_precio: 500, promo_descuento: 0, promo_hasta: "", promo_regalo_id: 0, promo_regalo_categoria: "Wearables", ...(datos.ajustes || {}), _efectivo: datos.efectivo || null };
  const irA = (t, filtro = null) => { setTab(t); setFiltroStock(filtro); window.scrollTo(0, 0); };
  const pendientesCount = pedidos.filter(p => p.estado === "pendiente").length;
  const tabs = [
    { id: "dashboard", label: "Inicio", icon: "dashboard" },
    { id: "pedidos", label: "Pedidos", icon: "pedidos" },
    { id: "clientes", label: "Clientes", icon: "clientes" },
    { id: "stock", label: "Stock", icon: "stock" },
    { id: "finanzas", label: "Finanzas", icon: "finanzas" },
  ];

  return (
    <Shell>
      <div className="tr-glass-bar" style={{ borderBottom: "1px solid", padding: "0 16px", height: "58px", display: "flex", alignItems: "center", justifyContent: "space-between", position: "sticky", top: 0, zIndex: 100 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
          <MiniLogo alto={30} />
          <span className="tr-hide-sm" style={{ fontWeight: 600, fontSize: "13px", color: "#9ca3af" }}>Gestión</span>
          <span className="tr-hide-sm" style={{ color: "#10b981", fontSize: "11px", whiteSpace: "nowrap" }}>● en vivo</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
          {pendientesCount > 0 && <div className="tr-hide-sm" style={{ background: "#f59e0b22", color: "#f59e0b", fontSize: "11px", fontWeight: 700, padding: "4px 10px", borderRadius: "100px", border: "1px solid #f59e0b44" }}>{pendientesCount} pendiente{pendientesCount > 1 ? "s" : ""}</div>}
          {instalar.visible && <button onClick={instalar.abrir} style={{ background: "#0066FF22", color: "#60a5fa", border: "1px solid #0066FF44", borderRadius: "100px", padding: "4px 10px", fontSize: "11px", fontWeight: 700, cursor: "pointer", fontFamily: "inherit", display: "flex", alignItems: "center", gap: "4px" }}><Icon name="download" size={12} /> App</button>}
          <a href="/contenido" style={{ color: "#9ca3af", fontSize: "12px", fontWeight: 600, textDecoration: "none", border: "1px solid rgba(255,255,255,0.07)", borderRadius: "100px", padding: "4px 10px", whiteSpace: "nowrap" }}>Contenido</a>
          <button onClick={cargar} title="Actualizar" style={iconBtn}><Icon name="refresh" size={16} /></button>
        </div>
      </div>

      <div style={{ flex: 1, maxWidth: "900px", margin: "0 auto", width: "100%", padding: "24px 16px 120px", boxSizing: "border-box" }}>
        {tab === "dashboard" && <Dashboard pedidos={pedidos} productos={productos} gastos={gastos} clientes={clientes} ajustes={ajustes} irA={irA} />}
        {tab === "pedidos" && <Pedidos pedidos={pedidos} productos={productos.filter(p => p.activo !== false)} accion={accion} ajustes={ajustes} />}
        {tab === "clientes" && <Clientes clientes={clientes} pedidos={pedidos} accion={accion} />}
        {tab === "stock" && <Stock productos={productos} ajustes={ajustes} accion={accion} filtroInicial={filtroStock} faltaMargen={faltaMargen} />}
        {tab === "finanzas" && <Finanzas pedidos={pedidos} gastos={gastos} accion={accion} />}
      </div>

      {instalar.ayudaIOS && (
        <Modal title="Instalar en iPhone" onClose={instalar.cerrar}>
          <ol style={{ color: "#d1d5db", fontSize: "15px", lineHeight: 1.7, paddingLeft: "20px", margin: "0 0 16px" }}>
            <li>Abrí esta página en <b>Safari</b>.</li>
            <li>Tocá el botón <b>Compartir</b> (el cuadrado con la flecha ↑).</li>
            <li>Elegí <b>Agregar a inicio</b> y tocá <b>Agregar</b>.</li>
          </ol>
          <Btn onClick={instalar.cerrar} style={{ width: "100%", justifyContent: "center" }}>Entendido</Btn>
        </Modal>
      )}

      {aviso && <div style={{ position: "fixed", bottom: "100px", left: "16px", right: "16px", maxWidth: "480px", margin: "0 auto", background: "#ef4444", color: "#fff", padding: "12px 16px", borderRadius: "10px", fontSize: "14px", zIndex: 2000 }}>{aviso.texto}</div>}

      <Asistente app="gestion" onCambio={cargar} />

      <div className="tr-dock">
        {tabs.map(t => (
          <button key={t.id} className={tab === t.id ? "on" : ""} onClick={() => irA(t.id)} style={{ background: "none", border: "none", cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", color: tab === t.id ? "#0066FF" : "#6b7280", fontFamily: "inherit", fontSize: "10px", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em", padding: "6px 2px", position: "relative" }}>
            <Icon name={t.icon} size={20} />
            {t.label}
            {t.id === "pedidos" && pendientesCount > 0 && <span style={{ position: "absolute", top: 0, right: 4, minWidth: "16px", height: "16px", background: "#f59e0b", borderRadius: "100px", fontSize: "9px", fontWeight: 900, display: "flex", alignItems: "center", justifyContent: "center", color: "#000" }}>{pendientesCount}</span>}
          </button>
        ))}
      </div>
    </Shell>
  );
}

// Botón "Instalar app": en Android y PC usa el aviso nativo de Chrome; en iPhone muestra cómo hacerlo.
function useInstalar() {
  const standalone = typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone);
  const ios = typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent);
  const [prompt, setPrompt] = useState(() => window.__promptInstalar || null);
  const [ayudaIOS, setAyudaIOS] = useState(false);
  useEffect(() => {
    const listo = () => setPrompt(window.__promptInstalar);
    const instalada = () => setPrompt(null);
    window.addEventListener("promptinstalar", listo);
    window.addEventListener("appinstalled", instalada);
    return () => { window.removeEventListener("promptinstalar", listo); window.removeEventListener("appinstalled", instalada); };
  }, []);
  return {
    visible: !standalone && (Boolean(prompt) || ios),
    ayudaIOS,
    cerrar: () => setAyudaIOS(false),
    abrir: async () => {
      if (prompt) { prompt.prompt(); await prompt.userChoice.catch(() => {}); setPrompt(null); window.__promptInstalar = null; }
      else if (ios) setAyudaIOS(true);
    },
  };
}

const Shell = ({ children }) => (
  <div style={{ minHeight: "100vh", background: "#05070d", fontFamily: "'Space Grotesk', 'Inter', system-ui, sans-serif", color: "#fff", display: "flex", flexDirection: "column", position: "relative", isolation: "isolate" }}>
    <Fondo />
    {children}
  </div>
);
