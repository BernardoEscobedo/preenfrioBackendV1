import { db } from "../database/connection.database.js";
import m from "../models/temporales.model.js";
import { zonasActuales } from "../utils/contextoZona.js";
import mTransporte from "../models/despachoCompleto.model.js";

// ============================================================================
// CAJAS TEMPORALES · operativo+
// ============================================================================
//   GET  /temporales                     cajas abiertas con su contenido
//   GET  /temporales/:id/fruta           lotes dentro de la caja
//   GET  /temporales/destinos?excluir=   cámaras operando (destinos)
//   GET  /temporales/recepcion/:id_camara
//        ¿la cámara planeada está fuera de servicio? y dónde recibir
//   POST /temporales/reubicar            saca TODA la fruta de una cámara
//        fuera de servicio (o de una caja) hacia una caja nueva, una caja
//        abierta u otra cámara operando
//   POST /temporales/:id/cerrar          cierra una caja vacía
//   POST /temporales/contratar           contrata una caja refrigerada como
//        preenfrío temporal: ligada a una cámara (fuera de servicio o llena)
//        o solo a una zona (zonas sin preenfrío). Permiso:
//        mantenimientos.contratar_caja. El costo lo captura Transporte.
//        La caja y el tracto (opcional) se eligen o se dan de alta ahí mismo.
//
// La fruta nunca sale del inventario: la caja es una cámara más (tipo 3).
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

const sinAlcance = (req, camara) =>
    Array.isArray(req.camaras) &&
    !req.camaras.includes(Number(camara.id_camara)) &&
    !(camara.id_camara_origen && req.camaras.includes(Number(camara.id_camara_origen)));

const responder = (res, error, contexto) => {
    if (error instanceof ErrorNegocio) return res.status(error.status).json({ error: error.message });
    console.error(`Error al ${contexto}:`, error);
    if (error.code === "P0001") return res.status(409).json({ error: error.message });
    if (error.code === "23505") return res.status(409).json({ error: "Ya existe una cámara con ese nombre: intenta de nuevo en un minuto" });
    if (error.code === "23514") return res.status(409).json({ error: `La BD rechazó el dato: ${error.message}` });
    res.status(500).json({ error: `Error al ${contexto}` });
};

const getAbiertas = async (req, res) => {
    try {
        res.status(200).json(await m.getAbiertas(req.camaras));
    } catch (error) {
        responder(res, error, "obtener las cajas temporales");
    }
};

const getFruta = async (req, res) => {
    try {
        const caja = await m.getCamara(db, req.params.id);
        if (!caja || !caja.es_temporal) return res.status(404).json({ error: "Caja temporal no encontrada" });
        if (sinAlcance(req, caja)) return res.status(403).json({ error: "No tienes acceso a esa caja" });
        res.status(200).json(await m.getFruta(caja.id_camara));
    } catch (error) {
        responder(res, error, "obtener la fruta de la caja");
    }
};

const getDestinos = async (req, res) => {
    try {
        const excluir = Number(req.query.excluir) || 0;
        res.status(200).json(await m.getDestinos(excluir, req.camaras));
    } catch (error) {
        responder(res, error, "obtener los destinos");
    }
};

const getDestinosRecepcion = async (req, res) => {
    try {
        const id = Number(req.params.id_camara);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "Cámara inválida" });
        const filas = await m.getDestinosRecepcion(id, req.camaras);
        const planeada = filas.find((f) => Number(f.id_camara) === id) ?? null;
        res.status(200).json({
            planeada,
            opciones: filas.filter((f) => !f.bloqueada)
        });
    } catch (error) {
        responder(res, error, "obtener dónde recibir");
    }
};

// ----------------------------------------------------------------------------
// POST /temporales/reubicar
// body: { id_camara_origen, destino: { id_camara } | { nueva: { id_linea_fletera,
//         id_caja_refrigerada, capacidad } } }
// ----------------------------------------------------------------------------
const reubicar = async (req, res) => {
    const { id_camara_origen, destino } = req.body;
    const client = await db.connect();
    try {
        await client.query("BEGIN");

        const origen = await m.getCamara(client, id_camara_origen);
        if (!origen) falla("La cámara de origen no existe", 404);
        if (sinAlcance(req, origen)) falla(`No tienes acceso a "${origen.nombre_camara}"`, 403);

        let idDestino = destino.id_camara ?? null;
        let nueva = false;
        if (!idDestino) {
            // La caja nueva pertenece a la planta de la cámara de origen
            const raiz = origen.es_temporal && origen.id_camara_origen ? origen.id_camara_origen : origen.id_camara;
            idDestino = await m.abrir(client, { id_camara_origen: raiz, ...destino.nueva });
            nueva = true;
        } else {
            const d = await m.getCamara(client, idDestino);
            if (!d) falla("La cámara destino no existe", 404);
            if (sinAlcance(req, d)) falla(`No tienes acceso a "${d.nombre_camara}"`, 403);
        }

        const r = await m.reubicar(client, origen.id_camara, idDestino, req.id_usuario ?? null);

        // Una caja que quedó vacía al reingresar su fruta se cierra sola
        let cerrada = false;
        if (origen.es_temporal && (await m.estaVacia(client, origen.id_camara))) {
            cerrada = Boolean(await m.cerrar(client, origen.id_camara));
        }

        await client.query("COMMIT");

        const avisos = [];
        if (r.procesos_cola > 0) {
            avisos.push(
                `${r.procesos_cola} proceso(s) en cola pasaron a "${r.destino}"; ${r.cola_ingresados} entraron y el resto sigue en espera.`
            );
        }
        if (cerrada) avisos.push(`"${r.origen}" quedó vacía y se cerró.`);

        res.status(201).json({
            mensaje: `${r.tarimas} tarima(s) y ${r.cajas} cajas pasaron de "${r.origen}" a "${r.destino}"${nueva ? " (caja nueva)" : ""}.`,
            id_camara_destino: idDestino,
            resultado: r,
            avisos
        });
    } catch (error) {
        await client.query("ROLLBACK");
        responder(res, error, "reubicar la fruta");
    } finally {
        client.release();
    }
};

