import jwt from "jsonwebtoken";
import crypto from "crypto";
import {
    sharepointConfigurado,
    nombreAlmacenamiento,
    rutaEvidencias,
    crearSesionCarga,
    obtenerArchivo,
    idBiblioteca
} from "../utils/sharepoint.js";
import { LIMITES, TIPOS, MIME_PERMITIDOS } from "../middlewares/evidencias.middleware.js";
import { ErrorEvidencia } from "./despachoEvidencias.controller.js";
import m from "../models/recepcionEvidencias.model.js";

// ============================================================================
// EVIDENCIA DE RECEPCIÓN · mismo flujo que el asistente de despacho
// ============================================================================
//   1. POST /recepciones/evidencias/sesion   (una por foto)
//        { id_lote, grupo, mime_type, tamano_bytes, nombre_original }
//      → upload_url + token_carga (firmado)
//   2. El navegador sube la foto a upload_url (R2 o SharePoint).
//   3. POST /recepciones/lote          { ..., evidencias: [{ token_carga, item_id }] }  grupo 1
//      POST /recepciones/no-planeada   { ..., evidencias: [...] }                       grupo 2
//      El controller verifica ANTES de la transacción y registra DENTRO.
//
// REGLAS
//   · Exactamente 4 fotos por grupo, en TODOS los casos (Completa, Parcial,
//     No llegó). Aplica a preenfríos y cajas temporales.
//   · Solo fotos. Cámara en vivo o galería.
//   · Una foto no se puede usar dos veces (UNIQUE en la tabla).
//
// Carpeta: Recepciones/<año>/lote-<id_lote>/Planeado | No-planeado
// ============================================================================

export const PROPOSITO_EV_RECEPCION = "evidencia_recepcion";
export const GRUPOS = { PLANEADO: 1, NO_PLANEADO: 2 };
export const FOTOS_POR_GRUPO = 4;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const carpetaDe = (anio, id_lote, grupo) =>
    rutaEvidencias("Recepciones", anio, `lote-${id_lote}`, grupo === GRUPOS.NO_PLANEADO ? "No-planeado" : "Planeado");

const textoGrupo = (grupo) => (grupo === GRUPOS.NO_PLANEADO ? "de lo no planeado" : "de la recepción");

// ----------------------------------------------------------------------------
// Validación de la solicitud de sesión
// ----------------------------------------------------------------------------
export const validarSesionEvidenciaRecepcion = (req, res, next) => {
    const b = req.body ?? {};
    const id_lote = String(b.id_lote ?? "");
    if (!UUID.test(id_lote)) return res.status(400).json({ error: "Identificador de lote inválido" });

    const grupo = Number(b.grupo);
    if (![GRUPOS.PLANEADO, GRUPOS.NO_PLANEADO].includes(grupo)) {
        return res.status(400).json({ error: "Grupo inválido: 1 planeado o 2 no planeado" });
    }

    const mime = String(b.mime_type ?? "").toLowerCase().trim();
    if (!MIME_PERMITIDOS[TIPOS.FOTO][mime]) {
        return res.status(400).json({
            error: `La evidencia de recepción solo acepta fotos: ${Object.keys(MIME_PERMITIDOS[TIPOS.FOTO]).join(", ")}`
        });
    }

    const tamano = Number(b.tamano_bytes);
    if (!Number.isInteger(tamano) || tamano <= 0) return res.status(400).json({ error: "Tamaño de archivo inválido" });
    if (tamano > LIMITES.FOTO_BYTES) {
        return res.status(400).json({
            error: `La foto pesa ${(tamano / 1048576).toFixed(1)} MB y el máximo es ${LIMITES.FOTO_BYTES / 1048576} MB`
        });
    }

    const nombre = b.nombre_original ? String(b.nombre_original).trim().slice(0, 255) : null;
    req.body = {
        id_lote,
        grupo,
        mime_type: mime,
        extension: MIME_PERMITIDOS[TIPOS.FOTO][mime],
        tamano_bytes: tamano,
        nombre_original: nombre
    };
    next();
};

