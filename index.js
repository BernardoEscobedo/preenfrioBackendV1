import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { db } from "./database/connection.database.js";
import { sharepointConfigurado, nombreAlmacenamiento, usaR2 } from "./utils/sharepoint.js";
import authRouter from "./routes/auth.route.js";
import empleadosRouter from "./routes/empleados.route.js";
import usuariosRouter from "./routes/usuarios.route.js";
import camarasRouter from "./routes/camaras.route.js";
import productoresRouter from "./routes/productores.route.js";
import fincasRouter from "./routes/fincas.route.js";
import skuRouter from "./routes/sku.route.js";
import cedisRouter from "./routes/cedis.route.js";
import transportesRouter from "./routes/transportes.route.js";
import lineasFleterasRouter from "./routes/lineasFleteras.route.js";
import operadoresRouter from "./routes/operadores.route.js";
import tractocamionesRouter from "./routes/tractocamiones.route.js";
import cajasRefrigeradasRouter from "./routes/cajasRefrigeradas.route.js";
import produccionRouter from "./routes/produccion.route.js";
import recepcionesRouter from "./routes/recepciones.route.js";
import ocupacionesRouter from "./routes/ocupaciones.route.js";
import movimientosRouter from "./routes/movimientos.route.js";
import despachosRouter from "./routes/despachos.route.js";
import bloquesRouter from "./routes/bloques.route.js";
import pulpeosRouter from "./routes/pulpeos.route.js";
import mantenimientosRouter from "./routes/mantenimientos.route.js";
import evidenciasRouter from "./routes/evidencias.route.js";
import evidenciasR2Router from "./routes/evidenciasR2.route.js";
import bajasRouter from "./routes/bajas.route.js";
import produccionImportacionRouter from "./routes/produccionImportacion.route.js";
import tarimasRouter from "./routes/tarimas.route.js";
import { middlewareActivarProgramados, iniciarActivadorProgramados } from "./utils/mantenimientosProgramados.js";
import temporalesRouter from "./routes/temporales.route.js";
import packingRouter from "./routes/packing.route.js";
import zonasRouter from "./routes/zonas.route.js";
import fletesPlaneadosRouter from "./routes/fletesPlaneados.route.js";
import tarifasRouter from "./routes/tarifas.route.js";
import motivosRouter from "./routes/motivos.route.js";
import costosTransporteRouter from "./routes/costosTransporte.route.js";
import permisosRouter from "./routes/permisos.route.js";
import despachoEvidenciasRouter from "./routes/despachoEvidencias.route.js";

// ============================================================================
// VERIFICACIÓN DE ARRANQUE
// ============================================================================
// Sin JWT_SECRET todo respondería "Token inválido" y parecería un problema
// de sesión. Es mejor que el servidor no arranque y lo diga claro.
if (!process.env.JWT_SECRET) {
    console.error("❌ Falta la variable de entorno JWT_SECRET. El servidor no puede arrancar sin ella.");
    process.exit(1);
}

const esProduccion = process.env.NODE_ENV === "production";
if (Buffer.byteLength(process.env.JWT_SECRET, "utf8") < 32) {
    if (esProduccion) {
        console.error("❌ JWT_SECRET debe tener al menos 32 bytes en producción. Usa un secreto aleatorio.");
        process.exit(1);
    }
    console.warn("⚠️ JWT_SECRET corto: reemplázalo por un secreto aleatorio antes de producción.");
}

// El almacenamiento de evidencias es opcional para arrancar: sin él todo
// funciona menos las evidencias, que responden 503 con un mensaje claro.
//   ALMACENAMIENTO=r2          → R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
//   ALMACENAMIENTO=sharepoint  → SP_TENANT_ID, SP_CLIENT_ID, SP_CLIENT_SECRET, SP_DRIVE_ID
if (!sharepointConfigurado()) {
    console.warn(
        usaR2()
            ? "⚠️  Cloudflare R2 no configurado (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET): las evidencias estarán deshabilitadas."
            : "⚠️  SharePoint no configurado (SP_TENANT_ID, SP_CLIENT_ID, SP_CLIENT_SECRET, SP_DRIVE_ID): las evidencias estarán deshabilitadas."
    );
}

const app = express();
const PORT = Number(process.env.PORT || 3000);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error("PORT debe ser un entero entre 1 y 65535.");
}