// POST /temporales/:id/cerrar — solo vacía
const cerrar = async (req, res) => {
    const client = await db.connect();
    try {
        await client.query("BEGIN");
        const caja = await m.getCamara(client, req.params.id);
        if (!caja || !caja.es_temporal) falla("Caja temporal no encontrada", 404);
        if (sinAlcance(req, caja)) falla("No tienes acceso a esa caja", 403);
        if (Number(caja.estado) !== 1) falla("La caja ya estaba cerrada");
        if (!(await m.estaVacia(client, caja.id_camara))) {
            falla("La caja todavía tiene fruta: reingrésala a una cámara o despáchala antes de cerrarla");
        }
        await m.cerrar(client, caja.id_camara);
        await client.query("COMMIT");
        res.status(200).json({ mensaje: `"${caja.nombre_camara}" cerrada` });
    } catch (error) {
        await client.query("ROLLBACK");
        responder(res, error, "cerrar la caja");
    } finally {
        client.release();
    }
};

// ----------------------------------------------------------------------------
// POST /temporales/contratar
// body: { id_camara_origen?, id_zona?, id_linea_fletera, id_caja_refrigerada, capacidad }
// ----------------------------------------------------------------------------
export const validarContratar = (req, res, next) => {
    const b = req.body ?? {};
    const entero = (v) => (v === undefined || v === null || v === "" ? null : Number(v));
    const ok = (n) => Number.isInteger(n) && n > 0;
    const placa = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const texto = (v) => String(v ?? "").trim().toUpperCase();

    // Pieza: { id } existente · { nuevo: {...} } alta en el momento
    const pieza = (p, nombre, conLargo) => {
        if (!p || typeof p !== "object") return null;
        if (p.id !== undefined && p.id !== null && p.id !== "") return ok(Number(p.id)) ? { id: Number(p.id) } : `${nombre}: inválida`;
        if (p.nuevo && typeof p.nuevo === "object") {
            const placas = placa(p.nuevo.placas);
            const numero_economico = texto(p.nuevo.numero_economico);
            if (!placas || placas.length > 10) return `${nombre}: placas obligatorias (máx. 10 sin guiones)`;
            if (!numero_economico || numero_economico.length > 10) return `${nombre}: número económico obligatorio (máx. 10)`;
            const nuevo = { placas, numero_economico };
            if (conLargo) {
                const l = entero(p.nuevo.largo_pies);
                if (l !== null && !ok(l)) return `${nombre}: el largo debe ser un entero`;
                nuevo.largo_pies = l;
            }
            return { nuevo };
        }
        return null;
    };

    const d = {
        id_camara_origen: entero(b.id_camara_origen),
        id_zona: entero(b.id_zona),
        id_linea_fletera: entero(b.id_linea_fletera),
        capacidad: entero(b.capacidad)
    };
    if (d.id_camara_origen !== null && !ok(d.id_camara_origen)) return res.status(400).json({ error: "Cámara inválida" });
    if (d.id_camara_origen === null && !ok(d.id_zona)) return res.status(400).json({ error: "Elige la cámara que cubre la caja o la zona" });
    if (!ok(d.id_linea_fletera)) return res.status(400).json({ error: "Elige la línea fletera" });
    if (!Number.isInteger(d.capacidad) || d.capacidad < 1 || d.capacidad > 40) {
        return res.status(400).json({ error: "La capacidad de la caja es de 1 a 40 tarimas" });
    }

    // Caja: { caja: {id}|{nuevo} } o el id_caja_refrigerada de antes
    const caja = pieza(b.caja ?? (b.id_caja_refrigerada ? { id: b.id_caja_refrigerada } : null), "Caja", true);
    if (!caja) return res.status(400).json({ error: "Elige la caja refrigerada o dala de alta" });
    if (typeof caja === "string") return res.status(400).json({ error: caja });

    // Tracto: opcional
    const tracto = b.tracto ? pieza(b.tracto, "Tracto", false) : null;
    if (typeof tracto === "string") return res.status(400).json({ error: tracto });

    req.body = { ...d, caja, tracto };
    next();
};

