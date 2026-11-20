import { db } from "../database/connection.database.js";
import m, { ZONA_COLIMA } from "../models/fletesPlaneados.model.js";

// ============================================================================
// FLETES PLANEADOS (BORRADOR) · COLIMA
// ============================================================================
//   GET    /fletes-planeados/catalogos                        líneas fleteras, adicionales, motivos
//   GET    /fletes-planeados/tarifa?id_cc&fecha&tipo_unidad   tarifa vigente Colima → CEDIS
//   GET    /fletes-planeados/sin-flete?semana&fecha_empaque
//   GET    /fletes-planeados                                   borradores con sus líneas
//   POST   /fletes-planeados                                   crea borrador (id_flete = OC)
//   PUT    /fletes-planeados/:id                               corrige borrador
//   DELETE /fletes-planeados/:id                               cancela borrador y suelta líneas
//
// Reglas:
//   · Solo producción de Colima, no cancelada y que no haya salido en un
//     despacho cerrado.
//   · Todas las líneas de una OC van al MISMO CEDIS (la tarifa es por CEDIS).
//   · Una línea solo puede estar en un borrador a la vez.
//   · TIPO DE UNIDAD obligatorio (1 Sencillo · 2 Caja full).
//   · DESVIACIÓN DEL VIAJE = (viaje + gastos adicionales) − tarifa vigente.
//     Si pasa la tarifa, o si no hay tarifa, motivos 2 y 3 obligatorios.
//   · VIAJES ADICIONALES (p. ej. LOCAL): flete tipo 4 con su propia OC,
//     línea fletera y unidad. NO llevan tarifa y SIEMPRE son desviación
//     "no planeado": motivos 2 y 3 obligatorios y pasan por autorización
//     al confirmar el despacho.
//   · Mientras está en borrador se corrige todo. Al confirmar el despacho
//     se liga y ya no se corrige (siguiente paso).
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

const UNIDAD = { 1: "sencillo", 2: "caja full" };
const pesos = (v) => Number(v).toLocaleString("es-MX", { style: "currency", currency: "MXN" });

const responder = (res, error, contexto) => {
    if (error instanceof ErrorNegocio) return res.status(error.status).json({ error: error.message });
    console.error(`Error al ${contexto}:`, error);
    if (["P0001", "23503", "23514"].includes(error.code)) {
        return res.status(409).json({ error: `La BD rechazó el dato: ${error.message}` });
    }
    res.status(500).json({ error: `Error al ${contexto}` });
};

