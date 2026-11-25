import { db } from "../database/connection.database.js";
import { sumarTemporales } from "../utils/alcanceTemporales.js";
import { correrConZona } from "../utils/contextoZona.js";

// ============================================================================
// ALCANCE POR CÁMARA Y POR ZONA (v4: permisos por usuario)
// ============================================================================
// Ya no lo decide el rol:
//   · Administrador: todas las zonas y todas las cámaras.
//   · Los demás: las ZONAS y CÁMARAS que el admin les asignó (Usuarios ›
//     Permisos). Sin zonas no ven información operativa; sin cámaras no ven
//     datos de cámara.
//
// Producción sin cámara (para asignarle preenfrío o planear el flete): la
// ve quien tiene "produccion.asignar_camara" o "produccion.planear_flete".
//
// VALORES DE req.camaras
//   null    → sin restricción (admin)
//   [1, 2]  → solo esas cámaras (más sus cajas temporales)
//   []      → no ve nada
//
// Requiere verifyToken antes (deja req.esAdmin, req.permisos, req.zonas).
// ============================================================================

let zonasActivas = null;
let zonasLeidas = 0;

// Cuántas zonas activas hay (cache de 5 minutos)
const totalZonas = async () => {
    if (zonasActivas === null || Date.now() - zonasLeidas > 5 * 60 * 1000) {
        const r = await db.query(`SELECT COUNT(*)::INT AS n FROM zonas WHERE estado = 1`);
        zonasActivas = Number(r.rows[0]?.n ?? 0);
        zonasLeidas = Date.now();
    }
    return zonasActivas;
};

const PERMISOS_VEN_SIN_CAMARA = ["produccion.asignar_camara", "produccion.planear_flete"];

export const cargarAlcance = async (req, res, next) => {
    try {
        const id_usuario = req.id_usuario ?? req.usuario?.id_usuario ?? null;
        if (!id_usuario) {
            return res.status(401).json({ error: "No se pudo identificar al usuario de la sesión" });
        }

        const esAdmin = Boolean(req.esAdmin);
        const zonas = esAdmin ? null : [...new Set((req.zonas ?? []).map(Number))];

        // Una sola zona para los modelos que aún no manejan varias
        let zona;
        if (zonas === null) zona = null;
        else if (zonas.length === 0) zona = 0;
        else if (zonas.length >= (await totalZonas())) zona = null;
        else {
            zona = zonas[0];
            if (zonas.length > 1) {
                console.warn(`[alcance] Usuario ${id_usuario} con varias zonas (${zonas.join(", ")}): los módulos sin migrar solo filtran la zona ${zona}.`);
            }
        }
        if (zonas !== null && zonas.length === 0) {
            console.warn(`[alcance] Usuario ${id_usuario} sin zonas asignadas: no verá información operativa.`);
        }

        req.zona = zona;
        req.zonasAlcance = zonas;
        const contexto = {
            zona,
            zonas,
            verSinCamara: esAdmin || PERMISOS_VEN_SIN_CAMARA.some((p) => req.permisos?.has(p))
        };

        if (esAdmin) {
            req.camaras = null;
            req.alcanceTotal = true;
            return correrConZona(contexto, () => next());
        }

        const result = await db.query(`SELECT fn_camaras_usuario($1) AS camaras`, [id_usuario]);
        req.camaras = result.rows[0]?.camaras ?? [];
        req.alcanceTotal = false;

        if (req.camaras.length === 0) {
            console.warn(`[alcance] Usuario ${id_usuario} sin cámaras asignadas: no verá datos de cámara.`);
        }

        req.camaras = await sumarTemporales(req.camaras);
        correrConZona(contexto, () => next());
    } catch (error) {
        console.error("Error al cargar el alcance del usuario:", error);
        res.status(500).json({ error: "Error al determinar las zonas y cámaras del usuario" });
    }
};

/**
 * Valida que una cámara concreta esté dentro del alcance del usuario.
 * @param {String} origen  'params' | 'body'
 * @param {String} campo   por defecto 'id_camara'
 */
export const validarCamaraEnAlcance = (origen = "params", campo = "id_camara") => (req, res, next) => {
    if (req.alcanceTotal || req.camaras === null) return next();

    const fuente = origen === "body" ? req.body : req.params;
    const valor = fuente?.[campo];
    if (valor === undefined || valor === null || valor === "") return next();

    const id = Number(valor);
    if (isNaN(id)) return res.status(400).json({ error: `El campo "${campo}" debe ser numérico` });
    if (!req.camaras.includes(id)) return res.status(403).json({ error: "No tienes acceso a esa cámara" });
    next();
};

export default { cargarAlcance, validarCamaraEnAlcance };
