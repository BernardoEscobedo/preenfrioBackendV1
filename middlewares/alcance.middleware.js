import { db } from "../database/connection.database.js";
import { sumarTemporales } from "../utils/alcanceTemporales.js";
import { correrConZona } from "../utils/contextoZona.js";

// ============================================================================
// ALCANCE POR CÁMARA Y POR ZONA (v5: permisos por usuario + zona de trabajo)
// ============================================================================
//   · Administrador: todas las zonas y todas las cámaras.
//   · Los demás: las ZONAS y CÁMARAS que el admin les asignó.
//
// ZONA DE TRABAJO: quien tiene más de una zona elige en el menú en cuál
// trabaja. El front la manda en cada petición como ?zona_activa=N. Si la zona
// es suya (o es admin), todo se acota a esa zona: datos y cámaras. Si no es
// suya o no viene, se ven todas sus zonas.
//
// Producción sin cámara la ve quien tiene "produccion.asignar_camara" o
// "produccion.planear_flete".
//
// VALORES DE req.camaras
//   null    → sin restricción (admin sin zona elegida)
//   [1, 2]  → solo esas cámaras (más sus cajas temporales)
//   []      → no ve nada
//
// Requiere verifyToken antes (deja req.esAdmin, req.permisos, req.zonas).
// ============================================================================

let zonasCache = null;
let zonasLeidas = 0;

// Zonas activas (cache de 5 minutos)
const zonasActivas = async () => {
    if (zonasCache === null || Date.now() - zonasLeidas > 5 * 60 * 1000) {
        const r = await db.query(`SELECT id_zona FROM zonas WHERE estado = 1 ORDER BY id_zona`);
        zonasCache = r.rows.map((x) => Number(x.id_zona));
        zonasLeidas = Date.now();
    }
    return zonasCache;
};

const PERMISOS_VEN_SIN_CAMARA = ["produccion.asignar_camara", "produccion.planear_flete"];

export const cargarAlcance = async (req, res, next) => {
    try {
        const id_usuario = req.id_usuario ?? req.usuario?.id_usuario ?? null;
        if (!id_usuario) {
            return res.status(401).json({ error: "No se pudo identificar al usuario de la sesión" });
        }

        const esAdmin = Boolean(req.esAdmin);
        const activas = await zonasActivas();
        let zonas = esAdmin ? null : [...new Set((req.zonas ?? []).map(Number))];

        // ---- Zona de trabajo elegida en el menú ----
        const elegida = Number(req.query?.zona_activa);
        const permitidas = zonas ?? activas;
        const zonaTrabajo = Number.isInteger(elegida) && permitidas.includes(elegida) ? elegida : null;
        if (zonaTrabajo !== null) zonas = [zonaTrabajo];

        // Una sola zona para lo que todavía la use
        let zona;
        if (zonas === null) zona = null;
        else if (zonas.length === 0) zona = 0;
        else if (zonas.length === 1) zona = zonas[0];
        else zona = zonas.length >= activas.length ? null : zonas[0];

        req.zona = zona;
        req.zonasAlcance = zonas;
        req.zonaTrabajo = zonaTrabajo;
        const contexto = {
            zona,
            zonas,
            verSinCamara: esAdmin || PERMISOS_VEN_SIN_CAMARA.some((p) => req.permisos?.has(p))
        };

        // ---- Cámaras ----
        if (esAdmin && zonaTrabajo === null) {
            req.camaras = null;
            req.alcanceTotal = true;
            return correrConZona(contexto, () => next());
        }

        let camaras;
        if (esAdmin) {
            const r = await db.query(`SELECT id_camara FROM camaras WHERE estado = 1 AND id_zona = $1`, [zonaTrabajo]);
            camaras = r.rows.map((x) => Number(x.id_camara));
        } else {
            const r = await db.query(`SELECT fn_camaras_usuario($1) AS camaras`, [id_usuario]);
            camaras = (r.rows[0]?.camaras ?? []).map(Number);
            if (zonaTrabajo !== null && camaras.length) {
                const f = await db.query(`SELECT id_camara FROM camaras WHERE id_camara = ANY($1::INT[]) AND id_zona = $2`, [
                    camaras,
                    zonaTrabajo
                ]);
                camaras = f.rows.map((x) => Number(x.id_camara));
            }
        }

        req.alcanceTotal = false;
        req.camaras = await sumarTemporales(camaras);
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
