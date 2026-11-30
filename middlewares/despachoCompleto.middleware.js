import { aFechaISO, esFechaFutura } from "../utils/fechas.js";

// ============================================================================
// VALIDACIONES · DESPACHO EN UN PASO
// ============================================================================
// Forma del body y normalización. Lo que exige la BD (tarimas disponibles,
// stock, lo pendiente de la fruta directa, duplicados) lo valida el
// controller dentro de la transacción.
//
// body:
// {
//   id_cc, fecha_despacho, hora_salida, orden_venta?, cita?, fecha_cita?,
//   temperatura_salida?, observaciones?, confirmar_reasignacion?,
//   id_tarimas?:      [id_tarima, ...]                                    tarimas de bloque
//   lineas_granel?:   [{ id_camara, id_produccion, cantidad_cajas, cantidad_tarimas }]
//                                                                         recibida sin bloque
//   lineas_directas?: [{ id_produccion, cantidad_cajas, cantidad_tarimas }] directo de finca
//   transporte: {
//     id_linea_fletera,
//     operador:     { id } | { nuevo: { nombre, celular } },
//     tractocamion: { id } | { nuevo: { placas, numero_economico } },
//     tipo_unidad:  1 sencillo | 2 full,
//     cajas: [ { id } | { nuevo: { placas, numero_economico, largo_pies? } } ]
//   },
//   inspeccion: [{ inocuidad: 1, observaciones? }]   una por caja
//   evidencias: [{ token_carga, item_id }]           fotos de inocuidad y carga
//                                                    (ya subidas; las revisa el controller)
// }
//
// fecha_cita: la toma el asistente de Producción (fecha de entrega de la
// fruta). Puede quedar antes del despacho si la fruta va atrasada, por eso
// no se compara contra la fecha de despacho.
// cita y orden_venta: el asistente los manda vacíos; los agrega Transporte.
//
// Al menos una tarima, una línea a granel o una línea directa. Granel y
// directo salen por cajas (pueden ir con 0 tarimas).
// ============================================================================

const HORA = /^([01]\d|2[0-3]):([0-5]\d)(:([0-5]\d))?$/;
const MAX_TARIMAS = 60;
const MAX_DIRECTAS = 60;
const MAX_GRANEL = 60;
const MAX_EVIDENCIAS = 2 * 4 + 12 + 1;

const entero = (v) => Number.isInteger(Number(v)) && Number(v) > 0;
const texto = (v) => (v === undefined || v === null ? "" : String(v).trim());
const placa = (v) => texto(v).toUpperCase().replace(/[^A-Z0-9]/g, "");
const error = (res, msg) => res.status(400).json({ error: msg });

/** { id } existente o { nuevo: {...} }. Devuelve el objeto normalizado o un texto de error. */
const pieza = (p, nombre, normalizarNuevo) => {
    if (!p || typeof p !== "object") return `Falta ${nombre}`;
    if (p.id !== undefined && p.id !== null && p.id !== "") {
        return entero(p.id) ? { id: Number(p.id) } : `${nombre}: id inválido`;
    }
    if (p.nuevo && typeof p.nuevo === "object") return normalizarNuevo(p.nuevo);
    return `Elige ${nombre} o dalo de alta`;
};

const nuevoOperador = (n) => {
    const nombre = texto(n.nombre).replace(/\s+/g, " ").toUpperCase();
    const celular = texto(n.celular).replace(/\D/g, "");
    if (!nombre || nombre.length > 100) return "El nombre del operador es obligatorio (máx. 100)";
    if (celular.length !== 10) return "El celular del operador debe tener 10 dígitos";
    return { nuevo: { nombre, celular } };
};

const nuevoTracto = (n) => {
    const placas = placa(n.placas);
    const numero_economico = texto(n.numero_economico).toUpperCase();
    if (!placas || placas.length > 10) return "Las placas del tracto son obligatorias (máx. 10 sin guiones)";
    if (!numero_economico || numero_economico.length > 10) return "El número económico del tracto es obligatorio (máx. 10)";
    return { nuevo: { placas, numero_economico } };
};

const nuevaCaja = (n) => {
    const placas = placa(n.placas);
    const numero_economico = texto(n.numero_economico).toUpperCase();
    if (!placas || placas.length > 10) return "Las placas de la caja son obligatorias (máx. 10 sin guiones)";
    if (!numero_economico || numero_economico.length > 10) return "El número económico de la caja es obligatorio (máx. 10)";
    let largo_pies = null;
    if (n.largo_pies !== undefined && n.largo_pies !== null && n.largo_pies !== "") {
        if (!entero(n.largo_pies)) return "El largo de la caja debe ser un entero mayor a 0";
        largo_pies = Number(n.largo_pies);
    }
    return { nuevo: { placas, numero_economico, largo_pies } };
};

