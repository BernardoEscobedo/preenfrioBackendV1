import { db } from "../database/connection.database.js";
import m, { ZONA_COLIMA } from "../models/fletesPlaneados.model.js";

// ============================================================================
// FLETES PLANEADOS (BORRADOR) · COLIMA
// ============================================================================
//   GET    /fletes-planeados/catalogos            líneas fleteras, adicionales, motivos
//   GET    /fletes-planeados/tarifa?id_cc&fecha   tarifa vigente Colima → CEDIS
//   GET    /fletes-planeados/sin-flete?semana&fecha_empaque
//   GET    /fletes-planeados                       borradores con sus líneas
//   POST   /fletes-planeados                       crea borrador (id_flete = OC)
//   PUT    /fletes-planeados/:id                   corrige borrador
//   DELETE /fletes-planeados/:id                   cancela borrador y suelta líneas
//
// Reglas:
//   · Solo producción de Colima, no cancelada y que no haya salido en un
//     despacho cerrado.
//   · Todas las líneas de una OC van al MISMO CEDIS (la tarifa es por CEDIS).
//   · Una línea solo puede estar en un borrador a la vez.
//   · DESVIACIÓN = (viaje + gastos adicionales) − tarifa vigente.
//     Si pasa la tarifa, o si no hay tarifa, los motivos de nivel 2 y 3
//     son OBLIGATORIOS ya desde el borrador.
//   · Mientras está en borrador se corrige todo. Al confirmar el despacho
//     se liga y ya no se corrige (siguiente paso).
// ============================================================================

class ErrorNegocio extends Error {
    constructor(mensaje, status = 409) {
        super(mensaje);
        this.status = status;
    }
}
const falla = (mensaje, status) => {
    throw new ErrorNegocio(mensaje, status);
};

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
// Desviación del borrador: viaje + adicionales contra la tarifa vigente
// ----------------------------------------------------------------------------
const calcularDesviacion = async (client, id_cc, d) => {
    const tarifa = await m.getTarifa(id_cc, d.fecha, client);
    const adicionales = d.conceptos.reduce((s, c) => s + Number(c.monto), 0);
    const total = Number(d.monto_viaje) + adicionales;
    const presupuesto = tarifa ? Number(tarifa.monto) : null;
    const excedente = presupuesto === null ? null : Math.round((total - presupuesto) * 100) / 100;
    return {
        presupuesto,
        total,
        excedente,
        esDesviacion: presupuesto === null || excedente > 0
    };
};

// Motivos obligatorios cuando hay desviación; si no hay, se limpian
const resolverMotivos = async (client, d, desv) => {
    if (!desv.esDesviacion) return { id_motivo_n1: null, id_motivo_n2: null, id_motivo_n3: null };

    if (!d.id_motivo_n2 || !d.id_motivo_n3) {
        falla(
            desv.presupuesto === null
                ? "No hay tarifa vigente a ese CEDIS: indica el motivo de nivel 2 y de nivel 3"
                : `El flete pasa la tarifa por ${pesos(desv.excedente)} (viaje + adicionales): indica el motivo de nivel 2 y de nivel 3`,
            400
        );
    }

    const niveles = new Map(
        (await m.getNivelesMotivos(client, [d.id_motivo_n2, d.id_motivo_n3])).map((r) => [Number(r.id_motivo), Number(r.nivel)])
    );
    if (niveles.get(d.id_motivo_n2) !== 2) falla("El motivo de nivel 2 no es válido");
    if (niveles.get(d.id_motivo_n3) !== 3) falla("El motivo de nivel 3 no es válido");

    const id_motivo_n1 = await m.getIdMotivoFueraPresupuesto(client);

    // Cascada: si el padre tiene hijos capturados, el hijo debe ser uno de ellos
    if (id_motivo_n1) {
        const hijosN1 = await m.getHijosMotivo(client, id_motivo_n1);
        if (hijosN1.length && !hijosN1.includes(d.id_motivo_n2)) falla("Ese motivo de nivel 2 no corresponde a la desviación");
    }
    const hijosN2 = await m.getHijosMotivo(client, d.id_motivo_n2);
    if (hijosN2.length && !hijosN2.includes(d.id_motivo_n3)) falla("Ese motivo de nivel 3 no corresponde al de nivel 2");

    return { id_motivo_n1, id_motivo_n2: d.id_motivo_n2, id_motivo_n3: d.id_motivo_n3 };
};

