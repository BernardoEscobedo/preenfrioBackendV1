// ============================================================================
// VALIDACIONES · FLETES PLANEADOS (BORRADOR) COLIMA
// ============================================================================
// Solo la FORMA de la petición. Las reglas de negocio van en el controlador
// y en la BD. Los filtros limpios se dejan en req.filtros (en Express 5
// req.query es de solo lectura).
//
// tipo_unidad: 1 Sencillo · 2 Caja full (obligatorio).
// adicionales: viajes adicionales (p. ej. LOCAL), cada uno con línea
// fletera, unidad, monto > 0, motivos y comentario. id_flete solo si ya
// existe (corrección).
// ============================================================================

// Administrador, coordinador de preenfríos y coordinador de transporte Colima
export const ROLES_FLETE_PLANEADO = [1, 2, 6];
const TIPOS_UNIDAD = [1, 2];

const esId = (n) => Number.isInteger(n) && n > 0;
const esFecha = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const idOpcional = (v) => (v === undefined || v === null || v === "" ? null : Number(v));

const monto = (v) => {
    const n = Number(v);
    if (v === "" || v === null || v === undefined || !Number.isFinite(n) || n < 0 || n > 9999999999.99) return null;
    return Math.abs(Math.round(n * 100) - n * 100) < 1e-6 ? Math.round(n * 100) / 100 : null;
};

const texto = (v, max) => {
    if (v === undefined || v === null) return { ok: true, valor: null };
    if (typeof v !== "string" || v.trim().length > max) return { ok: false };
    return { ok: true, valor: v.trim() || null };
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
    const tipo_unidad = Number(req.query.tipo_unidad);
    if (!esId(id_cc)) return res.status(400).json({ error: "CEDIS inválido" });
    if (!esFecha(fecha)) return res.status(400).json({ error: "La fecha debe tener formato AAAA-MM-DD" });
    if (!TIPOS_UNIDAD.includes(tipo_unidad)) return res.status(400).json({ error: "Tipo de unidad inválido" });
    req.filtros = { id_cc, fecha, tipo_unidad };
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

    const tipo_unidad = Number(b.tipo_unidad);
    if (!TIPOS_UNIDAD.includes(tipo_unidad)) return res.status(400).json({ error: "Elige el tipo de unidad (sencillo o caja full)" });

    if (!esFecha(b.fecha)) return res.status(400).json({ error: "Indica la fecha de carga (AAAA-MM-DD)" });

    const montoViaje = monto(b.monto_viaje);
    if (montoViaje === null) return res.status(400).json({ error: "El monto del viaje debe ser 0 o mayor (máx. 2 decimales)" });

    const id_motivo_n2 = idOpcional(b.id_motivo_n2);
    const id_motivo_n3 = idOpcional(b.id_motivo_n3);
    if ((id_motivo_n2 !== null && !esId(id_motivo_n2)) || (id_motivo_n3 !== null && !esId(id_motivo_n3))) {
        return res.status(400).json({ error: "Motivo de desviación inválido" });
    }

    const just = texto(b.justificacion, 500);
    if (!just.ok) return res.status(400).json({ error: "La justificación no puede exceder 500 caracteres" });

    // ---- Gastos adicionales ----
    const conceptos = [];
    if (b.conceptos !== undefined && b.conceptos !== null) {
        if (!Array.isArray(b.conceptos) || b.conceptos.length > 20) {
            return res.status(400).json({ error: "Máximo 20 gastos adicionales" });
        }
        for (const [i, c] of b.conceptos.entries()) {
            const id_concepto = Number(c?.id_concepto);
            if (!esId(id_concepto)) return res.status(400).json({ error: `Gasto adicional ${i + 1}: elige el concepto` });
            const mm = monto(c.monto);
            if (mm === null) return res.status(400).json({ error: `Gasto adicional ${i + 1}: el monto debe ser 0 o mayor` });
            const com = texto(c.comentario, 250);
            if (!com.ok) return res.status(400).json({ error: `Gasto adicional ${i + 1}: comentario demasiado largo` });
            conceptos.push({ id_concepto, monto: mm, comentario: com.valor });
        }
    }

    // ---- Viajes adicionales (LOCAL, etc.) ----
    const adicionales = [];
    if (b.adicionales !== undefined && b.adicionales !== null) {
        if (!Array.isArray(b.adicionales) || b.adicionales.length > 10) {
            return res.status(400).json({ error: "Máximo 10 viajes adicionales" });
        }
        const vistos = new Set();
        for (const [i, a] of b.adicionales.entries()) {
            const et = `Viaje adicional ${i + 1}`;
            const id_flete = idOpcional(a?.id_flete);
            if (id_flete !== null && !esId(id_flete)) return res.status(400).json({ error: `${et}: OC inválida` });
            if (id_flete !== null) {
                if (vistos.has(id_flete)) return res.status(400).json({ error: `${et}: OC repetida` });
                vistos.add(id_flete);
            }
            const lf = Number(a?.id_linea_fletera);
            if (!esId(lf)) return res.status(400).json({ error: `${et}: selecciona la línea fletera` });
            const tu = Number(a?.tipo_unidad);
            if (!TIPOS_UNIDAD.includes(tu)) return res.status(400).json({ error: `${et}: elige el tipo de unidad` });
            const mm = monto(a?.monto_viaje);
            if (mm === null || mm <= 0) return res.status(400).json({ error: `${et}: el monto debe ser mayor a 0` });
            const n2 = idOpcional(a?.id_motivo_n2);
            const n3 = idOpcional(a?.id_motivo_n3);
            if ((n2 !== null && !esId(n2)) || (n3 !== null && !esId(n3))) {
                return res.status(400).json({ error: `${et}: motivo de desviación inválido` });
            }
            const com = texto(a?.justificacion, 500);
            if (!com.ok) return res.status(400).json({ error: `${et}: comentario demasiado largo` });
            adicionales.push({
                id_flete,
                id_linea_fletera: lf,
                tipo_unidad: tu,
                monto_viaje: mm,
                id_motivo_n2: n2,
                id_motivo_n3: n3,
                justificacion: com.valor
            });
        }
    }

    req.body = {
        ids: [...new Set(ids)],
        id_linea_fletera,
        tipo_unidad,
        fecha: b.fecha,
        monto_viaje: montoViaje,
        id_motivo_n2,
        id_motivo_n3,
        justificacion: just.valor,
        conceptos,
        adicionales
    };
    next();
};