// Solo confiar en proxies cuya topología se haya verificado.
// Local/directo: 0. En hosting, configurar el número real de saltos confiables.
const saltosProxy = Number(process.env.TRUST_PROXY_HOPS ?? "0");
if (!Number.isSafeInteger(saltosProxy) || saltosProxy < 0) {
    throw new Error("TRUST_PROXY_HOPS debe ser un entero no negativo.");
}
app.set("trust proxy", saltosProxy === 0 ? false : saltosProxy);

// ============================================================================
// MIDDLEWARES GLOBALES
// ============================================================================

// API consumida desde otro origen; también devuelve recursos de evidencias.
// CORP cross-origin evita bloquear esos recursos; CORS y los guards siguen vigentes.
app.use(helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    strictTransportSecurity: esProduccion ? undefined : false
}));

// CORS: varios orígenes separados por coma en el .env, SIN comillas.
//   CORS_ORIGIN=http://localhost:5173,http://192.168.1.50:5173
const origenesPermitidos = (process.env.CORS_ORIGIN || "http://localhost:5173")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

if (esProduccion && !process.env.CORS_ORIGIN?.trim()) {
    throw new Error("Define CORS_ORIGIN con el origen HTTPS del frontend en producción.");
}
for (const origen of origenesPermitidos) {
    let url;
    try { url = new URL(origen); } catch { throw new Error("CORS_ORIGIN contiene un origen inválido."); }
    if (url.origin !== origen || !["http:", "https:"].includes(url.protocol) ||
        (esProduccion && url.protocol !== "https:")) {
        throw new Error("CORS_ORIGIN debe contener orígenes exactos, sin rutas ni barra final; HTTPS en producción.");
    }
}
if (!origenesPermitidos.length) throw new Error("CORS_ORIGIN no contiene orígenes válidos.");

app.use(
    cors({
        origin: (origin, callback) => {
            if (!origin) return callback(null, true);
            if (origenesPermitidos.includes(origin)) return callback(null, true);
            callback(new Error(`Origen no permitido por CORS: ${origin}`));
        },
        credentials: true
    })
);

// 10mb pensando en cargas masivas de producción desde Excel. Las fotos y
// videos van directo a SharePoint o, con R2, por pedazos a
// /evidencias-r2 (ruta con su propio lector de binario).
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// ============================================================================
// RUTAS
// ============================================================================
const API = "/api/preenfrio";

// Health y autenticación no dependen del activador de mantenimientos.
app.get(`${API}/health`, (req, res) => {
    res.status(200).json({
        estado: "ok",
        servicio: "Preenfrío API",
        version: "3.0",
        almacenamiento: nombreAlmacenamiento(),
        almacenamiento_configurado: sharepointConfigurado(),
        hora: new Date().toISOString()
    });
});

// /health comprueba el proceso; /ready comprueba disponibilidad de la BD.
app.get(`${API}/ready`, async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        await db.query({ text: "SELECT 1", query_timeout: 5000 });
        return res.status(200).json({ estado: "ok", database: "conectada" });
    } catch (error) {
        console.error("[ready] PostgreSQL no disponible:", error.code ?? error.message);
        return res.status(503).json({ estado: "no disponible", database: "no disponible" });
    }
});

app.use(`${API}/auth`, authRouter);

// Activar mantenimientos vencidos antes de las rutas operativas.
app.use(API, middlewareActivarProgramados);