const enTransaccion = async (fn) => {
    const client = await db.connect();
    try {
        await client.query("BEGIN");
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

// ----------------------------------------------------------------------------
// Motivos: valida niveles y cascada bajo el motivo de nivel 1 indicado
// ----------------------------------------------------------------------------
const validarMotivos = async (client, id_motivo_n1, n2, n3, etiqueta) => {
    const niveles = new Map((await m.getNivelesMotivos(client, [n2, n3])).map((r) => [Number(r.id_motivo), Number(r.nivel)]));
    if (niveles.get(n2) !== 2) falla(`${etiqueta}: el motivo de nivel 2 no es válido`);
    if (niveles.get(n3) !== 3) falla(`${etiqueta}: el motivo de nivel 3 no es válido`);
    if (id_motivo_n1) {
        const hijosN1 = await m.getHijosMotivo(client, id_motivo_n1);
        if (hijosN1.length && !hijosN1.includes(n2)) falla(`${etiqueta}: ese motivo de nivel 2 no corresponde a la desviación`);
    }
    const hijosN2 = await m.getHijosMotivo(client, n2);
    if (hijosN2.length && !hijosN2.includes(n3)) falla(`${etiqueta}: ese motivo de nivel 3 no corresponde al de nivel 2`);
};

// ----------------------------------------------------------------------------
// Desviación del viaje principal: viaje + adicionales contra la tarifa
// ----------------------------------------------------------------------------
const calcularDesviacion = async (client, id_cc, d) => {
    const tarifa = await m.getTarifa(id_cc, d.fecha, d.tipo_unidad, client);
    const adicionales = d.conceptos.reduce((s, c) => s + Number(c.monto), 0);
    const total = Number(d.monto_viaje) + adicionales;
    const presupuesto = tarifa ? Number(tarifa.monto) : null;
    const excedente = presupuesto === null ? null : Math.round((total - presupuesto) * 100) / 100;
    return {
        presupuesto,
        total,
        excedente,
        unidad: UNIDAD[d.tipo_unidad],
        esDesviacion: presupuesto === null || excedente > 0
    };
};

const resolverMotivosViaje = async (client, d, desv) => {
    if (!desv.esDesviacion) return { id_motivo_n1: null, id_motivo_n2: null, id_motivo_n3: null };
    if (!d.id_motivo_n2 || !d.id_motivo_n3) {
        falla(
            desv.presupuesto === null
                ? `No hay tarifa vigente de ${desv.unidad} a ese CEDIS: indica el motivo de nivel 2 y de nivel 3`
                : `El flete pasa la tarifa de ${desv.unidad} por ${pesos(desv.excedente)} (viaje + adicionales): indica el motivo de nivel 2 y de nivel 3`,
            400
        );
    }
    const id_motivo_n1 = await m.getIdMotivoN1(client, "fuera_presupuesto");
    await validarMotivos(client, id_motivo_n1, d.id_motivo_n2, d.id_motivo_n3, "Viaje");
    return { id_motivo_n1, id_motivo_n2: d.id_motivo_n2, id_motivo_n3: d.id_motivo_n3 };
};

// Viajes adicionales: siempre "no planeado" con motivos 2 y 3
const validarAdicionales = async (client, d, idsActuales) => {
    if (!d.adicionales.length) return null;
    const id_no_planeado = await m.getIdMotivoN1(client, "no_planeado");

    const activas = await m.getLineasFleterasActivas(client, [...new Set(d.adicionales.map((a) => a.id_linea_fletera))]);
    for (const [i, a] of d.adicionales.entries()) {
        const etiqueta = `Viaje adicional ${i + 1}`;
        if (a.id_flete && !idsActuales.includes(a.id_flete)) falla(`${etiqueta}: no pertenece a esta OC`);
        if (!activas.includes(a.id_linea_fletera)) falla(`${etiqueta}: la línea fletera no existe o está dada de baja`);
        if (!a.id_motivo_n2 || !a.id_motivo_n3) {
            falla(`${etiqueta}: es una desviación (no planeado), indica el motivo de nivel 2 y de nivel 3`, 400);
        }
        await validarMotivos(client, id_no_planeado, a.id_motivo_n2, a.id_motivo_n3, etiqueta);
    }
    return id_no_planeado;
};

// Valida todo. Regresa lo que se guarda.
const validarDatos = async (client, d, idFleteActual = null, idsAdicionalesActuales = []) => {
    const lineas = await m.getLineasParaFlete(client, d.ids);
    if (lineas.length !== d.ids.length) {
        falla(`${d.ids.length - lineas.length} línea(s) no existen o no son de tu zona`);
    }

    const problemas = [];
    for (const l of lineas) {
        const lote = l.codigo_lote ?? `#${l.id_produccion}`;
        if (Number(l.id_zona) !== ZONA_COLIMA) problemas.push(`${lote} no es de Colima`);
        else if (Number(l.estado) === 0) problemas.push(`${lote} está cancelada`);
        else if (l.despachada) problemas.push(`${lote} ya salió en un despacho`);
        else if (l.id_flete !== null && Number(l.estado_flete) !== 0 && Number(l.id_flete) !== Number(idFleteActual)) {
            problemas.push(`${lote} ya está en la OC ${l.id_flete}`);
        }
    }
    if (problemas.length) falla(`No se guardó nada: ${problemas.slice(0, 5).join("; ")}`);

    const cedis = [...new Set(lineas.map((l) => Number(l.id_cc)))];
    if (cedis.length > 1) {
        falla("Las líneas van a CEDIS distintos: una OC es un solo camión a un solo destino");
    }
    const id_cc = cedis[0];

    const activas = await m.getLineasFleterasActivas(client, [d.id_linea_fletera]);
    if (!activas.length) falla("La línea fletera no existe o está dada de baja");

    const idsConceptos = [...new Set(d.conceptos.map((c) => c.id_concepto))];
    if (idsConceptos.length) {
        const conceptosOk = await m.getConceptosActivos(client, idsConceptos);
        if (idsConceptos.some((id) => !conceptosOk.includes(id))) falla("Algún gasto adicional no existe o está dado de baja");
    }

    const desv = await calcularDesviacion(client, id_cc, d);
    const motivos = await resolverMotivosViaje(client, d, desv);
    const id_no_planeado = await validarAdicionales(client, d, idsAdicionalesActuales);

    return { id_cc, desv, motivos, id_no_planeado };
};

// Crea, actualiza o cancela los viajes adicionales del borrador
const sincronizarAdicionales = async (client, id_principal, d, id_no_planeado, idsActuales, id_usuario) => {
    const enviados = d.adicionales.filter((a) => a.id_flete).map((a) => a.id_flete);
    await m.cancelarAdicionales(
        client,
        idsActuales.filter((id) => !enviados.includes(id)),
        id_usuario
    );
    const folios = [];
    for (const a of d.adicionales) {
        if (a.id_flete) {
            await m.actualizarAdicional(client, a.id_flete, d.fecha, a, id_no_planeado, id_usuario);
            folios.push(a.id_flete);
        } else {
            const nuevo = await m.crearAdicional(client, id_principal, d.fecha, a, id_no_planeado, id_usuario);
            folios.push(nuevo.id_flete);
        }
    }
    return folios;
};

const resumen = (desv, foliosAdicionales) => {
    const avisos = [];
    if (desv.presupuesto === null) {
        avisos.push(
            `No hay tarifa vigente de ${desv.unidad} de Colima a ese CEDIS: se guardó con sus motivos y al confirmar el despacho va con el gerente.`
        );
    } else if (desv.excedente > 0) {
        avisos.push(`Pasa la tarifa de ${desv.unidad} por ${pesos(desv.excedente)}: al confirmar el despacho va con el gerente.`);
    }
    if (foliosAdicionales.length) {
        avisos.push(
            `Viaje(s) adicional(es) con OC ${foliosAdicionales.join(", ")}: son desviación y al confirmar el despacho pasan a autorización.`
        );
    }
    return avisos;
};

// ----------------------------------------------------------------------------

const getCatalogos = async (req, res) => {
    try {
        res.status(200).json(await m.getCatalogos());
    } catch (error) {
        responder(res, error, "obtener los catálogos del flete");
    }
};

const getTarifa = async (req, res) => {
    try {
        const { id_cc, fecha, tipo_unidad } = req.filtros;
        res.status(200).json(await m.getTarifa(id_cc, fecha, tipo_unidad));
    } catch (error) {
        responder(res, error, "obtener la tarifa");
    }
};

const getSinFlete = async (req, res) => {
    try {
        res.status(200).json(await m.getLineasSinFlete(req.filtros));
    } catch (error) {
        responder(res, error, "obtener la producción sin flete");
    }
};

const getBorradores = async (req, res) => {
    try {
        res.status(200).json(await m.getBorradores());
    } catch (error) {
        responder(res, error, "obtener los fletes planeados");
    }
};

const crear = async (req, res) => {
    try {
        const d = req.body;
        if (d.adicionales.some((a) => a.id_flete)) falla("Un viaje adicional nuevo no lleva OC", 400);
        const r = await enTransaccion(async (client) => {
            const { id_cc, desv, motivos, id_no_planeado } = await validarDatos(client, d);
            const flete = await m.crearBorrador(client, { ...d, ...motivos, id_cc }, req.id_usuario);
            await m.reemplazarConceptos(client, flete.id_flete, d.conceptos);
            const folios = await sincronizarAdicionales(client, flete.id_flete, d, id_no_planeado, [], req.id_usuario);
            await m.ligarLineas(client, flete.id_flete, d.ids);
            return { flete, desv, folios };
        });
        res.status(201).json({
            mensaje: `OC ${r.flete.id_flete} (${r.desv.unidad}) planeada en borrador con ${d.ids.length} línea(s)`,
            id_flete: r.flete.id_flete,
            presupuesto: r.desv.presupuesto,
            desviacion: r.desv.excedente,
            avisos: resumen(r.desv, r.folios)
        });
    } catch (error) {
        responder(res, error, "planear el flete");
    }
};

const actualizar = async (req, res) => {
    try {
        const id = req.params.id;
        const d = req.body;
        const r = await enTransaccion(async (client) => {
            const actual = await m.bloquearBorrador(client, id);
            if (!actual) falla("OC no encontrada", 404);
            if (Number(actual.estado) !== 5) falla(`La OC ${id} ya no está en borrador: no se corrige`);
            const idsActuales = await m.getIdsAdicionales(client, id);
            const { id_cc, desv, motivos, id_no_planeado } = await validarDatos(client, d, id, idsActuales);
            const flete = await m.actualizarBorrador(client, id, { ...d, ...motivos, id_cc }, req.id_usuario);
            await m.reemplazarConceptos(client, id, d.conceptos);
            const folios = await sincronizarAdicionales(client, id, d, id_no_planeado, idsActuales, req.id_usuario);
            await m.ligarLineas(client, id, d.ids);
            return { flete, desv, folios };
        });
        res.status(200).json({
            mensaje: `OC ${id} actualizada`,
            id_flete: r.flete.id_flete,
            presupuesto: r.desv.presupuesto,
            desviacion: r.desv.excedente,
            avisos: resumen(r.desv, r.folios)
        });
    } catch (error) {
        responder(res, error, "actualizar el flete planeado");
    }
};

const cancelar = async (req, res) => {
    try {
        const id = req.params.id;
        await enTransaccion(async (client) => {
            const actual = await m.bloquearBorrador(client, id);
            if (!actual) falla("OC no encontrada", 404);
            if (Number(actual.estado) !== 5) falla(`La OC ${id} ya no está en borrador: no se cancela aquí`);
            await m.cancelarBorrador(client, id, req.id_usuario);
        });
        res.status(200).json({ mensaje: `OC ${id} cancelada con sus viajes adicionales: sus líneas quedan sin flete` });
    } catch (error) {
        responder(res, error, "cancelar el flete planeado");
    }
};

export const fletesPlaneadosController = {
    getCatalogos,
    getTarifa,
    getSinFlete,
    getBorradores,
    crear,
    actualizar,
    cancelar
};