// Valida líneas, línea fletera, adicionales y motivos. Regresa lo que se guarda.
const validarDatos = async (client, d, idFleteActual = null) => {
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
        else if (
            l.id_flete !== null &&
            Number(l.estado_flete) !== 0 &&
            Number(l.id_flete) !== Number(idFleteActual)
        ) {
            problemas.push(`${lote} ya está en la OC ${l.id_flete}`);
        }
    }
    if (problemas.length) falla(`No se guardó nada: ${problemas.slice(0, 5).join("; ")}`);

    const cedis = [...new Set(lineas.map((l) => Number(l.id_cc)))];
    if (cedis.length > 1) {
        falla("Las líneas van a CEDIS distintos: una OC es un solo camión a un solo destino");
    }
    const id_cc = cedis[0];

    if (!(await m.lineaFleteraActiva(client, d.id_linea_fletera))) {
        falla("La línea fletera no existe o está dada de baja");
    }

    const idsConceptos = [...new Set(d.conceptos.map((c) => c.id_concepto))];
    if (idsConceptos.length) {
        const activos = await m.getConceptosActivos(client, idsConceptos);
        if (idsConceptos.some((id) => !activos.includes(id))) falla("Algún gasto adicional no existe o está dado de baja");
    }

    const desv = await calcularDesviacion(client, id_cc, d);
    const motivos = await resolverMotivos(client, d, desv);

    return { id_cc, desv, motivos };
};

const resumen = (desv) => {
    if (desv.presupuesto === null) {
        return ["No hay tarifa vigente de Colima a ese CEDIS: se guardó con sus motivos y al confirmar el despacho va con el gerente."];
    }
    if (desv.excedente > 0) {
        return [`Pasa la tarifa por ${pesos(desv.excedente)}: al confirmar el despacho va con el gerente.`];
    }
    return [];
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
        const { id_cc, fecha } = req.filtros;
        res.status(200).json(await m.getTarifa(id_cc, fecha));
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
        const r = await enTransaccion(async (client) => {
            const { id_cc, desv, motivos } = await validarDatos(client, req.body);
            const flete = await m.crearBorrador(client, { ...req.body, ...motivos, id_cc }, req.id_usuario);
            await m.reemplazarConceptos(client, flete.id_flete, req.body.conceptos);
            await m.ligarLineas(client, flete.id_flete, req.body.ids);
            return { flete, desv };
        });
        res.status(201).json({
            mensaje: `OC ${r.flete.id_flete} planeada en borrador con ${req.body.ids.length} línea(s)`,
            id_flete: r.flete.id_flete,
            presupuesto: r.desv.presupuesto,
            desviacion: r.desv.excedente,
            avisos: resumen(r.desv)
        });
    } catch (error) {
        responder(res, error, "planear el flete");
    }
};

const actualizar = async (req, res) => {
    try {
        const id = req.params.id;
        const r = await enTransaccion(async (client) => {
            const actual = await m.bloquearBorrador(client, id);
            if (!actual) falla("OC no encontrada", 404);
            if (Number(actual.estado) !== 5) falla(`La OC ${id} ya no está en borrador: no se corrige`);
            const { id_cc, desv, motivos } = await validarDatos(client, req.body, id);
            const flete = await m.actualizarBorrador(client, id, { ...req.body, ...motivos, id_cc }, req.id_usuario);
            await m.reemplazarConceptos(client, id, req.body.conceptos);
            await m.ligarLineas(client, id, req.body.ids);
            return { flete, desv };
        });
        res.status(200).json({
            mensaje: `OC ${id} actualizada`,
            id_flete: r.flete.id_flete,
            presupuesto: r.desv.presupuesto,
            desviacion: r.desv.excedente,
            avisos: resumen(r.desv)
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
        res.status(200).json({ mensaje: `OC ${id} cancelada: sus líneas quedan sin flete` });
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