app.use(`${API}/empleados`, empleadosRouter);
app.use(`${API}/usuarios`, usuariosRouter);
app.use(`${API}/camaras`, camarasRouter);
app.use(`${API}/productores`, productoresRouter);
app.use(`${API}/fincas`, fincasRouter);
app.use(`${API}/sku`, skuRouter);
app.use(`${API}/cedis`, cedisRouter);
app.use(`${API}/transportes`, transportesRouter);
app.use(`${API}/lineas-fleteras`, lineasFleterasRouter);
app.use(`${API}/operadores`, operadoresRouter);
app.use(`${API}/tractocamiones`, tractocamionesRouter);
app.use(`${API}/cajas-refrigeradas`, cajasRefrigeradasRouter);
app.use(`${API}/produccion`, produccionRouter);
app.use(`${API}/recepciones`, recepcionesRouter);
app.use(`${API}/ocupaciones`, ocupacionesRouter);
app.use(`${API}/movimientos`, movimientosRouter);
app.use(`${API}/despachos`, despachosRouter);
app.use(`${API}/bloques`, bloquesRouter);
app.use(`${API}/pulpeos`, pulpeosRouter);
app.use(`${API}/mantenimientos`, mantenimientosRouter);
app.use(`${API}/produccion-importacion`, produccionImportacionRouter);
app.use(`${API}/tarimas`, tarimasRouter);
app.use(`${API}/temporales`, temporalesRouter);
app.use(`${API}/packing`, packingRouter);
app.use(`${API}/zonas`, zonasRouter);
app.use(`${API}/permisos`, permisosRouter);
app.use(`${API}/evidencias-r2`, evidenciasR2Router);
app.use(`${API}/evidencias`, evidenciasRouter);
app.use(`${API}/bajas`, bajasRouter);
app.use(`${API}/despacho-evidencias`, despachoEvidenciasRouter);


// ==========================================
// MODULO DE COSTOS LOGISTICOS
// ==========================================

const costosLogisticosHabilitados =
    process.env.ENABLE_COSTOS_LOGISTICOS === "true";

if (costosLogisticosHabilitados) {

    app.use(`${API}/fletes-planeados`, fletesPlaneadosRouter);

    app.use(`${API}/tarifas`, tarifasRouter);

    app.use(`${API}/motivos-desviacion`, motivosRouter);

    app.use(`${API}/costos-transporte`, costosTransporteRouter);

}

// ==========================================
// ESTADO DEL MODULO
// ==========================================

console.log(
    `Costos Logísticos: ${
        costosLogisticosHabilitados
            ? "HABILITADO"
            : "DESHABILITADO"
    }`
);


// ============================================================================
// MANEJO DE ERRORES
// ============================================================================
app.use((req, res) => {
    res.status(404).json({
        error: `Ruta no encontrada: ${req.method} ${req.originalUrl}`
    });
});

app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === "entity.parse.failed") {
        return res.status(400).json({
            error: "El cuerpo de la petición no es un JSON válido"
        });
    }
    if (err.type === "entity.too.large") {
        return res.status(413).json({
            error: "La petición excede el tamaño permitido (10 MB)"
        });
    }
    if (err.message?.startsWith("Origen no permitido")) {
        return res.status(403).json({ error: err.message });
    }
    console.error("❌ Error no controlado:", err);
    res.status(500).json({
        error: "Error interno del servidor",
        detalle: process.env.NODE_ENV === "production" ? undefined : err.message
    });
});

// ============================================================================
// ARRANQUE
// ============================================================================
const server = app.listen(PORT, () => {
    console.log(`🚀 Servidor corriendo en puerto ${PORT}`);
    console.log(`   API:  http://localhost:${PORT}${API}`);
    console.log(`   CORS: ${origenesPermitidos.join(", ")}`);
    console.log(`   Evidencias: ${nombreAlmacenamiento()} · ${sharepointConfigurado() ? "configurado" : "NO configurado"}`);
});

const intervaloMantenimientos = iniciarActivadorProgramados();

// Cierre ordenado: dejar de recibir solicitudes, terminar las que están
// en curso y cerrar el pool. El límite evita un proceso detenido indefinidamente.
let cerrando = false;
const cerrarServidor = async (senal) => {
    if (cerrando) return;
    cerrando = true;
    console.log(`[servidor] ${senal}: iniciando cierre ordenado`);
    if (intervaloMantenimientos != null) clearInterval(intervaloMantenimientos);
    const limite = setTimeout(() => {
        console.error("[servidor] Se agotó el tiempo de cierre ordenado.");
        server.closeAllConnections?.();
        process.exit(1);
    }, 25000);
    limite.unref?.();
    try {
        await new Promise((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
            server.closeIdleConnections?.();
        });
        await db.end();
        clearTimeout(limite);
        process.exit(0);
    } catch (error) {
        clearTimeout(limite);
        console.error("[servidor] Error durante el cierre:", error.message);
        process.exit(1);
    }
};
process.once("SIGTERM", () => void cerrarServidor("SIGTERM"));
process.once("SIGINT", () => void cerrarServidor("SIGINT"));
