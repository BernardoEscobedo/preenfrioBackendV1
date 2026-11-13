import { db } from "../database/connection.database.js";
import { sumarTemporales } from "../utils/alcanceTemporales.js";

// ============================================================================
// ALCANCE POR CÁMARA
// ============================================================================
// El personal de Doña Nelly no debe ver lo de Fortaleza, ni al revés. Quien
// tiene alcance total ve todas las plantas.
//
// v2 · EL ALCANCE TOTAL LO DECIDE EL ROL (roles.alcance_total)
//   Admin, coordinador de preenfrío, gerente y analista: todas las cámaras.
//   Coordinadores de transporte, supervisores y operativos: las cámaras que
//   tengan asignadas (fn_camaras_usuario). A un coordinador de transporte se
//   le asignan las cámaras de su región.
//
// VALORES DE req.camaras
//   null    → sin restricción
//   [1, 2]  → solo esas cámaras
//   []      → no ve nada (usuario sin asignación vigente)
//
// Requiere que verifyToken haya corrido antes (deja req.rol).
// ============================================================================

export const cargarAlcance = async (req, res, next) => {
    try {
        const id_usuario = req.id_usuario ?? req.usuario?.id_usuario ?? null;
        if (!id_usuario) {
            return res.status(401).json({ error: "No se pudo identificar al usuario de la sesión" });
        }

        if (req.rol?.alcance_total) {
            req.camaras = null;
            req.alcanceTotal = true;
            return next();
        }

        const result = await db.query(`SELECT fn_camaras_usuario($1) AS camaras`, [id_usuario]);
        req.camaras = result.rows[0]?.camaras ?? [];
        req.alcanceTotal = false;

        if (req.camaras.length === 0) {
            console.warn(`[alcance] Usuario ${id_usuario} (rol ${req.id_role}) sin cámaras asignadas: no verá datos de cámara.`);
        }

        req.camaras = await sumarTemporales(req.camaras);
        next();
    } catch (error) {
        console.error("Error al cargar el alcance del usuario:", error);
        res.status(500).json({ error: "Error al determinar las cámaras del usuario" });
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
