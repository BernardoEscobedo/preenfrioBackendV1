import { db } from "../database/connection.database.js";
import m, { ESTADOS_EDITABLES } from "../models/costosTransporte.model.js";
import mDespacho from "../models/despachoCompleto.model.js";
import { zonaActual } from "../utils/contextoZona.js";

// ============================================================================
// COSTOS DE TRANSPORTE · coordinación de transporte
// ============================================================================
//   GET    /costos-transporte/catalogos
//   GET    /costos-transporte/resumen
//   GET    /costos-transporte/pendientes?desde&hasta&buscar     despachos sin costo
//   GET    /costos-transporte/fletes?estado&desde&hasta&buscar
//   POST   /costos-transporte/despachos/:id/flete              captura el costo del despacho
//   POST   /costos-transporte/no-planeado                      vacío o materiales
//   PUT    /costos-transporte/fletes/:id                       corrige (capturado, por autorizar, rechazado)
//   DELETE /costos-transporte/fletes/:id                       cancela (no autorizados)
//   PATCH  /costos-transporte/despachos/:id/cita               cita y orden de venta
//
// Reglas:
//   · El costo se captura cuando el despacho ya salió (estado 2). Un flete
//     con fruta por despacho. La OC es el id_flete.
//   · Tarifa: zona de la fruta + CEDIS + tipo de unidad del transporte,
//     vigente en la fecha del despacho (la pone la BD).
//   · El PRESUPUESTO es la tarifa del VIAJE. Es DESVIACIÓN si:
//       - no hay tarifa vigente, o
//       - el monto del viaje pasa la tarifa, o
//       - lleva cualquier gasto adicional (aunque el total no pase la tarifa).
//     Pide motivos de nivel 2 y 3 y va con el gerente.
//   · Vacío, materiales y viajes adicionales (LOCAL) siempre son desviación
//     "no planeado".
//   · Se corrige mientras esté capturado, por autorizar o rechazado. Al
//     corregir un rechazado regresa con el gerente. Autorizado ya no se toca.
//   · Si la fruta trae una OC en borrador de Colima, no se captura otra.
//   · Cita y orden de venta del despacho las captura Transporte aquí.
// ============================================================================

class ErrorNegocio extends Error {
    constructor(mensaje, status = 409) {
        super(mensaje);
        this.status = status;
    }
}
const falla = (mensaje, status = 409) => {
    throw new ErrorNegocio(mensaje, status);
};

const ESTADO = { 0: "cancelada", 1: "capturada", 2: "por autorizar", 3: "autorizada", 4: "rechazada", 5: "en borrador" };
const pesos = (v) => Number(v).toLocaleString("es-MX", { style: "currency", currency: "MXN" });

const responder = (res, error, contexto) => {
    if (error instanceof ErrorNegocio) return res.status(error.status).json({ error: error.message });
    console.error(`Error al ${contexto}:`, error);
    if (["P0001", "23502", "23503", "23514"].includes(error.code)) {
        return res.status(409).json({ error: `La BD rechazó el dato: ${error.message}` });
    }
    res.status(500).json({ error: `Error al ${contexto}` });
};

const enTransaccion = async (req, motivo, fn) => {
    const client = await db.connect();
    try {
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.id_usuario', $1, true), set_config('app.motivo', $2, true)`, [
            req.id_usuario ? String(req.id_usuario) : "",
            motivo
        ]);
        const r = await fn(client);
        await client.query("COMMIT");
        return r;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};

const validarZona = (id_zona) => {
    const z = zonaActual();
    if (z !== null && z !== undefined && Number(z) !== Number(id_zona)) falla("Ese registro es de otra zona", 403);
};

