import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { S3Client, HeadObjectCommand, DeleteObjectCommand, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ErrorGraph } from "./sharepointGraph.js";

// ============================================================================
// CLOUDFLARE R2 · evidencias (fotos y videos)
// ============================================================================
// Mismas funciones que sharepointGraph.js para que los controllers no
// cambien. Lo elige utils/sharepoint.js cuando ALMACENAMIENTO=r2.
//
// VARIABLES (.env)
//   ALMACENAMIENTO=r2
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
//   URL_PUBLICA_API   dirección del backend como la ve el navegador
//                     (por defecto http://localhost:PUERTO)
//   R2_CARPETA_RAIZ   opcional · por defecto "Preenfrio/Evidencias"
//
// FLUJO DE CARGA (igual que SharePoint, para no tocar el frontend)
//   crearSesionCarga devuelve un uploadUrl que apunta a ESTE backend
//   (/api/preenfrio/evidencias-r2/carga/:token). El navegador manda ahí los
//   pedazos con Content-Range; se juntan en un archivo temporal y al llegar
//   el último se suben a R2. La respuesta final trae el "id" del archivo,
//   como la de SharePoint. El bucket queda PRIVADO: para ver una foto se
//   genera un enlace firmado que caduca en 15 minutos.
// ============================================================================

const cfg = () => ({
    cuenta: process.env.R2_ACCOUNT_ID,
    llave: process.env.R2_ACCESS_KEY_ID,
    secreto: process.env.R2_SECRET_ACCESS_KEY,
    bucket: process.env.R2_BUCKET,
    raiz: process.env.R2_CARPETA_RAIZ || "Preenfrio/Evidencias",
    base: (process.env.URL_PUBLICA_API || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, "")
});

export const configurado = () => {
    const c = cfg();
    return Boolean(c.cuenta && c.llave && c.secreto && c.bucket && process.env.JWT_SECRET);
};

export const idBiblioteca = () => `r2:${cfg().bucket}`;

let cliente = null;
const s3 = () => {
    if (!cliente) {
        const c = cfg();
        cliente = new S3Client({
            region: "auto",
            endpoint: `https://${c.cuenta}.r2.cloudflarestorage.com`,
            credentials: { accessKeyId: c.llave, secretAccessKey: c.secreto }
        });
    }
    return cliente;
};

