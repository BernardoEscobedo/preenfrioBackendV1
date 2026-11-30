import * as sp from "./sharepointGraph.js";
import * as r2 from "./r2.js";

// ============================================================================
// ALMACENAMIENTO DE EVIDENCIAS · selector
// ============================================================================
// Los controllers (evidencias, tarimas) importan de aquí, como siempre. El
// proveedor lo decide el .env:
//
//   ALMACENAMIENTO=r2           Cloudflare R2 (utils/r2.js)
//   ALMACENAMIENTO=sharepoint   SharePoint vía Graph (utils/sharepointGraph.js)
//                               (es el valor por defecto)
//
// Para pasar a SharePoint cuando TI lo tenga listo, basta con cambiar la
// variable y reiniciar. Las evidencias ya guardadas siguen en el proveedor
// donde se subieron (en la BD, sharepoint_drive_id empieza con "r2:" en las
// de R2).
// ============================================================================

export const usaR2 = () => String(process.env.ALMACENAMIENTO || "sharepoint").toLowerCase() === "r2";
const p = () => (usaR2() ? r2 : sp);

export const nombreAlmacenamiento = () => (usaR2() ? "Cloudflare R2" : "SharePoint");

/** Se conserva el nombre: true si el proveedor activo tiene sus variables. */
export const sharepointConfigurado = () => p().configurado();
export const almacenamientoConfigurado = sharepointConfigurado;

export const idBiblioteca = () => p().idBiblioteca();
export const rutaEvidencias = (...partes) => p().rutaEvidencias(...partes);
export const crearSesionCarga = (carpeta, nombre) => p().crearSesionCarga(carpeta, nombre);
export const obtenerArchivo = (itemId) => p().obtenerArchivo(itemId);
export const eliminarArchivo = (itemId) => p().eliminarArchivo(itemId);
export const infoBiblioteca = () => p().infoBiblioteca();

export { ErrorGraph, _graph, _asegurarCarpeta } from "./sharepointGraph.js";