// ----------------------------------------------------------------------------
// Motivos
// ----------------------------------------------------------------------------
const validarMotivos = async (c, id_motivo_n1, n2, n3, etiqueta) => {
    const niveles = new Map((await m.getNivelesMotivos(c, [n2, n3])).map((r) => [Number(r.id_motivo), Number(r.nivel)]));
    if (niveles.get(n2) !== 2) falla(`${etiqueta}: el motivo de nivel 2 no es válido`);
    if (niveles.get(n3) !== 3) falla(`${etiqueta}: el motivo de nivel 3 no es válido`);
    if (id_motivo_n1) {
        const hijos = await m.getHijosMotivo(c, id_motivo_n1);
        if (hijos.length && !hijos.includes(n2)) falla(`${etiqueta}: ese motivo de nivel 2 no corresponde a la desviación`);
    }
    const hijos2 = await m.getHijosMotivo(c, n2);
    if (hijos2.length && !hijos2.includes(n3)) falla(`${etiqueta}: ese motivo de nivel 3 no corresponde al de nivel 2`);
};

// ¿Es desviación? Si sí, exige y valida motivos; si no, los limpia.
// El presupuesto es la tarifa del VIAJE; los gastos adicionales siempre son desviación.
const resolverDesviacion = async (c, { tipo, presupuesto, d, etiqueta = "Flete" }) => {
    const viaje = Number(d.monto_viaje);
    const gastos = d.conceptos.reduce((s, k) => s + Number(k.monto), 0);
    const sinTarifa = presupuesto === null || presupuesto === undefined;

    const razones = [];
    let clave = null;
    if (tipo !== 1) {
        clave = "no_planeado";
        razones.push("es un viaje no planeado");
    } else {
        if (sinTarifa) razones.push("no hay tarifa vigente para esta ruta y unidad");
        else if (viaje > Number(presupuesto)) razones.push(`el viaje pasa la tarifa por ${pesos(viaje - Number(presupuesto))}`);
        if (gastos > 0) razones.push(`lleva ${pesos(gastos)} de gastos adicionales`);
        if (razones.length) clave = "fuera_presupuesto";
    }

    if (!clave) return { id_motivo_n2: null, id_motivo_n3: null, es: false };

    if (!d.id_motivo_n2 || !d.id_motivo_n3) {
        falla(`${etiqueta}: es desviación (${razones.join(" y ")}), indica el motivo de nivel 2 y de nivel 3`, 400);
    }
    await validarMotivos(c, await m.getIdMotivoN1(c, clave), d.id_motivo_n2, d.id_motivo_n3, etiqueta);
    return { id_motivo_n2: d.id_motivo_n2, id_motivo_n3: d.id_motivo_n3, es: true };
};

const validarCatalogos = async (c, d) => {
    const ids = [...new Set(d.conceptos.map((k) => k.id_concepto))];
    if (ids.length) {
        const activos = await m.getConceptosActivos(c, ids);
        if (ids.some((id) => !activos.includes(id))) falla("Algún gasto adicional no existe o está dado de baja");
    }
    const lineas = [...new Set([...(d.adicionales ?? []).map((a) => a.id_linea_fletera), d.id_linea_fletera].filter(Boolean))];
    if (lineas.length) {
        const activas = await m.getLineasActivas(c, lineas);
        if (lineas.some((id) => !activas.includes(id))) falla("Alguna línea fletera no existe o está dada de baja");
    }
};

// Viajes adicionales: crea, corrige o cancela
const sincronizarAdicionales = async (c, principal, adicionales, idsActuales, id_usuario) => {
    const enviados = adicionales.filter((a) => a.id_flete).map((a) => a.id_flete);
    if (enviados.some((id) => !idsActuales.includes(id))) falla("Algún viaje adicional no pertenece a esta OC");
    await m.cancelarFletes(
        c,
        idsActuales.filter((id) => !enviados.includes(id)),
        id_usuario
    );
    const folios = [];
    for (const [i, a] of adicionales.entries()) {
        await resolverDesviacion(c, { tipo: 4, presupuesto: null, d: { ...a, conceptos: [] }, etiqueta: `Viaje adicional ${i + 1}` });
        if (a.id_flete) {
            await m.actualizarAdicional(c, a.id_flete, principal.fecha, a, id_usuario);
            folios.push(a.id_flete);
        } else {
            const nuevo = await m.insertarFlete(c, {
                tipo: 4,
                id_flete_principal: principal.id_flete,
                id_zona: principal.id_zona,
                id_linea_fletera: a.id_linea_fletera,
                tipo_unidad: a.tipo_unidad,
                fecha: principal.fecha,
                monto_viaje: a.monto_viaje,
                id_motivo_n2: a.id_motivo_n2,
                id_motivo_n3: a.id_motivo_n3,
                justificacion: a.justificacion,
                id_usuario
            });
            folios.push(nuevo.id_flete);
        }
    }
    return folios;
};

