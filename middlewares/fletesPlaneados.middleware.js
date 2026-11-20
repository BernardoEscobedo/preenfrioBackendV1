// ============================================================================
// VALIDACIONES · FLETES PLANEADOS (BORRADOR) COLIMA
// ============================================================================
// Solo la FORMA de la petición. Las reglas de negocio van en el controlador
// y en la BD. Los filtros limpios se dejan en req.filtros (en Express 5
// req.query es de solo lectura).
// ============================================================================

// Administrador, coordinador de preenfríos y coordinador de transporte Colima
export const ROLES_FLETE_PLANEADO = [1, 2, 6];

const esId = (n) => Number.isInteger(n) && n > 0;
const esFecha = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const idOpcional = (v) => (v === undefined || v === null || v === "" ? null : Number(v));

const monto = (v) => {
    const n = Number(v);
    if (v === "" || v === null || v === undefined || !Number.isFinite(n) || n < 0 || n > 9999999999.99) return null;
    return Math.abs(Math.round(n * 100) - n * 100) < 1e-6 ? Math.round(n * 100) / 100 : null;
};

export const soloRolesFlete = (req, res, next) =>
    ROLES_FLETE_PLANEADO.includes(Number(req.id_role))
        ? next()
        : res.status(403).json({ error: "Solo los coordinadores planean el flete de Colima" });

export const validarId = (req, res, next) => {
    const id = Number(req.params.id);
    if (!esId(id)) return res.status(400).json({ error: "OC inválida" });
    req.params.id = id;
    next();
};

export const validarTarifa = (req, res, next) => {
    const id_cc = Number(req.query.id_cc);
    const fecha = String(req.query.fecha ?? "");
    if (!esId(id_cc)) return res.status(400).json({ error: "CEDIS inválido" });
    if (!esFecha(fecha)) return res.status(400).json({ error: "La fecha debe tener formato AAAA-MM-DD" });
    req.filtros = { id_cc, fecha };
    next();
};

export const validarFiltrosSinFlete = (req, res, next) => {
    const { semana, fecha_empaque } = req.query;
    const filtros = { semana: null, fecha_empaque: null };
    if (semana !== undefined && semana !== "") {
        const n = Number(semana);
        if (!Number.isInteger(n) || n < 1 || n > 53) {
            return res.status(400).json({ error: "La semana debe ser un entero entre 1 y 53" });
        }
        filtros.semana = n;
    }
    if (fecha_empaque !== undefined && fecha_empaque !== "") {
        if (!esFecha(String(fecha_empaque))) {
            return res.status(400).json({ error: "La fecha de empaque debe tener formato AAAA-MM-DD" });
        }
        filtros.fecha_empaque = String(fecha_empaque);
    }
    req.filtros = filtros;
    next();
};

export const validarFlete = (req, res, next) => {
    const b = req.body ?? {};

    if (!Array.isArray(b.ids) || b.ids.length === 0 || b.ids.length > 200) {
        return res.status(400).json({ error: "Selecciona entre 1 y 200 líneas de producción" });
    }
    const ids = b.ids.map(Number);
    if (ids.some((n) => !esId(n))) return res.status(400).json({ error: "Hay líneas de producción inválidas" });

    const id_linea_fletera = Number(b.id_linea_fletera);
    if (!esId(id_linea_fletera)) return res.status(400).json({ error: "Selecciona la línea fletera" });

    if (!esFecha(b.fecha)) return res.status(400).json({ error: "Indica la fecha de carga (AAAA-MM-DD)" });

    const montoViaje = monto(b.monto_viaje);
    if (montoViaje === null) return res.status(400).json({ error: "El monto del viaje debe ser 0 o mayor (máx. 2 decimales)" });

    const id_motivo_n2 = idOpcional(b.id_motivo_n2);
    const id_motivo_n3 = idOpcional(b.id_motivo_n3);
    if ((id_motivo_n2 !== null && !esId(id_motivo_n2)) || (id_motivo_n3 !== null && !esId(id_motivo_n3))) {
        return res.status(400).json({ error: "Motivo de desviación inválido" });
    }

    let justificacion = null;
    if (b.justificacion !== undefined && b.justificacion !== null) {
        if (typeof b.justificacion !== "string" || b.justificacion.trim().length > 500) {
            return res.status(400).json({ error: "La justificación no puede exceder 500 caracteres" });
        }
        justificacion = b.justificacion.trim() || null;
    }

    const conceptos = [];
    if (b.conceptos !== undefined && b.conceptos !== null) {
        if (!Array.isArray(b.conceptos) || b.conceptos.length > 20) {
            return res.status(400).json({ error: "Máximo 20 gastos adicionales" });
        }
        for (const [i, c] of b.conceptos.entries()) {
            const id_concepto = Number(c?.id_concepto);
            if (!esId(id_concepto)) return res.status(400).json({ error: `Adicional ${i + 1}: elige el concepto` });
            const m = monto(c.monto);
            if (m === null) return res.status(400).json({ error: `Adicional ${i + 1}: el monto debe ser 0 o mayor` });
            let comentario = null;
            if (c.comentario !== undefined && c.comentario !== null) {
                if (typeof c.comentario !== "string" || c.comentario.trim().length > 250) {
                    return res.status(400).json({ error: `Adicional ${i + 1}: comentario demasiado largo` });
                }
                comentario = c.comentario.trim() || null;
            }
            conceptos.push({ id_concepto, monto: m, comentario });
        }
    }

    req.body = {
        ids: [...new Set(ids)],
        id_linea_fletera,
        fecha: b.fecha,
        monto_viaje: montoViaje,
        id_motivo_n2,
        id_motivo_n3,
        justificacion,
        conceptos
    };
    next();
};