// ----------------------------------------------------------------------------
// Rutas y llaves
// ----------------------------------------------------------------------------
const limpiar = (s) => String(s ?? "").replace(/["*:<>?/\\|#%]/g, "-").replace(/\s+/g, " ").trim() || "-";

/** "Preenfrio/Evidencias/Despachos/2026/1234" */
export const rutaEvidencias = (...partes) => [...cfg().raiz.split("/").filter(Boolean), ...partes].map(limpiar).join("/");

// El id que ve el sistema es la llave del objeto en base64url (sin "/")
const aId = (llave) => Buffer.from(llave, "utf8").toString("base64url");
const deId = (id) => Buffer.from(String(id), "base64url").toString("utf8");

const MIME = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    heic: "image/heic",
    heif: "image/heif",
    gif: "image/gif",
    mp4: "video/mp4",
    mov: "video/quicktime",
    m4v: "video/x-m4v",
    webm: "video/webm",
    "3gp": "video/3gpp"
};
const mimeDe = (nombre) => MIME[String(nombre).split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

/** Forma "Graph" que esperan los controllers */
const comoItem = (llave, tamano, mime) => {
    const partes = llave.split("/");
    const nombre = partes.pop();
    return {
        id: aId(llave),
        name: nombre,
        size: Number(tamano),
        file: { mimeType: mime || mimeDe(nombre) },
        parentReference: { path: `/drive/root:/${partes.join("/")}` },
        webUrl: null
    };
};

const errorR2 = (e, accion) => {
    const status = e?.$metadata?.httpStatusCode ?? (e?.name === "NotFound" || e?.name === "NoSuchKey" ? 404 : 502);
    return new ErrorGraph(status, `${accion}: ${e?.message ?? e}`, e?.name);
};

// ----------------------------------------------------------------------------
// Operaciones que usan los controllers
// ----------------------------------------------------------------------------
const PROPOSITO = "carga_r2";
const DURACION_H = 6;

/** Sesión de carga: el navegador manda los pedazos a este backend. */
export const crearSesionCarga = async (carpeta, nombreArchivo) => {
    const llave = `${carpeta}/${nombreArchivo}`;
    const token = jwt.sign({ proposito: PROPOSITO, llave }, process.env.JWT_SECRET, { expiresIn: `${DURACION_H}h` });
    return {
        uploadUrl: `${cfg().base}/api/preenfrio/evidencias-r2/carga/${token}`,
        expirationDateTime: new Date(Date.now() + DURACION_H * 3600 * 1000).toISOString()
    };
};

/** El archivo con un enlace de descarga temporal (15 min). */
export const obtenerArchivo = async (itemId) => {
    const llave = deId(itemId);
    let cabeza;
    try {
        cabeza = await s3().send(new HeadObjectCommand({ Bucket: cfg().bucket, Key: llave }));
    } catch (e) {
        throw errorR2(e, "No se encontró el archivo en R2");
    }
    const item = comoItem(llave, cabeza.ContentLength, cabeza.ContentType);
    item["@microsoft.graph.downloadUrl"] = await getSignedUrl(
        s3(),
        new GetObjectCommand({ Bucket: cfg().bucket, Key: llave, ResponseContentType: item.file.mimeType }),
        { expiresIn: 900 }
    );
    return item;
};

export const eliminarArchivo = async (itemId) => {
    try {
        await s3().send(new DeleteObjectCommand({ Bucket: cfg().bucket, Key: deId(itemId) }));
        return null;
    } catch (e) {
        throw errorR2(e, "No se pudo eliminar el archivo en R2");
    }
};

export const infoBiblioteca = async () => ({ id: idBiblioteca(), name: cfg().bucket, driveType: "r2" });

// ----------------------------------------------------------------------------
// Recepción de pedazos (PUT /api/preenfrio/evidencias-r2/carga/:token)
// ----------------------------------------------------------------------------
const MAX_TOTAL = 500 * 1024 * 1024;
const TEMPORALES = path.join(os.tmpdir(), "preenfrio-r2");
fs.mkdirSync(TEMPORALES, { recursive: true });

// Limpia cargas abandonadas (más viejas que la sesión)
const limpiarTemporales = () => {
    const limite = Date.now() - (DURACION_H + 1) * 3600 * 1000;
    for (const f of fs.readdirSync(TEMPORALES)) {
        const ruta = path.join(TEMPORALES, f);
        try {
            if (fs.statSync(ruta).mtimeMs < limite) fs.unlinkSync(ruta);
        } catch {
            /* otro proceso ya lo borró */
        }
    }
};
limpiarTemporales();
setInterval(limpiarTemporales, 3600 * 1000).unref();

export const recibirPedazo = async (req, res) => {
    let datos;
    try {
        datos = jwt.verify(req.params.token, process.env.JWT_SECRET);
        if (datos.proposito !== PROPOSITO) throw new Error();
    } catch {
        return res.status(401).json({ error: { code: "invalidToken", message: "La sesión de carga es inválida o caducó" } });
    }

    const rango = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(req.headers["content-range"] ?? ""));
    const cuerpo = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const temporal = path.join(TEMPORALES, `${crypto.createHash("sha256").update(req.params.token).digest("hex")}.part`);
    const llevamos = fs.existsSync(temporal) ? fs.statSync(temporal).size : 0;

    let inicio = 0;
    let fin = cuerpo.length - 1;
    let total = cuerpo.length;
    if (rango) {
        [inicio, fin, total] = rango.slice(1).map(Number);
    }

    if (total <= 0 || total > MAX_TOTAL) {
        return res.status(413).json({ error: { code: "tooLarge", message: "El archivo excede el tamaño permitido" } });
    }
    if (inicio !== llevamos) {
        return res.status(416).json({ error: { code: "invalidRange", message: "Pedazo fuera de orden" }, nextExpectedRanges: [`${llevamos}-`] });
    }
    if (fin - inicio + 1 !== cuerpo.length) {
        return res.status(400).json({ error: { code: "invalidRange", message: "El tamaño del pedazo no coincide con Content-Range" } });
    }

    fs.appendFileSync(temporal, cuerpo);

    if (fin + 1 < total) {
        return res.status(202).json({
            expirationDateTime: new Date(datos.exp * 1000).toISOString(),
            nextExpectedRanges: [`${fin + 1}-`]
        });
    }

    // Último pedazo: a R2
    try {
        const mime = mimeDe(datos.llave);
        await s3().send(
            new PutObjectCommand({
                Bucket: cfg().bucket,
                Key: datos.llave,
                Body: fs.createReadStream(temporal),
                ContentLength: total,
                ContentType: mime
            })
        );
        res.status(201).json(comoItem(datos.llave, total, mime));
    } catch (e) {
        console.error("Error al subir a R2:", e);
        res.status(502).json({ error: { code: "r2Error", message: `No se pudo guardar en R2: ${e.message}` } });
    } finally {
        fs.unlink(temporal, () => undefined);
    }
};