// Cita y OV del despacho (con auditoría si cambian)
const guardarCita = async (c, despacho, cita, orden_venta, id_usuario) => {
    if (cita === undefined && orden_venta === undefined) return false;
    const nuevaCita = cita === undefined ? despacho.cita : cita;
    const nuevaOv = orden_venta === undefined ? despacho.orden_venta : orden_venta;
    if ((nuevaCita ?? null) === (despacho.cita ?? null) && (nuevaOv ?? null) === (despacho.orden_venta ?? null)) return false;
    await m.actualizarCita(c, despacho.id_despacho, nuevaCita, nuevaOv);
    await mDespacho.insertarAuditoria(c, {
        id_despacho: despacho.id_despacho,
        motivo: "Cita y orden de venta capturadas por Transporte",
        cambios: `Cita: ${despacho.cita ?? "—"} → ${nuevaCita ?? "—"}; OV: ${despacho.orden_venta ?? "—"} → ${nuevaOv ?? "—"}`,
        id_usuario
    });
    return true;
};

const resumenRespuesta = (id_flete, estado, folios, citaCambio) => {
    const avisos = [];
    if (Number(estado) === 2) avisos.push(`La OC ${id_flete} es desviación: quedó por autorizar con el gerente.`);
    if (folios.length) avisos.push(`Viaje(s) adicional(es) con OC ${folios.join(", ")}: van con el gerente.`);
    if (citaCambio) avisos.push("Se guardaron la cita y la orden de venta del despacho.");
    return avisos;
};

// ----------------------------------------------------------------------------
// Consultas
// ----------------------------------------------------------------------------
const getCatalogos = async (req, res) => {
    try {
        res.status(200).json({ ...(await m.getCatalogos()), puede_editar: Boolean(req.puedeEditarCostos) });
    } catch (error) {
        responder(res, error, "obtener los catálogos");
    }
};

const getResumen = async (req, res) => {
    try {
        res.status(200).json(await m.getResumen());
    } catch (error) {
        responder(res, error, "obtener el resumen");
    }
};

const getPendientes = async (req, res) => {
    try {
        res.status(200).json(await m.getPendientes(req.filtros));
    } catch (error) {
        responder(res, error, "obtener los despachos por capturar");
    }
};

const getFletes = async (req, res) => {
    try {
        res.status(200).json(await m.getFletes(req.filtros));
    } catch (error) {
        responder(res, error, "obtener los fletes");
    }
};