const contratar = async (req, res) => {
    const d = req.body;
    let contratada = { altas: [], placasTracto: null };
    const client = await db.connect();
    try {
        await client.query("BEGIN");
        let idZona = d.id_zona;
        let origen = null;
        if (d.id_camara_origen) {
            origen = await m.getOrigenContrato(client, d.id_camara_origen);
            if (!origen || Number(origen.estado) !== 1) falla("La cámara no existe o está dada de baja", 404);
            if (origen.es_temporal || ![1, 2].includes(Number(origen.tipo_camara))) {
                falla("La caja se liga a un preenfrío o una conservación");
            }
            if (Array.isArray(req.camaras) && !req.camaras.includes(Number(origen.id_camara))) {
                falla(`No tienes acceso a "${origen.nombre_camara}"`, 403);
            }
            idZona = Number(origen.id_zona);
        }
        const zonas = zonasActuales();
        if (zonas !== null && !zonas.includes(Number(idZona))) falla("Esa zona no es de las tuyas", 403);

        // ---- Caja refrigerada: existente o alta ----
        const altas = [];
        let idCaja;
        if (d.caja.id) {
            const k = await mTransporte.getCaja(client, d.caja.id);
            if (!k || Number(k.estado) !== 1) falla("La caja refrigerada no existe o está dada de baja");
            if (k.id_linea_fletera !== null && Number(k.id_linea_fletera) !== d.id_linea_fletera) falla(`La caja ${k.placas} es de otra línea fletera`);
            idCaja = Number(k.id_caja_refrigerada);
        } else {
            const dup = await mTransporte.cajaPorPlacas(client, d.caja.nuevo.placas);
            if (dup) falla(`Las placas ${dup.placas} ya están registradas como caja: elígela de la lista`);
            const k = await mTransporte.crearCaja(client, { id_linea_fletera: d.id_linea_fletera, ...d.caja.nuevo });
            idCaja = Number(k.id_caja_refrigerada);
            altas.push(`caja ${k.placas}`);
        }

        // ---- Tracto (opcional): existente o alta ----
        let idTracto = null;
        let placasTracto = null;
        if (d.tracto?.id) {
            const t = await mTransporte.getTracto(client, d.tracto.id);
            if (!t || Number(t.estado) !== 1) falla("El tractocamión no existe o está dado de baja");
            if (t.id_linea_fletera !== null && Number(t.id_linea_fletera) !== d.id_linea_fletera) falla(`El tracto ${t.placas} es de otra línea fletera`);
            idTracto = Number(t.id_tractocamion);
            placasTracto = t.placas;
        } else if (d.tracto?.nuevo) {
            const dup = await mTransporte.tractoPorPlacas(client, d.tracto.nuevo.placas);
            if (dup) falla(`Las placas ${dup.placas} ya están registradas como tractocamión: elígelo de la lista`);
            const t = await mTransporte.crearTracto(client, { id_linea_fletera: d.id_linea_fletera, ...d.tracto.nuevo });
            idTracto = Number(t.id_tractocamion);
            placasTracto = t.placas;
            altas.push(`tracto ${t.placas}`);
        }

        const id = await m.contratar(client, {
            ...d,
            id_caja_refrigerada: idCaja,
            id_camara_origen: origen ? origen.id_camara : null,
            id_zona: idZona
        });
        if (idTracto) await m.setTracto(client, id, idTracto);
        const caja = await m.getCamara(client, id);
        await client.query("COMMIT");
        contratada = { altas, placasTracto };

        const motivo = !origen ? "zona sin preenfrío" : origen.bloqueada ? "cámara fuera de servicio" : "cámara llena";
        res.status(201).json({
            mensaje: `Caja "${caja.nombre_camara}" contratada (${d.capacidad} tarimas${contratada.placasTracto ? ` · tracto ${contratada.placasTracto}` : ""}) · ${origen ? `cubre ${origen.nombre_camara}` : "ligada a la zona"}.`,
            id_camara: id,
            avisos: [
                `Motivo: ${motivo}. Ya aparece en Recepciones, Bloques y pulpeos, Procesos en cámara y Movimientos.`,
                "El costo de la renta lo captura el coordinador de transporte en Costos de transporte.",
                ...(contratada.altas.length ? [`Se dieron de alta: ${contratada.altas.join(", ")}.`] : [])
            ]
        });
    } catch (error) {
        await client.query("ROLLBACK");
        responder(res, error, "contratar la caja");
    } finally {
        client.release();
    }
};

export const temporalesController = {
    contratar,
    getAbiertas,
    getFruta,
    getDestinos,
    getDestinosRecepcion,
    reubicar,
    cerrar
};
