import { tienePermiso } from "./jwt.middleware.js";

// ============================================================================
// PERMISOS Y VALIDACIONES · MOTIVOS DE DESVIACIÓN
// ============================================================================
// v4.1 · PERMISOS POR USUARIO (antes: roles.tarifas + respaldo por id_role)
//   Claves propias del catálogo (las asigna el admin con el candado):
//     ver     cat_motivos.ver | cat_motivos.editar | cat_motivos.baja
//     editar  cat_motivos.editar   crear, renombrar y enlazar
//     baja    cat_motivos.baja     dar de baja / reactivar y borrar
//   El administrador pasa siempre.
//
// Banderas para el front (el controller las manda en el listado):
//   req.puedeEditarMotivos  → puede_editar  (Nuevo, Editar, Enlazar)
//   req.puedeBajaMotivos    → puede_baja    (Baja/Reactivar, Borrar)
// Cada ruta de escritura vuelve a revisar su clave exacta.
// ============================================================================
const VER = ["cat_motivos.ver", "cat_motivos.editar", "cat_motivos.baja"];
const alguno = (req, claves) => claves.some((c) => tienePermiso(req, c));

export const puedeVerMotivos = (req, res, next) => {
    if (!req.permisos) return res.status(401).json({ error: "Sesión no válida" });
    if (!alguno(req, VER)) {
        return res.status(403).json({ error: "No tienes acceso a los motivos de desviación. Pídelo al administrador." });
    }
    req.puedeEditarMotivos = tienePermiso(req, "cat_motivos.editar");
    req.puedeBajaMotivos = tienePermiso(req, "cat_motivos.baja");
    next();
};
export const puedeEditarMotivos = (req, res, next) =>
    tienePermiso(req, "cat_motivos.editar")
        ? next()
        : res.status(403).json({ error: "No tienes permiso para crear o editar motivos. Pídelo al administrador." });
export const puedeDarBajaMotivos = (req, res, next) =>
    tienePermiso(req, "cat_motivos.baja")
        ? next()
        : res.status(403).json({ error: "No tienes permiso para dar de baja o borrar motivos. Pídelo al administrador." });
const esId = (n) => Number.isInteger(n) && n > 0;
export const validarId = (req, res, next) => {
    const id = Number(req.params.id);
    if (!esId(id)) return res.status(400).json({ error: "Motivo inválido" });
    req.params.id = id;
    next();
};
const limpiarNombre = (v) => {
    if (typeof v !== "string") return null;
    const n = v.trim().replace(/\s+/g, " ").toUpperCase();
    return n.length >= 2 && n.length <= 100 ? n : null;
};
const limpiarIds = (v, max) => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || v.length > max) return null;
    const ids = [...new Set(v.map(Number))];
    return ids.every(esId) ? ids : null;
};
export const validarNuevo = (req, res, next) => {
    const b = req.body ?? {};
    const nivel = Number(b.nivel);
    if (![2, 3].includes(nivel)) return res.status(400).json({ error: "Solo se crean motivos de nivel 2 o 3" });
    const nombre = limpiarNombre(b.nombre);
    if (!nombre) return res.status(400).json({ error: "El nombre debe tener entre 2 y 100 caracteres" });
    const padres = limpiarIds(b.padres, 50);
    if (!padres) return res.status(400).json({ error: "Padres inválidos" });
    req.body = { nivel, nombre, padres };
    next();
};
export const validarEdicion = (req, res, next) => {
    const b = req.body ?? {};
    const nombre = limpiarNombre(b.nombre);
    if (!nombre) return res.status(400).json({ error: "El nombre debe tener entre 2 y 100 caracteres" });
    const padres = limpiarIds(b.padres, 50);
    if (!padres) return res.status(400).json({ error: "Padres inválidos" });
    req.body = { nombre, padres };
    next();
};
export const validarHijos = (req, res, next) => {
    const hijos = limpiarIds(req.body?.hijos, 500);
    if (!hijos) return res.status(400).json({ error: "Lista de motivos inválida" });
    req.body = { hijos };
    next();
};
export const validarEstado = (req, res, next) => {
    const estado = Number(req.body?.estado);
    if (![0, 1].includes(estado)) return res.status(400).json({ error: "Estado inválido" });
    req.body = { estado };
    next();
};
