// ============================================================================
// PERMISOS Y VALIDACIONES · COSTOS DE TRANSPORTE
// ============================================================================
// Permiso por roles.tarifas (req.rol.tarifas, lo llena jwt.middleware):
//   autorizar  admin y gerente de logística   capturan todas las zonas
//   capturar   coordinadores de transporte     capturan SU zona
//   ver        analista de logística           solo consulta
// Si req.rol no viene, se usa el id_role como respaldo.
// La zona la limita cargarAlcance (zonaActual()).
// Los filtros limpios van en req.filtros (Express 5: req.query es de solo lectura).
// ============================================================================

const RESPALDO = { 1: "autorizar", 5: "capturar", 6: "capturar", 7: "capturar", 8: "autorizar", 9: "ver" };
const permiso = (req) => req.rol?.tarifas ?? RESPALDO[Number(req.id_role)] ?? null;

export const puedeVerCostos = (req, res, next) => {
    const p = permiso(req);
    if (!["autorizar", "capturar", "ver"].includes(p)) return res.status(403).json({ error: "No tienes acceso a costos de transporte" });
    req.puedeEditarCostos = p === "autorizar" || p === "capturar";
    next();
};

export const puedeEditarCostos = (req, res, next) =>
    req.puedeEditarCostos ? next() : res.status(403).json({ error: "Tu rol solo consulta los costos" });

// ----------------------------------------------------------------------------
const esId = (n) => Number.isInteger(n) && n > 0;
const esFecha = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const idOpcional = (v) => (v === undefined || v === null || v === "" ? null : Number(v));
const TIPOS_UNIDAD = [1, 2];
const ESTADOS_FILTRO = ["activos", "corregir", "todos", "0", "1", "2", "3", "4"];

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

export const validarId = (req, res, next) => {
    const id = Number(req.params.id);
    if (!esId(id)) return res.status(400).json({ error: "Identificador inválido" });
    req.params.id = id;
    next();
};

export const validarFiltros = (req, res, next) => {
    const { desde, hasta, buscar, estado } = req.query;
    const f = { desde: null, hasta: null, buscar: null, estado: "activos" };
    if (desde) {
        if (!esFecha(String(desde))) return res.status(400).json({ error: "Fecha desde inválida" });
        f.desde = String(desde);
    }
    if (hasta) {
        if (!esFecha(String(hasta))) return res.status(400).json({ error: "Fecha hasta inválida" });
        f.hasta = String(hasta);
    }
    if (buscar !== undefined) {
        if (typeof buscar !== "string" || buscar.length > 100) return res.status(400).json({ error: "Búsqueda inválida" });
        f.buscar = buscar.trim() || null;
    }
    if (estado !== undefined && estado !== "") {
        if (!ESTADOS_FILTRO.includes(String(estado))) return res.status(400).json({ error: "Estado inválido" });
        f.estado = String(estado);
    }
    req.filtros = f;
    next();
};

// Cita / OV: undefined = no se toca · "" = se borra
const leerCita = (b) => {
    const r = {};
    for (const campo of ["cita", "orden_venta"]) {
        if (b[campo] === undefined) continue;
        const t = texto(b[campo] === null ? null : String(b[campo]), 50);
        if (!t.ok) return { error: `${campo === "cita" ? "La cita" : "La orden de venta"} no puede exceder 50 caracteres` };
        r[campo] = t.valor ? t.valor.toUpperCase() : null;
    }
    return r;
};

export const validarCita = (req, res, next) => {
    const r = leerCita(req.body ?? {});
    if (r.error) return res.status(400).json({ error: r.error });
    if (r.cita === undefined && r.orden_venta === undefined) return res.status(400).json({ error: "Captura la cita o la orden de venta" });
    req.body = r;
    next();
};

