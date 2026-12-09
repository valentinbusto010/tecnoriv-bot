import { createRoot } from "react-dom/client";
import App from "./App.jsx";

// Service worker: permite instalar el catálogo como app en el celu (Android y iPhone).
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("/catalogo-sw.js", { scope: "/catalogo" }).catch(() => {}));
}

createRoot(document.getElementById("root")).render(<App />);
