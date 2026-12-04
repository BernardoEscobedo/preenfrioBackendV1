import jwt from "jsonwebtoken";
import crypto from "crypto";
import {
    sharepointConfigurado,
    nombreAlmacenamiento,
    rutaEvidencias,
    crearSesionCarga,
    obtenerArchivo,
    eliminarArchivo
} from "../utils/sharepoint.js";
import { LIMITES, TIPOS, MIME_PERMITIDOS } from "../middlewares/evidencias.middleware.js";

// ============================================================================
// EVIDENCIAS DEL ASISTENTE DE DESPACHO
// ============================================================================
// Las fotos se toman en el asistente y se guardan JUNTO con el despacho:
//
//   1. POST /despacho-evidencias/sesion   (una por archivo)
//        { id_lote, categoria, num_caja, tipo_archivo, mime_type,
//          tamano_bytes, nombre_original }
//      → upload_url + token_carga (firmado, con su comprobante id_carga)
//   2. El navegador sube el archivo a upload_url (SharePoint o R2).
//   3. POST /despachos/completo  { ..., evidencias: [{ token_carga, item_id }] }
//      El controller del despacho llama a verificarEvidencias ANTES de la
//      transacción y registra las evidencias DENTRO de ella. Si el despacho
//      no se guarda, se conservan hasta una limpieza segura de huérfanos.
//
// CATEGORÍAS
//   1 INOCUIDAD   fotos de la caja: exactamente 4 por caja aprobada
//   2 CARGA       fotos de la carga (mínimo MIN_FOTOS_CARGA, máximo 12)
//                 y 1 video opcional
//
// id_lote: un UUID que genera el asistente al abrirse; agrupa los archivos
// de un mismo despacho (el folio todavía no existe). Carpeta:
//   Despachos/<año>/lote-<id_lote>/Inocuidad-caja-1 | Carga
// ============================================================================