// ----------------------------------------------------------------------------
// POST /despachos/:id/flete · costo del despacho
// ----------------------------------------------------------------------------
const crearDesdeDespacho = async (req, res) => {
    try {
        const d = req.body;
        const r = await enTransaccion(req, "Costo de transporte capturado", async (c) => {
            const desp = await m.getDespacho(c, req.params.id);
            if (!desp) falla("El despacho no existe o no tiene fruta", 404);
            validarZona(desp.id_zona);
            if (Number(desp.estado) !== 2) falla(`El despacho ${desp.folio_despacho} todavía no sale`);
            if (desp.con_flete) falla(`El despacho ${desp.folio_despacho} ya tiene su costo capturado: corrígelo en Fletes`);
            if (Number(desp.zonas) > 1) falla(`El despacho ${desp.folio_despacho} lleva fruta de varias zonas: no se le puede asignar una sola ruta`);
            if (desp.oc_borrador) falla(`La fruta de este despacho ya tiene la OC ${desp.oc_borrador} planeada en Colima (borrador)`);

            const tarifa = await m.getTarifa(c, desp.id_zona, desp.id_cc, Number(desp.tipo_unidad ?? 1), desp.fecha_despacho);
            const presupuesto = tarifa ? Number(tarifa.monto) : null;

            await validarCatalogos(c, d);
            const desv = await resolverDesviacion(c, { tipo: 1, presupuesto, d });

            const nuevo = await m.insertarFlete(c, {
                tipo: 1,
                id_despacho: desp.id_despacho,
                fecha: desp.fecha_despacho,
                monto_viaje: d.monto_viaje,
                id_motivo_n2: desv.id_motivo_n2,
                id_motivo_n3: desv.id_motivo_n3,
                justificacion: d.justificacion,
                id_usuario: req.id_usuario
            });
            await m.reemplazarConceptos(c, nuevo.id_flete, d.conceptos);
            const guardado = await m.guardarPrincipal(c, nuevo.id_flete, {
                ...d,
                id_motivo_n2: desv.id_motivo_n2,
                id_motivo_n3: desv.id_motivo_n3,
                id_usuario: req.id_usuario
            });
            const principal = await m.bloquearFlete(c, nuevo.id_flete);
            const folios = await sincronizarAdicionales(c, principal, d.adicionales, [], req.id_usuario);
            const citaCambio = await guardarCita(c, desp, d.cita, d.orden_venta, req.id_usuario);
            return { id_flete: nuevo.id_flete, estado: guardado.estado, folio: desp.folio_despacho, folios, citaCambio };
        });
        res.status(201).json({
            mensaje: `OC ${r.id_flete} del despacho ${r.folio} ${ESTADO[Number(r.estado)]}`,
            id_flete: r.id_flete,
            avisos: resumenRespuesta(r.id_flete, r.estado, r.folios, r.citaCambio)
        });
    } catch (error) {
        responder(res, error, "capturar el costo del despacho");
    }
};

// ----------------------------------------------------------------------------
// POST /no-planeado · vacío (2) o materiales (3)
// ----------------------------------------------------------------------------
const crearNoPlaneado = async (req, res) => {
    try {
        const d = req.body;
        if (!d.viaje) falla("Faltan los datos del viaje (tipo, zona, línea fletera, unidad y fecha)", 400);
        validarZona(d.viaje.id_zona);
        const r = await enTransaccion(req, "Flete no planeado capturado", async (c) => {
            if (!(await m.existeZona(c, d.viaje.id_zona))) falla("La zona no existe");
            if (d.viaje.id_cc && !(await m.existeCedis(c, d.viaje.id_cc))) falla("El CEDIS no existe o está dado de baja");
            await validarCatalogos(c, { ...d, id_linea_fletera: d.viaje.id_linea_fletera });
            const desv = await resolverDesviacion(c, { tipo: d.viaje.tipo, presupuesto: null, d });
            const nuevo = await m.insertarFlete(c, {
                ...d.viaje,
                monto_viaje: d.monto_viaje,
                id_motivo_n2: desv.id_motivo_n2,
                id_motivo_n3: desv.id_motivo_n3,
                justificacion: d.justificacion,
                id_usuario: req.id_usuario
            });
            await m.reemplazarConceptos(c, nuevo.id_flete, d.conceptos);
            const guardado = await m.guardarPrincipal(c, nuevo.id_flete, { ...d, ...desv, id_usuario: req.id_usuario });
            return { id_flete: nuevo.id_flete, estado: guardado.estado };
        });
        res.status(201).json({
            mensaje: `OC ${r.id_flete} (${d.viaje.tipo === 2 ? "vacío" : "materiales"}) ${ESTADO[Number(r.estado)]}`,
            id_flete: r.id_flete,
            avisos: resumenRespuesta(r.id_flete, r.estado, [], false)
        });
    } catch (error) {
        responder(res, error, "capturar el flete no planeado");
    }
};

