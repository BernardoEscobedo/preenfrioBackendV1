import { tienePermiso } from "./jwt.middleware.js";

// ============================================================================
// PERMISOS Y VALIDACIONES · RUTAS Y TARIFAS
// ============================================================================
// v4.1 · PERMISOS POR USUARIO (antes: roles.tarifas + respaldo por id_role)
//   Claves propias del catálogo (las asigna el admin con el candado):
//     ver     cat_tarifas.ver | cat_tarifas.editar | cat_tarifas.baja
//     editar  cat_tarifas.editar   POST / (nueva) · PUT /:id (corregir)
//     baja    cat_tarifas.baja     PATCH /:id/terminar · DELETE /:id
//   El administrador pasa siempre.
//
// La ZONA la limita cargarAlcance (zonasActuales()): cada quien trabaja las
// zonas que tiene asignadas.
//
// Banderas para el front (el controller las manda en /catalogos):
//   req.puedeEditarTarifas  → puede_editar  (Nueva, Corregir, Nuevo monto)
//   req.puedeBajaTarifas    → puede_baja    (Terminar, Borrar)
// Cada ruta de escritura vuelve a revisar su clave exacta.
// Los filtros limpios van en req.filtros (Express 5: req.query es de solo lectura).
//
// tipo_unidad: 1 Sencillo · 2 Caja full (obligatorio al crear; no se corrige).
// ============================================================================
export const TIPOS_UNIDAD = [1, 2];

const VER = ["cat_tarifas.ver", "cat_tarifas.editar", "cat_tarifas.baja"];
const alguno = (req, claves) => claves.some((c) => tienePermiso(req, c));

export const puedeVerTarifas = (req, res, next) => {
    if (!req.permisos) return res.status(401).json({ error: "Sesión no válida" });
    if (!alguno(req, VER)) {
        return res.status(403).json({ error: "No tienes acceso a rutas y tarifas. Pídelo al administrador." });
    }
    req.puedeEditarTarifas = tienePermiso(req, "cat_tarifas.editar");
    req.puedeBajaTarifas = tienePermiso(req, "cat_tarifas.baja");
    next();
};
export const puedeEditarTarifas = (req, res, next) =>
    tienePermiso(req, "cat_tarifas.editar")
        ? next()
        : res.status(403).json({ error: "No tienes permiso para capturar o corregir tarifas. Pídelo al administrador." });
export const puedeDarBajaTarifas = (req, res, next) =>
    tienePermiso(req, "cat_tarifas.baja")
        ? next()
        : res.status(403).json({ error: "No tienes permiso para terminar o borrar tarifas. Pídelo al administrador." });
// ----------------------------------------------------------------------------
const esId = (n) => Number.isInteger(n) && n > 0;
const esFecha = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
export const validarId = (req, res, next) => {
    const id = Number(req.params.id);
    if (!esId(id)) return res.status(400).json({ error: "Tarifa inválida" });
    req.params.id = id;
    next();
};
export const validarFiltros = (req, res, next) => {
    const { id_zona, buscar } = req.query;
    const filtros = { id_zona: null, buscar: null };
    if (id_zona !== undefined && id_zona !== "") {
        const z = Number(id_zona);
        if (!esId(z)) return res.status(400).json({ error: "Zona inválida" });
        filtros.id_zona = z;
    }
    if (buscar !== undefined) {
        if (typeof buscar !== "string" || buscar.length > 100) return res.status(400).json({ error: "Búsqueda inválida" });
        filtros.buscar = buscar.trim() || null;
    }
    req.filtros = filtros;
    next();
};
const limpiarVigencia = (b) => {
    if (!esFecha(b.vigente_desde)) return { error: "Indica desde cuándo aplica (AAAA-MM-DD)" };
    let vigente_hasta = null;
    if (b.vigente_hasta !== undefined && b.vigente_hasta !== null && b.vigente_hasta !== "") {
        if (!esFecha(b.vigente_hasta)) return { error: "La fecha fin debe tener formato AAAA-MM-DD" };
        if (b.vigente_hasta < b.vigente_desde) return { error: "La fecha fin no puede ser antes del inicio" };
        vigente_hasta = b.vigente_hasta;
    }
    return { vigente_desde: b.vigente_desde, vigente_hasta };
};
const limpiarComunes = (b) => {
    const monto = Number(b.monto);
    if (!Number.isFinite(monto) || monto <= 0 || monto > 9999999999.99 || Math.abs(Math.round(monto * 100) - monto * 100) > 1e-6) {
        return { error: "El monto debe ser mayor a 0 (máx. 2 decimales)" };
    }
    const vig = limpiarVigencia(b);
    if (vig.error) return vig;
    let observaciones = null;
    if (b.observaciones !== undefined && b.observaciones !== null) {
        if (typeof b.observaciones !== "string" || b.observaciones.trim().length > 250) {
            return { error: "Las observaciones no pueden exceder 250 caracteres" };
        }
        observaciones = b.observaciones.trim() || null;
    }
    return { monto: Math.round(monto * 100) / 100, ...vig, observaciones };
};
export const validarNueva = (req, res, next) => {
    const b = req.body ?? {};
    const id_zona = Number(b.id_zona);
    const id_cc = Number(b.id_cc);
    const tipo_unidad = Number(b.tipo_unidad);
    if (!esId(id_zona)) return res.status(400).json({ error: "Elige la zona de origen" });
    if (!esId(id_cc)) return res.status(400).json({ error: "Elige el CEDIS destino" });
    if (!TIPOS_UNIDAD.includes(tipo_unidad)) return res.status(400).json({ error: "Elige el tipo de unidad (sencillo o caja full)" });
    const c = limpiarComunes(b);
    if (c.error) return res.status(400).json({ error: c.error });
    req.body = { id_zona, id_cc, tipo_unidad, ...c };
    next();
};
export const validarCorreccion = (req, res, next) => {
    const c = limpiarComunes(req.body ?? {});
    if (c.error) return res.status(400).json({ error: c.error });
    req.body = c;
    next();
};
export const validarTerminar = (req, res, next) => {
    const f = req.body?.vigente_hasta;
    if (!esFecha(f)) return res.status(400).json({ error: "Indica la fecha fin (AAAA-MM-DD)" });
    req.body = { vigente_hasta: f };
    next();
};