// Captura del costo. "viaje" solo para vacío / materiales.
export const validarFlete = (req, res, next) => {
    const b = req.body ?? {};

    const montoViaje = monto(b.monto_viaje);
    if (montoViaje === null) return res.status(400).json({ error: "El monto del viaje debe ser 0 o mayor (máx. 2 decimales)" });

    const n2 = idOpcional(b.id_motivo_n2);
    const n3 = idOpcional(b.id_motivo_n3);
    if ((n2 !== null && !esId(n2)) || (n3 !== null && !esId(n3))) return res.status(400).json({ error: "Motivo de desviación inválido" });

    const just = texto(b.justificacion, 500);
    if (!just.ok) return res.status(400).json({ error: "La justificación no puede exceder 500 caracteres" });

    // ---- Gastos adicionales ----
    const conceptos = [];
    if (b.conceptos !== undefined && b.conceptos !== null) {
        if (!Array.isArray(b.conceptos) || b.conceptos.length > 20) return res.status(400).json({ error: "Máximo 20 gastos adicionales" });
        for (const [i, k] of b.conceptos.entries()) {
            const id_concepto = Number(k?.id_concepto);
            if (!esId(id_concepto)) return res.status(400).json({ error: `Gasto adicional ${i + 1}: elige el concepto` });
            const mm = monto(k.monto);
            if (mm === null) return res.status(400).json({ error: `Gasto adicional ${i + 1}: el monto debe ser 0 o mayor` });
            const com = texto(k.comentario, 250);
            if (!com.ok) return res.status(400).json({ error: `Gasto adicional ${i + 1}: comentario demasiado largo` });
            conceptos.push({ id_concepto, monto: mm, comentario: com.valor });
        }
    }

    // ---- Viajes adicionales (LOCAL, etc.) ----
    const adicionales = [];
    if (b.adicionales !== undefined && b.adicionales !== null) {
        if (!Array.isArray(b.adicionales) || b.adicionales.length > 10) return res.status(400).json({ error: "Máximo 10 viajes adicionales" });
        for (const [i, a] of b.adicionales.entries()) {
            const et = `Viaje adicional ${i + 1}`;
            const id_flete = idOpcional(a?.id_flete);
            if (id_flete !== null && !esId(id_flete)) return res.status(400).json({ error: `${et}: OC inválida` });
            const lf = Number(a?.id_linea_fletera);
            if (!esId(lf)) return res.status(400).json({ error: `${et}: selecciona la línea fletera` });
            const tu = Number(a?.tipo_unidad);
            if (!TIPOS_UNIDAD.includes(tu)) return res.status(400).json({ error: `${et}: elige el tipo de unidad` });
            const mm = monto(a?.monto_viaje);
            if (mm === null || mm <= 0) return res.status(400).json({ error: `${et}: el monto debe ser mayor a 0` });
            const a2 = idOpcional(a?.id_motivo_n2);
            const a3 = idOpcional(a?.id_motivo_n3);
            if ((a2 !== null && !esId(a2)) || (a3 !== null && !esId(a3))) return res.status(400).json({ error: `${et}: motivo inválido` });
            const com = texto(a?.justificacion, 500);
            if (!com.ok) return res.status(400).json({ error: `${et}: comentario demasiado largo` });
            adicionales.push({ id_flete, id_linea_fletera: lf, tipo_unidad: tu, monto_viaje: mm, id_motivo_n2: a2, id_motivo_n3: a3, justificacion: com.valor });
        }
    }

    // ---- Datos del viaje (vacío / materiales) ----
    let viaje = null;
    if (b.viaje !== undefined && b.viaje !== null) {
        const v = b.viaje;
        const tipo = Number(v.tipo);
        if (![2, 3].includes(tipo)) return res.status(400).json({ error: "Elige si el viaje es vacío o de materiales" });
        const id_zona = Number(v.id_zona);
        if (!esId(id_zona)) return res.status(400).json({ error: "Elige la zona de origen" });
        const id_cc = idOpcional(v.id_cc);
        if (id_cc !== null && !esId(id_cc)) return res.status(400).json({ error: "CEDIS inválido" });
        const id_linea_fletera = Number(v.id_linea_fletera);
        if (!esId(id_linea_fletera)) return res.status(400).json({ error: "Selecciona la línea fletera" });
        const tipo_unidad = Number(v.tipo_unidad);
        if (!TIPOS_UNIDAD.includes(tipo_unidad)) return res.status(400).json({ error: "Elige el tipo de unidad" });
        if (!esFecha(v.fecha)) return res.status(400).json({ error: "Indica la fecha del viaje (AAAA-MM-DD)" });
        viaje = { tipo, id_zona, id_cc, id_linea_fletera, tipo_unidad, fecha: v.fecha };
    }

    const cita = leerCita(b);
    if (cita.error) return res.status(400).json({ error: cita.error });

    req.body = {
        monto_viaje: montoViaje,
        id_motivo_n2: n2,
        id_motivo_n3: n3,
        justificacion: just.valor,
        conceptos,
        adicionales,
        viaje,
        ...cita
    };
    next();
};