/** Cajas > 0 y tarimas >= 0 (0 si es granel), tarimas <= cajas. */
const cantidades = (l, etiqueta) => {
    const caj = Number(l.cantidad_cajas);
    const tar = Number(l.cantidad_tarimas ?? 0);
    if (!Number.isInteger(caj) || caj <= 0) return `${etiqueta}: las cajas deben ser un entero mayor a 0`;
    if (!Number.isInteger(tar) || tar < 0) return `${etiqueta}: las tarimas deben ser un entero (0 si es granel)`;
    if (tar > caj) return `${etiqueta}: ${tar} tarimas con ${caj} cajas no es posible`;
    return { caj, tar };
};

export const validarDespachoCompleto = (req, res, next) => {
    const b = req.body ?? {};

    // ---- Destino y documento ----
    if (!entero(b.id_cc)) return error(res, "Elige el cliente/CEDIS destino");
    const fecha = b.fecha_despacho ? aFechaISO(b.fecha_despacho) : null;
    if (!fecha) return error(res, "La fecha de despacho es obligatoria (AAAA-MM-DD)");
    if (esFechaFutura(fecha)) return error(res, "La fecha de despacho no puede ser futura: se confirma cuando el camión sale");
    if (!b.hora_salida || !HORA.test(String(b.hora_salida))) return error(res, "La hora de salida es obligatoria (HH:MM)");

    let fechaCita = null;
    if (b.fecha_cita) {
        fechaCita = aFechaISO(b.fecha_cita);
        if (!fechaCita) return error(res, "La fecha de cita no es válida");
    }
    let temp = null;
    if (b.temperatura_salida !== undefined && b.temperatura_salida !== null && b.temperatura_salida !== "") {
        temp = Number(b.temperatura_salida);
        if (isNaN(temp) || temp < -5 || temp > 45) return error(res, "La temperatura de salida debe estar entre -5 y 45 °C");
    }
    if (texto(b.orden_venta).length > 50) return error(res, "La orden de venta no puede exceder 50 caracteres");
    if (texto(b.cita).length > 50) return error(res, "La cita no puede exceder 50 caracteres");
    if (texto(b.observaciones).length > 250) return error(res, "Las observaciones no pueden exceder 250 caracteres");

    // ---- Tarimas de bloque ----
    if (b.id_tarimas !== undefined && !Array.isArray(b.id_tarimas)) return error(res, "Tarimas inválidas");
    const tarimas = [...new Set((b.id_tarimas ?? []).map(Number))];
    if (tarimas.some((x) => !Number.isInteger(x) || x <= 0)) return error(res, "Tarimas inválidas");
    if (tarimas.length > MAX_TARIMAS) return error(res, `Máximo ${MAX_TARIMAS} tarimas por despacho`);

    // ---- A granel / sin bloque (recibida en cámara) ----
    if (b.lineas_granel !== undefined && !Array.isArray(b.lineas_granel)) return error(res, "Fruta a granel inválida");
    const granel = [];
    const vistasGranel = new Set();
    for (const [i, l] of (b.lineas_granel ?? []).entries()) {
        const et = `Granel ${i + 1}`;
        if (!l || !entero(l.id_produccion) || !entero(l.id_camara)) return error(res, `${et}: lote o cámara inválidos`);
        const clave = `${Number(l.id_camara)}|${Number(l.id_produccion)}`;
        if (vistasGranel.has(clave)) return error(res, `${et}: viene repetido`);
        vistasGranel.add(clave);
        const c = cantidades(l, et);
        if (typeof c === "string") return error(res, c);
        granel.push({ id_camara: Number(l.id_camara), id_produccion: Number(l.id_produccion), cantidad_cajas: c.caj, cantidad_tarimas: c.tar });
    }
    if (granel.length > MAX_GRANEL) return error(res, `Máximo ${MAX_GRANEL} lotes a granel por despacho`);

    // ---- Fruta directa de finca ----
    if (b.lineas_directas !== undefined && !Array.isArray(b.lineas_directas)) return error(res, "Fruta directa inválida");
    const directas = [];
    const vistas = new Set();
    for (const [i, l] of (b.lineas_directas ?? []).entries()) {
        const et = `Directo ${i + 1}`;
        if (!l || !entero(l.id_produccion)) return error(res, `${et}: producción inválida`);
        const id = Number(l.id_produccion);
        if (vistas.has(id)) return error(res, `${et}: viene repetida`);
        vistas.add(id);
        const c = cantidades(l, et);
        if (typeof c === "string") return error(res, c);
        directas.push({ id_produccion: id, cantidad_cajas: c.caj, cantidad_tarimas: c.tar });
    }
    if (directas.length > MAX_DIRECTAS) return error(res, `Máximo ${MAX_DIRECTAS} lotes directos por despacho`);

    if (tarimas.length === 0 && granel.length === 0 && directas.length === 0)
        return error(res, "Elige al menos una tarima, fruta a granel o fruta directa de finca");

    // ---- Transporte ----
    const t = b.transporte;
    if (!t || typeof t !== "object") return error(res, "Faltan los datos del transporte");
    if (!entero(t.id_linea_fletera)) return error(res, "Elige la línea fletera");

    const operador = pieza(t.operador, "el operador", nuevoOperador);
    if (typeof operador === "string") return error(res, operador);
    const tractocamion = pieza(t.tractocamion, "el tractocamión", nuevoTracto);
    if (typeof tractocamion === "string") return error(res, tractocamion);

    const tipo = Number(t.tipo_unidad);
    if (![1, 2].includes(tipo)) return error(res, "Indica si la unidad es sencillo o full");
    if (!Array.isArray(t.cajas) || t.cajas.length !== tipo)
        return error(res, tipo === 2 ? "Una unidad full lleva dos cajas" : "Una unidad sencilla lleva una caja");
    const cajas = [];
    for (const [i, cj] of t.cajas.entries()) {
        const r = pieza(cj, `la caja ${i + 1}`, nuevaCaja);
        if (typeof r === "string") return error(res, r);
        cajas.push(r);
    }
    if (tipo === 2) {
        const [a, c2] = cajas;
        if (a.id && c2.id && a.id === c2.id) return error(res, "Las dos cajas deben ser distintas");
        if (a.nuevo && c2.nuevo && a.nuevo.placas === c2.nuevo.placas) return error(res, "Las dos cajas nuevas tienen las mismas placas");
    }

    // ---- Inspección (una por caja, todas aprobadas) ----
    if (!Array.isArray(b.inspeccion) || b.inspeccion.length !== tipo)
        return error(res, "Registra la inspección de inocuidad de cada caja");
    const inspeccion = [];
    for (const [i, ins] of b.inspeccion.entries()) {
        const v = Number(ins?.inocuidad);
        if (v !== 1) return error(res, `La caja ${i + 1} no está aprobada en inocuidad: no se carga ni se despacha`);
        const obs = texto(ins.observaciones);
        if (obs.length > 500) return error(res, `Caja ${i + 1}: las observaciones no pueden exceder 500 caracteres`);
        inspeccion.push({ inocuidad: 1, observaciones: obs || null });
    }

    // ---- Evidencias (la forma; el controller verifica cada archivo) ----
    if (!Array.isArray(b.evidencias)) return error(res, "Faltan las evidencias del despacho");
    if (b.evidencias.length > MAX_EVIDENCIAS) return error(res, `Máximo ${MAX_EVIDENCIAS} evidencias por despacho`);
    const evidencias = [];
    for (const [i, e] of b.evidencias.entries()) {
        if (!e || typeof e.token_carga !== "string" || !e.token_carga) return error(res, `Evidencia ${i + 1}: falta su comprobante`);
        if (typeof e.item_id !== "string" || !e.item_id || e.item_id.length > 500) return error(res, `Evidencia ${i + 1}: archivo inválido`);
        evidencias.push({ token_carga: e.token_carga, item_id: e.item_id });
    }

    req.body = {
        id_cc: Number(b.id_cc),
        fecha_despacho: fecha,
        hora_salida: String(b.hora_salida),
        orden_venta: texto(b.orden_venta).toUpperCase() || null,
        cita: texto(b.cita).toUpperCase() || null,
        fecha_cita: fechaCita,
        temperatura_salida: temp,
        observaciones: texto(b.observaciones) || null,
        confirmar_reasignacion: b.confirmar_reasignacion === true,
        id_tarimas: tarimas,
        lineas_granel: granel,
        lineas_directas: directas,
        transporte: {
            id_linea_fletera: Number(t.id_linea_fletera),
            operador,
            tractocamion,
            tipo_unidad: tipo,
            cajas
        },
        inspeccion,
        evidencias
    };
    next();
};