export const PROPOSITO_EV_DESPACHO = "evidencia_despacho";
export const CATEGORIAS = { INOCUIDAD: 1, CARGA: 2 };
export const REGLAS = {
    FOTOS_INOCUIDAD_POR_CAJA: 4,
    MIN_FOTOS_CARGA: 1,
    MAX_FOTOS_CARGA: 12,
    MAX_VIDEOS_CARGA: 1
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class ErrorEvidencia extends Error {
    constructor(mensaje, status = 409) {
        super(mensaje);
        this.status = status;
    }
}

const carpetaDe = (anio, id_lote, categoria, num_caja) =>
    rutaEvidencias(
        "Despachos",
        anio,
        `lote-${id_lote}`,
        categoria === CATEGORIAS.INOCUIDAD ? `Inocuidad-caja-${num_caja}` : "Carga"
    );

// ----------------------------------------------------------------------------
// Validación de la solicitud de sesión
// ----------------------------------------------------------------------------
export const validarSesionEvidencia = (req, res, next) => {
    const b = req.body ?? {};
    const id_lote = String(b.id_lote ?? "");
    if (!UUID.test(id_lote)) return res.status(400).json({ error: "Identificador de lote inválido" });

    const categoria = Number(b.categoria);
    if (![CATEGORIAS.INOCUIDAD, CATEGORIAS.CARGA].includes(categoria)) {
        return res.status(400).json({ error: "Categoría inválida: 1 inocuidad o 2 carga" });
    }

    const tipo = Number(b.tipo_archivo ?? TIPOS.FOTO);
    if (![TIPOS.FOTO, TIPOS.VIDEO].includes(tipo)) return res.status(400).json({ error: "Tipo de archivo inválido" });
    if (categoria === CATEGORIAS.INOCUIDAD && tipo !== TIPOS.FOTO) {
        return res.status(400).json({ error: "La inspección de inocuidad solo lleva fotos" });
    }

    let num_caja = null;
    if (categoria === CATEGORIAS.INOCUIDAD) {
        num_caja = Number(b.num_caja);
        if (![1, 2].includes(num_caja)) return res.status(400).json({ error: "Indica la caja (1 o 2)" });
    }

    const mime = String(b.mime_type ?? "").toLowerCase().trim();
    if (!MIME_PERMITIDOS[tipo][mime]) {
        return res.status(400).json({
            error: `Formato no permitido para ${tipo === TIPOS.FOTO ? "foto" : "video"}. Acepta: ${Object.keys(MIME_PERMITIDOS[tipo]).join(", ")}`
        });
    }

    const tamano = Number(b.tamano_bytes);
    const limite = tipo === TIPOS.FOTO ? LIMITES.FOTO_BYTES : LIMITES.VIDEO_BYTES;
    if (!Number.isInteger(tamano) || tamano <= 0) return res.status(400).json({ error: "Tamaño de archivo inválido" });
    if (tamano > limite) {
        return res.status(400).json({ error: `El archivo pesa ${(tamano / 1048576).toFixed(1)} MB y el máximo es ${limite / 1048576} MB` });
    }

    const nombre = b.nombre_original ? String(b.nombre_original).trim().slice(0, 255) : null;

    req.body = { id_lote, categoria, num_caja, tipo_archivo: tipo, mime_type: mime, extension: MIME_PERMITIDOS[tipo][mime], tamano_bytes: tamano, nombre_original: nombre };
    next();
};

// ----------------------------------------------------------------------------
// POST /api/preenfrio/despacho-evidencias/sesion
// ----------------------------------------------------------------------------
const crearSesion = async (req, res) => {
    try {
        if (!sharepointConfigurado()) {
            return res.status(503).json({ error: `El almacenamiento de evidencias (${nombreAlmacenamiento()}) no está configurado en el servidor.` });
        }
        const d = req.body;
        const anio = String(new Date().getFullYear());
        const carpeta = carpetaDe(anio, d.id_lote, d.categoria, d.num_caja);
        const sello = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
        const prefijo = d.categoria === CATEGORIAS.INOCUIDAD ? `INOC-C${d.num_caja}` : d.tipo_archivo === TIPOS.VIDEO ? "CARGA-VID" : "CARGA";
        const nombre_archivo = `${prefijo}_${sello}_${crypto.randomBytes(3).toString("hex")}.${d.extension}`;

        const sesion = await crearSesionCarga(carpeta, nombre_archivo);

        const token_carga = jwt.sign(
            {
                proposito: PROPOSITO_EV_DESPACHO,
                id_carga: crypto.randomUUID(),
                id_lote: d.id_lote,
                categoria: d.categoria,
                num_caja: d.num_caja,
                tipo_archivo: d.tipo_archivo,
                carpeta,
                nombre_archivo,
                nombre_original: d.nombre_original,
                mime_type: d.mime_type,
                id_usuario: req.id_usuario
            },
            process.env.JWT_SECRET,
            { expiresIn: "6h" }
        );

        res.status(201).json({ upload_url: sesion.uploadUrl, expira: sesion.expirationDateTime, nombre_archivo, token_carga });
    } catch (error) {
        console.error("Error al preparar la evidencia del despacho:", error);
        if (error.status) {
            return res.status(502).json({ error: `No se pudo preparar la carga en ${nombreAlmacenamiento()}: ${error.message}` });
        }
        res.status(500).json({ error: "Error al preparar la carga de la evidencia" });
    }
};

// ----------------------------------------------------------------------------
// Verificación (la llama el controller del despacho, ANTES de la transacción)
// ----------------------------------------------------------------------------
// Devuelve [{ ...datosDelToken, item_id, archivo }] listos para registrar.
// Lanza ErrorEvidencia si algo no cuadra. No elimina archivos: otro
// intento podría haberlos registrado en un despacho confirmado.
export const verificarEvidencias = async (evidencias, { id_usuario, tipo_unidad }) => {
    const almacen = nombreAlmacenamiento();
    if (!evidencias.length) {
        throw new ErrorEvidencia(
            `Faltan las evidencias: ${REGLAS.FOTOS_INOCUIDAD_POR_CAJA} fotos de inocuidad por caja y al menos ${REGLAS.MIN_FOTOS_CARGA} de la carga`,
            400
        );
    }
    if (!sharepointConfigurado()) throw new ErrorEvidencia(`El almacenamiento de evidencias (${almacen}) no está configurado en el servidor.`, 503);

    const listas = [];
    const problemas = [];
    const vistos = new Set();
    let lote = null;

    for (const [i, e] of evidencias.entries()) {
        const et = `Evidencia ${i + 1}`;
        let datos;
        try {
            datos = jwt.verify(e.token_carga, process.env.JWT_SECRET);
        } catch {
            problemas.push(`${et}: el comprobante caducó o es inválido`);
            continue;
        }
        if (datos.proposito !== PROPOSITO_EV_DESPACHO || !datos.id_carga) {
            problemas.push(`${et}: comprobante inválido`);
            continue;
        }
        if (Number(datos.id_usuario) !== Number(id_usuario)) {
            problemas.push(`${et}: la cargó otro usuario`);
            continue;
        }
        if (vistos.has(e.item_id)) {
            problemas.push(`${et}: viene repetida`);
            continue;
        }
        vistos.add(e.item_id);
        lote = lote ?? datos.id_lote;
        if (datos.id_lote !== lote) {
            problemas.push(`${et}: es de otro despacho`);
            continue;
        }

        let archivo;
        try {
            archivo = await obtenerArchivo(e.item_id);
        } catch (err) {
            problemas.push(err.status === 404 ? `${et}: ${almacen} no encuentra el archivo (¿terminó de subirse?)` : `${et}: no se pudo verificar en ${almacen}`);
            continue;
        }
        // Solo se toca un archivo si es exactamente el autorizado
        if (archivo.name !== datos.nombre_archivo) {
            problemas.push(`${et}: el nombre no coincide con el autorizado`);
            continue;
        }

        const rutaPadre = decodeURIComponent(archivo.parentReference?.path ?? "");
        const limite = datos.tipo_archivo === TIPOS.FOTO ? LIMITES.FOTO_BYTES : LIMITES.VIDEO_BYTES;
        const familia = datos.tipo_archivo === TIPOS.FOTO ? "image/" : "video/";
        const mimeReal = String(archivo.file?.mimeType ?? "").toLowerCase();
        const item = { ...datos, item_id: e.item_id, archivo, mime_real: mimeReal };
        listas.push(item);

        if (!rutaPadre.endsWith(`root:/${datos.carpeta}`)) problemas.push(`${et}: no está en la carpeta autorizada`);
        if (Number(archivo.size) <= 0 || Number(archivo.size) > limite) problemas.push(`${et}: excede el tamaño máximo`);
        if (mimeReal && mimeReal !== "application/octet-stream" && !mimeReal.startsWith(familia)) problemas.push(`${et}: el tipo de archivo no corresponde`);
    }

    // ---- Cupos y obligatorias ----
    if (!problemas.length) {
        for (let caja = 1; caja <= tipo_unidad; caja++) {
            const n = listas.filter((x) => x.categoria === CATEGORIAS.INOCUIDAD && Number(x.num_caja) === caja).length;
            if (n !== REGLAS.FOTOS_INOCUIDAD_POR_CAJA) {
                problemas.push(`Caja ${caja}: lleva ${n} foto(s) de inocuidad y deben ser ${REGLAS.FOTOS_INOCUIDAD_POR_CAJA}`);
            }
        }
        if (listas.some((x) => x.categoria === CATEGORIAS.INOCUIDAD && Number(x.num_caja) > tipo_unidad)) {
            problemas.push("Hay fotos de inocuidad de una caja que no viene en la unidad");
        }
        const fotosCarga = listas.filter((x) => x.categoria === CATEGORIAS.CARGA && x.tipo_archivo === TIPOS.FOTO).length;
        const videos = listas.filter((x) => x.categoria === CATEGORIAS.CARGA && x.tipo_archivo === TIPOS.VIDEO).length;
        if (fotosCarga < REGLAS.MIN_FOTOS_CARGA) problemas.push(`Falta(n) ${REGLAS.MIN_FOTOS_CARGA - fotosCarga} foto(s) de la carga`);
        if (fotosCarga > REGLAS.MAX_FOTOS_CARGA) problemas.push(`Máximo ${REGLAS.MAX_FOTOS_CARGA} fotos de la carga (llevas ${fotosCarga})`);
        if (videos > REGLAS.MAX_VIDEOS_CARGA) problemas.push(`Máximo ${REGLAS.MAX_VIDEOS_CARGA} video de la carga`);
    }

    if (problemas.length) {
        throw new ErrorEvidencia(`Se rechazaron las evidencias: ${problemas.slice(0, 6).join("; ")}. Vuelve a tomarlas.`);
    }
    return listas;
};

/** Función de bajo nivel: no usar en rechazos ni reintentos. Requiere
 * comprobar de forma segura que los archivos no estén registrados ni en uso. */
export const descartarEvidencias = async (listas) => {
    await Promise.all(
        (listas ?? []).map((x) => eliminarArchivo(x.item_id).catch((e) => console.error("No se pudo borrar la evidencia:", e.message)))
    );
};

export { ErrorEvidencia };
export const despachoEvidenciasController = { crearSesion };
