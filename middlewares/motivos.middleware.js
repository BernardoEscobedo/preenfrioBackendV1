// ============================================================================
// PERMISOS Y VALIDACIONES · MOTIVOS DE DESVIACIÓN
// ============================================================================
// Mismo permiso que tarifas (roles.tarifas → req.rol.tarifas):
//   autorizar  admin y gerente de logística   ven y editan
//   capturar   coordinadores de transporte     solo consultan
//   ver        analista de logística           solo consulta
// Si req.rol no viene, se usa el id_role como respaldo.
// ============================================================================

const RESPALDO = { 1: "autorizar", 5: "capturar", 6: "capturar", 7: "capturar", 8: "autorizar", 9: "ver" };
const permiso = (req) => req.rol?.tarifas ?? RESPALDO[Number(req.id_role)] ?? null;

export const puedeVerMotivos = (req, res, next) => {
    const p = permiso(req);
    if (!["autorizar", "capturar", "ver"].includes(p)) {
        return res.status(403).json({ error: "No tienes acceso a los motivos de desviación" });
    }
    req.puedeEditarMotivos = p === "autorizar";
    next();
};

export const puedeEditarMotivos = (req, res, next) =>
    req.puedeEditarMotivos ? next() : res.status(403).json({ error: "Tu rol solo consulta los motivos" });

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
