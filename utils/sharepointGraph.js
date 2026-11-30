// ============================================================================
// SHAREPOINT · evidencias (fotos y videos) vía Microsoft Graph
// ============================================================================
// Antes era utils/sharepoint.js. Ahora lo elige utils/sharepoint.js cuando
// ALMACENAMIENTO=sharepoint (o no está definido).
//
// AUTENTICACIÓN: app de Entra ID con client credentials (sin usuario).
//   Permiso recomendado: Microsoft Graph · Application · Sites.Selected,
//   con rol "write" concedido SOLO al sitio de evidencias.
//
// VARIABLES (.env y Render → Environment)
//   SP_TENANT_ID       Directory (tenant) ID
//   SP_CLIENT_ID       Application (client) ID
//   SP_CLIENT_SECRET   Valor del secreto (no el "Secret ID")
//   SP_SITE_ID         id del sitio (Graph)       → scripts/idsSharepoint.js
//   SP_DRIVE_ID        id de la biblioteca (drive) → scripts/idsSharepoint.js
//   SP_CARPETA_RAIZ    opcional · carpeta base dentro de la biblioteca
//                      (por defecto "Preenfrio/Evidencias")
//
// FLUJO DE CARGA (el archivo nunca pasa por el backend)
//   crearSesionCarga → el navegador hace PUT a uploadUrl → obtenerArchivo
//   para verificar → si no cuadra, eliminarArchivo.
// ============================================================================

const GRAPH = "https://graph.microsoft.com/v1.0";

const cfg = () => ({
    tenant: process.env.SP_TENANT_ID,
    cliente: process.env.SP_CLIENT_ID,
    secreto: process.env.SP_CLIENT_SECRET,
    sitio: process.env.SP_SITE_ID,
    biblioteca: process.env.SP_DRIVE_ID,
    raiz: process.env.SP_CARPETA_RAIZ || "Preenfrio/Evidencias"
});

/** ¿Están todas las variables? Sin ellas los endpoints responden 503. */
export const configurado = () => {
    const c = cfg();
    return Boolean(c.tenant && c.cliente && c.secreto && c.biblioteca);
};
export const sharepointConfigurado = configurado;

export const idBiblioteca = () => process.env.SP_DRIVE_ID;

// ----------------------------------------------------------------------------
// Errores con status (el controller responde 502/404 según el caso)
// ----------------------------------------------------------------------------
export class ErrorGraph extends Error {
    constructor(status, mensaje, codigo) {
        super(mensaje);
        this.status = status;
        this.codigo = codigo;
    }
}

// ----------------------------------------------------------------------------
// Token (se guarda en memoria hasta 5 min antes de caducar)
// ----------------------------------------------------------------------------
let token = null;
let caduca = 0;

const obtenerToken = async () => {
    if (token && Date.now() < caduca) return token;
    const c = cfg();
    const r = await fetch(`https://login.microsoftonline.com/${c.tenant}/oauth2/v2.0/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            client_id: c.cliente,
            client_secret: c.secreto,
            scope: "https://graph.microsoft.com/.default",
            grant_type: "client_credentials"
        })
    });
    const datos = await r.json().catch(() => ({}));
    if (!r.ok) {
        throw new ErrorGraph(r.status, `No se pudo autenticar con Microsoft: ${datos.error_description ?? datos.error ?? r.statusText}`, datos.error);
    }
    token = datos.access_token;
    caduca = Date.now() + (Number(datos.expires_in ?? 3600) - 300) * 1000;
    return token;
};

const graph = async (metodo, ruta, cuerpo) => {
    const r = await fetch(`${GRAPH}${ruta}`, {
        method: metodo,
        headers: {
            Authorization: `Bearer ${await obtenerToken()}`,
            ...(cuerpo ? { "Content-Type": "application/json" } : {})
        },
        body: cuerpo ? JSON.stringify(cuerpo) : undefined
    });
    if (r.status === 204) return null;
    const datos = await r.json().catch(() => ({}));
    if (!r.ok) {
        throw new ErrorGraph(r.status, datos?.error?.message ?? r.statusText, datos?.error?.code);
    }
    return datos;
};

// ----------------------------------------------------------------------------
// Rutas
// ----------------------------------------------------------------------------
// SharePoint no acepta " * : < > ? / \ | # % en nombres de carpeta.
const limpiar = (s) => String(s ?? "").replace(/["*:<>?/\\|#%]/g, "-").replace(/\s+/g, " ").trim() || "-";

/** "Preenfrio/Evidencias/Pulpeos/2026/B261026-01/tarima-1" (sin codificar). */
export const rutaEvidencias = (...partes) => [...cfg().raiz.split("/").filter(Boolean), ...partes].map(limpiar).join("/");

const codificar = (ruta) => ruta.split("/").map(encodeURIComponent).join("/");

/** Crea las carpetas que falten, de la raíz hacia abajo. */
const asegurarCarpeta = async (ruta) => {
    const drive = cfg().biblioteca;
    let padre = "";
    for (const nombre of ruta.split("/")) {
        const destino = padre ? `/drives/${drive}/root:/${codificar(padre)}:/children` : `/drives/${drive}/root/children`;
        try {
            await graph("POST", destino, { name: nombre, folder: {}, "@microsoft.graph.conflictBehavior": "fail" });
        } catch (e) {
            if (e.status !== 409) throw e; // 409 = ya existía
        }
        padre = padre ? `${padre}/${nombre}` : nombre;
    }
};

// ----------------------------------------------------------------------------
// Operaciones que usan los controllers
// ----------------------------------------------------------------------------

/** Sesión de carga para subir directo desde el navegador. */
export const crearSesionCarga = async (carpeta, nombreArchivo) => {
    const drive = cfg().biblioteca;
    const ruta = `/drives/${drive}/root:/${codificar(`${carpeta}/${nombreArchivo}`)}:/createUploadSession`;
    const cuerpo = { item: { "@microsoft.graph.conflictBehavior": "fail", name: nombreArchivo } };
    try {
        return await graph("POST", ruta, cuerpo);
    } catch (e) {
        if (e.status !== 404) throw e;
        await asegurarCarpeta(carpeta);
        return graph("POST", ruta, cuerpo);
    }
};

/** El archivo según SharePoint (incluye @microsoft.graph.downloadUrl temporal). */
export const obtenerArchivo = async (itemId) => graph("GET", `/drives/${cfg().biblioteca}/items/${encodeURIComponent(itemId)}`);

/** A la papelera de reciclaje del sitio. */
export const eliminarArchivo = async (itemId) => graph("DELETE", `/drives/${cfg().biblioteca}/items/${encodeURIComponent(itemId)}`);

/** Diagnóstico: datos de la biblioteca. */
export const infoBiblioteca = async () => graph("GET", `/drives/${cfg().biblioteca}?$select=id,name,webUrl,driveType`);

/** Uso interno de los scripts. */
export const _graph = graph;
export const _asegurarCarpeta = asegurarCarpeta;