// ----------------------------------------------------------------------------
// POST /api/preenfrio/recepciones/evidencias/sesion
// ----------------------------------------------------------------------------
const crearSesion = async (req, res) => {
    try {
        if (!sharepointConfigurado()) {
            return res.status(503).json({
                error: `El almacenamiento de evidencias (${nombreAlmacenamiento()}) no está configurado en el servidor.`
            });
        }
        const d = req.body;
        const anio = String(new Date().getFullYear());
        const carpeta = carpetaDe(anio, d.id_lote, d.grupo);
        const sello = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
        const prefijo = d.grupo === GRUPOS.NO_PLANEADO ? "RECEP-NP" : "RECEP";
        const nombre_archivo = `${prefijo}_${sello}_${crypto.randomBytes(3).toString("hex")}.${d.extension}`;

        const sesion = await crearSesionCarga(carpeta, nombre_archivo);

        const token_carga = jwt.sign(
            {
                proposito: PROPOSITO_EV_RECEPCION,
                id_carga: crypto.randomUUID(),
                id_lote: d.id_lote,
                grupo: d.grupo,
                tipo_archivo: TIPOS.FOTO,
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
        console.error("Error al preparar la evidencia de recepción:", error);
        if (error.status) {
            return res.status(502).json({ error: `No se pudo preparar la carga en ${nombreAlmacenamiento()}: ${error.message}` });
        }
        res.status(500).json({ error: "Error al preparar la carga de la evidencia" });
    }
};

// ----------------------------------------------------------------------------
// Verificación · la llama el controller de recepciones ANTES de la transacción
// ----------------------------------------------------------------------------
// Devuelve [{ ...datosDelToken, item_id, archivo, mime_real }].
// Lanza ErrorEvidencia si algo no cuadra. No borra archivos.
export const verificarEvidenciasRecepcion = async (evidencias, { id_usuario, grupo }) => {
    const lista = Array.isArray(evidencias) ? evidencias : [];
    const almacen = nombreAlmacenamiento();

    if (lista.length !== FOTOS_POR_GRUPO) {
        throw new ErrorEvidencia(
            `Faltan las fotos ${textoGrupo(grupo)}: son ${FOTOS_POR_GRUPO} obligatorias y llegaron ${lista.length}.`,
            400
        );
    }
    if (!sharepointConfigurado()) {
        throw new ErrorEvidencia(`El almacenamiento de evidencias (${almacen}) no está configurado en el servidor.`, 503);
    }

    const listas = [];
    const problemas = [];
    const vistos = new Set();
    let lote = null;

    for (const [i, e] of lista.entries()) {
        const et = `Foto ${i + 1}`;
        let datos;
        try {
            datos = jwt.verify(e.token_carga, process.env.JWT_SECRET);
        } catch {
            problemas.push(`${et}: el comprobante caducó o es inválido`);
            continue;
        }
        if (datos.proposito !== PROPOSITO_EV_RECEPCION || !datos.id_carga) {
            problemas.push(`${et}: comprobante inválido`);
            continue;
        }
        if (Number(datos.id_usuario) !== Number(id_usuario)) {
            problemas.push(`${et}: la subió otro usuario`);
            continue;
        }
        if (Number(datos.grupo) !== Number(grupo)) {
            problemas.push(`${et}: es ${textoGrupo(Number(datos.grupo))}, no ${textoGrupo(grupo)}`);
            continue;
        }
        if (vistos.has(e.item_id)) {
            problemas.push(`${et}: viene repetida`);
            continue;
        }
        vistos.add(e.item_id);
        lote = lote ?? datos.id_lote;
        if (datos.id_lote !== lote) {
            problemas.push(`${et}: es de otra recepción`);
            continue;
        }

        let archivo;
        try {
            archivo = await obtenerArchivo(e.item_id);
        } catch (err) {
            problemas.push(
                err.status === 404 ? `${et}: ${almacen} no encuentra el archivo (¿terminó de subirse?)` : `${et}: no se pudo verificar en ${almacen}`
            );
            continue;
        }
        if (archivo.name !== datos.nombre_archivo) {
            problemas.push(`${et}: el nombre no coincide con el autorizado`);
            continue;
        }
        const rutaPadre = decodeURIComponent(archivo.parentReference?.path ?? "");
        const mimeReal = String(archivo.file?.mimeType ?? "").toLowerCase();
        if (!rutaPadre.endsWith(`root:/${datos.carpeta}`)) problemas.push(`${et}: no está en la carpeta autorizada`);
        if (Number(archivo.size) <= 0 || Number(archivo.size) > LIMITES.FOTO_BYTES) problemas.push(`${et}: excede el tamaño máximo`);
        if (mimeReal && mimeReal !== "application/octet-stream" && !mimeReal.startsWith("image/")) {
            problemas.push(`${et}: no es una foto`);
        }
        listas.push({ ...datos, item_id: e.item_id, archivo, mime_real: mimeReal });
    }

    if (problemas.length) {
        throw new ErrorEvidencia(`Se rechazaron las fotos ${textoGrupo(grupo)}: ${problemas.slice(0, 6).join("; ")}. Vuelve a tomarlas.`);
    }
    return listas;
};

// ----------------------------------------------------------------------------
// Registro · DENTRO de la transacción de la recepción
// ----------------------------------------------------------------------------
export const registrarEvidenciasRecepcion = async (client, listas, { ids_produccion, ids_recepcion, id_camara, id_usuario }) => {
    const usadas = await m.yaRegistrados(client, listas.map((x) => x.item_id));
    if (usadas.length) {
        throw new ErrorEvidencia("Alguna foto ya está registrada en otra recepción. Vuelve a tomarlas.");
    }
    const drive = idBiblioteca();
    for (const x of listas) {
        await m.crear(client, {
            id_lote: x.id_lote,
            grupo: Number(x.grupo),
            ids_produccion: ids_produccion.map(Number),
            ids_recepcion: (ids_recepcion ?? []).map(Number),
            id_camara: id_camara === null || id_camara === undefined ? null : Number(id_camara),
            nombre_archivo: x.archivo.name,
            nombre_original: x.nombre_original ?? null,
            mime_type: x.mime_real || x.mime_type,
            tamano_bytes: Number(x.archivo.size),
            sharepoint_drive_id: drive,
            sharepoint_item_id: x.item_id,
            token_carga_id: x.id_carga,
            id_usuario
        });
    }
    return listas.length;
};

// ----------------------------------------------------------------------------
// Consulta
// ----------------------------------------------------------------------------
const fueraDeAlcance = (req, idCamara) =>
    Array.isArray(req.camaras) && idCamara !== null && idCamara !== undefined && !req.camaras.includes(Number(idCamara));

// GET /recepciones/evidencias/produccion/:id_produccion
const listar = async (req, res) => {
    try {
        const id = Number(req.params.id_produccion);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Línea inválida" });
        const filas = (await m.listarPorProduccion(id)).filter((f) => !fueraDeAlcance(req, f.id_camara));
        res.status(200).json({ fotos_por_grupo: FOTOS_POR_GRUPO, evidencias: filas });
    } catch (error) {
        console.error("Error al listar evidencias de recepción:", error);
        res.status(500).json({ error: "Error al obtener las evidencias de la recepción" });
    }
};

// GET /recepciones/evidencias/archivo/:id_evidencia/url
const obtenerUrl = async (req, res) => {
    try {
        const id = Number(req.params.id_evidencia);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Evidencia inválida" });
        if (!sharepointConfigurado()) {
            return res.status(503).json({ error: `El almacenamiento de evidencias (${nombreAlmacenamiento()}) no está configurado.` });
        }
        const ev = await m.getById(id);
        if (!ev) return res.status(404).json({ error: "Evidencia no encontrada" });
        if (fueraDeAlcance(req, ev.id_camara)) return res.status(403).json({ error: "No tienes acceso a esa evidencia" });

        const archivo = await obtenerArchivo(ev.sharepoint_item_id);
        const url = archivo["@microsoft.graph.downloadUrl"];
        if (!url) return res.status(502).json({ error: "El almacenamiento no devolvió un enlace de descarga" });
        res.status(200).json({ url, nombre_archivo: ev.nombre_archivo, mime_type: ev.mime_type, tipo_archivo: 1 });
    } catch (error) {
        console.error("Error al obtener el enlace de la evidencia de recepción:", error);
        if (error.status === 404) return res.status(410).json({ error: "El archivo ya no existe en el almacenamiento" });
        res.status(500).json({ error: "Error al obtener el enlace de la evidencia" });
    }
};

export const recepcionEvidenciasController = { crearSesion, listar, obtenerUrl };