// ----------------------------------------------------------------------------
// PUT /fletes/:id · corregir
// ----------------------------------------------------------------------------
const actualizar = async (req, res) => {
    try {
        const d = req.body;
        const id = req.params.id;
        const r = await enTransaccion(req, "Costo de transporte corregido", async (c) => {
            const f = await m.bloquearFlete(c, id);
            if (!f || ![1, 2, 3].includes(Number(f.tipo))) falla("OC no encontrada", 404);
            validarZona(f.id_zona);
            if (!ESTADOS_EDITABLES.includes(Number(f.estado))) falla(`La OC ${id} está ${ESTADO[Number(f.estado)]}: ya no se corrige`);

            const tipo = Number(f.tipo);
            if (tipo !== 1) {
                if (!d.viaje) falla("Faltan los datos del viaje", 400);
                validarZona(d.viaje.id_zona);
                if (d.viaje.id_cc && !(await m.existeCedis(c, d.viaje.id_cc))) falla("El CEDIS no existe o está dado de baja");
            }
            await validarCatalogos(c, { ...d, id_linea_fletera: d.viaje?.id_linea_fletera });

            const desv = await resolverDesviacion(c, { tipo, presupuesto: tipo === 1 ? f.presupuesto : null, d });

            if (tipo !== 1) await m.guardarViajeNoPlaneado(c, id, d.viaje);
            await m.reemplazarConceptos(c, id, d.conceptos);
            const guardado = await m.guardarPrincipal(c, id, { ...d, ...desv, id_usuario: req.id_usuario });

            let folios = [];
            let citaCambio = false;
            if (tipo === 1) {
                const principal = await m.bloquearFlete(c, id);
                folios = await sincronizarAdicionales(c, principal, d.adicionales, await m.getIdsAdicionales(c, id), req.id_usuario);
                if (d.cita !== undefined || d.orden_venta !== undefined) {
                    const desp = await m.getDespacho(c, f.id_despacho);
                    if (desp) citaCambio = await guardarCita(c, desp, d.cita, d.orden_venta, req.id_usuario);
                }
            }
            return { estado: guardado.estado, folios, citaCambio };
        });
        res.status(200).json({
            mensaje: `OC ${id} corregida: ${ESTADO[Number(r.estado)]}`,
            avisos: resumenRespuesta(id, r.estado, r.folios, r.citaCambio)
        });
    } catch (error) {
        responder(res, error, "corregir el flete");
    }
};

// ----------------------------------------------------------------------------
// DELETE /fletes/:id · cancelar (con sus viajes adicionales)
// ----------------------------------------------------------------------------
const cancelar = async (req, res) => {
    try {
        const id = req.params.id;
        await enTransaccion(req, "Costo de transporte cancelado", async (c) => {
            const f = await m.bloquearFlete(c, id);
            if (!f || ![1, 2, 3].includes(Number(f.tipo))) falla("OC no encontrada", 404);
            validarZona(f.id_zona);
            if (!ESTADOS_EDITABLES.includes(Number(f.estado))) falla(`La OC ${id} está ${ESTADO[Number(f.estado)]}: no se cancela`);
            await m.cancelarFletes(c, [...(await m.getIdsAdicionales(c, id)), Number(id)], req.id_usuario);
        });
        res.status(200).json({ mensaje: `OC ${id} cancelada: el despacho regresa a "Por capturar"` });
    } catch (error) {
        responder(res, error, "cancelar el flete");
    }
};

// ----------------------------------------------------------------------------
// PATCH /despachos/:id/cita · cita y orden de venta
// ----------------------------------------------------------------------------
const actualizarCitaDespacho = async (req, res) => {
    try {
        const { cita, orden_venta } = req.body;
        const cambio = await enTransaccion(req, "Cita y orden de venta capturadas por Transporte", async (c) => {
            const desp = await m.getDespacho(c, req.params.id);
            if (!desp) falla("El despacho no existe", 404);
            validarZona(desp.id_zona);
            return guardarCita(c, desp, cita, orden_venta, req.id_usuario);
        });
        res.status(200).json({ mensaje: cambio ? "Cita y orden de venta guardadas" : "Sin cambios" });
    } catch (error) {
        responder(res, error, "guardar la cita");
    }
};

export const costosTransporteController = {
    getCatalogos,
    getResumen,
    getPendientes,
    getFletes,
    crearDesdeDespacho,
    crearNoPlaneado,
    actualizar,
    cancelar,
    actualizarCitaDespacho
};
