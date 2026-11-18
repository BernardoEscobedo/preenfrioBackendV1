import { db } from "../database/connection.database.js";
import { sumarTemporales } from "../utils/alcanceTemporales.js";
import { correrConZona, ZONA_NUMERO } from "../utils/contextoZona.js";

// ============================================================================
// ALCANCE POR CÁMARA Y POR ZONA
// ============================================================================
// El personal de Doña Nelly no debe ver lo de Fortaleza, ni al revés. Quien
// tiene alcance total ve todas las plantas.
//
// v2 · EL ALCANCE TOTAL LO DECIDE EL ROL (roles.alcance_total)
//   Admin, coordinador de preenfrío, gerente y analista: todas las cámaras.
//   Coordinadores de transporte, supervisores y operativos: las cámaras que
//   tengan asignadas (fn_camaras_usuario).
//
// v3 · ZONA (empleados.zona: CHIAPAS / COLIMA / TABASCO)
//   Además de las cámaras, cada usuario ve solo la producción de fincas de
//   SU zona (fincas.zona 1/2/3). Admin, gerente y analista ven todas.
//   La zona se deja en req.zona y en el contexto de la petición
//   (utils/contextoZona.js), de donde la leen los modelos.
//
// VALORES DE req.camaras
//   null    → sin restricción
//   [1, 2]  → solo esas cámaras
//   []      → no ve nada (usuario sin asignación vigente)
//
// Requiere que verifyToken haya corrido antes (deja req.rol).
// ============================================================================

// Ven todas las zonas: admin, gerente y analista de logística
const ROLES_TODAS_LAS_ZONAS = [1, 8, 9];
// Ven también la producción SIN cámara de su zona: coordinadores de transporte
const ROLES_VEN_SIN_CAMARA = [5, 6, 7];

const zonaDelUsuario = async (id_usuario, id_role) => {
    if (ROLES_TODAS_LAS_ZONAS.includes(Number(id_role))) return null;
    const r = await db.query(
        `SELECT UPPER(TRIM(e.zona)) AS zona
         FROM usuarios u JOIN empleados e ON e.id_empleado = u.id_empleado
         WHERE u.id_usuario = $1`,
        [id_usuario]
    );
    const zona = ZONA_NUMERO[r.rows[0]?.zona];
    if (!zona) {
        console.warn(`[alcance] Usuario ${id_usuario} sin zona válida en su empleado: no verá producción.`);
        return 0; // ninguna finca tiene zona 0
    }
    return zona;
};

export const cargarAlcance = async (req, res, next) => {
    try {
        const id_usuario = req.id_usuario ?? req.usuario?.id_usuario ?? null;
        if (!id_usuario) {
            return res.status(401).json({ error: "No se pudo identificar al usuario de la sesión" });
        }

        req.zona = await zonaDelUsuario(id_usuario, req.id_role);
        const contexto = {
            zona: req.zona,
            verSinCamara: Boolean(req.rol?.alcance_total) || ROLES_VEN_SIN_CAMARA.includes(Number(req.id_role))
        };

        if (req.rol?.alcance_total) {
            req.camaras = null;
            req.alcanceTotal = true;
            return correrConZona(contexto, () => next());
        }

        const result = await db.query(`SELECT fn_camaras_usuario($1) AS camaras`, [id_usuario]);
        req.camaras = result.rows[0]?.camaras ?? [];
        req.alcanceTotal = false;

        if (req.camaras.length === 0) {
            console.warn(`[alcance] Usuario ${id_usuario} (rol ${req.id_role}) sin cámaras asignadas: no verá datos de cámara.`);
        }

        req.camaras = await sumarTemporales(req.camaras);
        correrConZona(contexto, () => next());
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
