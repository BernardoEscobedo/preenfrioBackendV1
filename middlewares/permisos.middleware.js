import m from "../models/permisos.model.js";

// ============================================================================
// PERMISOS · middlewares
// ============================================================================
// cargarPermisos       lee de la BD lo que puede el usuario de la sesión y lo
//                      deja en la petición:
//                        req.esAdmin   boolean
//                        req.permisos  Set de claves 'modulo.accion'
//                        req.zonas     zonas asignadas (admin: todas)
//                        req.camaras   cámaras asignadas (admin: todas)
// soloAdmin            solo el administrador
// requierePermiso(...) al menos una de las claves (el admin pasa siempre).
//                      Se usará ruta por ruta en la fase 2, por ejemplo:
//                        router.post("/", verifyToken, cargarPermisos,
//                                    requierePermiso("despachos.despachar"), ...)
//
// Se lee en cada petición (no del token): si el admin quita un permiso, deja
// de valer al instante, sin esperar a que el usuario vuelva a entrar.
// ============================================================================

export const cargarPermisos = async (req, res, next) => {
    try {
        if (!req.id_usuario) return res.status(401).json({ error: "Sesión no válida" });
        const a = await m.getAcceso(req.id_usuario);
        if (!a) return res.status(401).json({ error: "Tu usuario está dado de baja" });
        req.esAdmin = Boolean(a.es_admin);
        req.permisos = new Set(a.permisos ?? []);
        req.zonas = (a.zonas ?? []).map(Number);
        req.camaras = (a.camaras ?? []).map(Number);
        next();
    } catch (error) {
        console.error("Error al cargar permisos:", error);
        res.status(500).json({ error: "Error al validar tus permisos" });
    }
};

export const soloAdmin = (req, res, next) =>
    req.esAdmin ? next() : res.status(403).json({ error: "Solo el administrador puede hacer esto" });

export const requierePermiso =
    (...claves) =>
    (req, res, next) =>
        req.esAdmin || claves.some((c) => req.permisos?.has(c))
            ? next()
            : res.status(403).json({ error: "No tienes permiso para esta acción" });

// ----------------------------------------------------------------------------
// Validaciones
// ----------------------------------------------------------------------------
const esId = (n) => Number.isInteger(n) && n > 0;

export const validarId = (req, res, next) => {
    const id = Number(req.params.id);
    if (!esId(id)) return res.status(400).json({ error: "Usuario inválido" });
    req.params.id = id;
    next();
};

const lista = (v, max) => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > max) return null;
    const ids = [...new Set(v.map(Number))];
    return ids.every(esId) ? ids : null;
};

export const validarAsignacion = (req, res, next) => {
    const b = req.body ?? {};
    if (typeof b.es_admin !== "boolean") return res.status(400).json({ error: "Indica si es administrador" });
    const permisos = lista(b.permisos, 500);
    const zonas = lista(b.zonas, 20);
    const camaras = lista(b.camaras, 200);
    if (!permisos) return res.status(400).json({ error: "Permisos inválidos" });
    if (!zonas) return res.status(400).json({ error: "Zonas inválidas" });
    if (!camaras) return res.status(400).json({ error: "Cámaras inválidas" });
    req.body = { es_admin: b.es_admin, permisos, zonas, camaras };
    next();
};
