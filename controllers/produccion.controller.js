import produccionModel from "../models/produccion.model.js";
import fincasModel from "../models/fincas.model.js";
import camarasModel from "../models/camaras.model.js";

// ============================================================================
// PRODUCCIÓN
// ============================================================================
// req.camaras lo pone el middleware cargarAlcance:
//     null  -> Admin / Coordinador (ven todas las plantas)
//     [...] -> Supervisor / Operativo (solo las suyas)
//
// DOS CAPAS DE ALCANCE, Y LAS DOS HACEN FALTA
//   1. LECTURA: el modelo recibe req.camaras y filtra en el SQL.
//   2. ESCRITURA: validarCamaraEnAlcance("body") revisa el id_camara que
//      llega en el cuerpo de la petición.
//
// LA COHERENCIA FINCA ↔ PRODUCTOR SE VALIDA AQUÍ
//   produccion guarda ambas FK por separado, y nada en la BD obliga a que
//   el productor sea el dueño de esa finca.
//
// CAMBIO DE PREENFRÍO (PATCH /:id/camara)
//   Cambia el PLAN, no la fruta que ya está en cámara:
//     · Nada recibido      → se cambia libremente
//     · Recepción parcial  → se cambia; aplica a lo que falta por llegar.
//                            Lo ya recibido sigue en su cámara (si hay que
//                            moverlo, es un movimiento de inventario)
//     · Recibida completa  → no se cambia: ya no hay nada que planear
// ============================================================================

// GET /api/preenfrio/produccion?semana=38&estado=1&buscar=texto
const getProduccion = async (req, res) => {
    try {
        const {
            semana,
            estado,
            id_camara,
            id_finca,
            id_cc,
            fecha_desde,
            fecha_hasta,
            buscar
        } = req.query;

        const produccion = await produccionModel.getProduccion(
            {
                semana: semana ? Number(semana) : null,
                estado: estado !== undefined && estado !== "" ? Number(estado) : null,
                id_camara: id_camara ? Number(id_camara) : null,
                id_finca: id_finca ? Number(id_finca) : null,
                id_cc: id_cc ? Number(id_cc) : null,
                fecha_desde: fecha_desde || null,
                fecha_hasta: fecha_hasta || null,
                buscar: buscar || null
            },
            req.camaras
        );

        res.status(200).json(produccion);
    } catch (error) {
        console.error("Error al obtener produccion:", error);
        res.status(500).json({ error: "Error al obtener la producción" });
    }
};

// GET /api/preenfrio/produccion/:id
const getProduccionById = async (req, res) => {
    try {
        const { id } = req.params;
        const produccion = await produccionModel.getProduccionById(id);

        if (!produccion) {
            return res.status(404).json({ error: "Producción no encontrada" });
        }

        // El alcance se valida DESPUÉS de traerla, para distinguir entre
        // "no existe" (404) y "existe pero no es de tu planta" (403).
        if (Array.isArray(req.camaras)) {
            if (
                produccion.id_camara === null ||
                !req.camaras.includes(Number(produccion.id_camara))
            ) {
                return res.status(403).json({
                    error: "No tienes acceso a esa producción"
                });
            }
        }

        res.status(200).json(produccion);
    } catch (error) {
        console.error("Error al obtener produccion:", error);
        res.status(500).json({ error: "Error al obtener la producción" });
    }
};

// GET /api/preenfrio/produccion/resumen?semana=38
const getResumenSemana = async (req, res) => {
    try {
        const { semana } = req.query;
        const resumen = await produccionModel.getResumenSemana(
            semana ? Number(semana) : null,
            req.camaras
        );
        res.status(200).json(resumen);
    } catch (error) {
        console.error("Error al obtener el resumen:", error);
        res.status(500).json({ error: "Error al obtener el resumen" });
    }
};

// ----------------------------------------------------------------------------
// Validación compartida entre alta y edición
// ----------------------------------------------------------------------------
const validarCoherencia = async ({ id_finca, id_productor, id_camara }) => {
    // 1) La finca existe y está activa
    const finca = await fincasModel.getFincaById(id_finca);
    if (!finca) {
        return { status: 409, error: "La finca indicada no existe" };
    }
    if (finca.estado === 0) {
        return {
            status: 409,
            error: `La finca "${finca.nombre}" está dada de baja. Reactívala antes de planear fruta suya.`
        };
    }

    // 2) El productor corresponde a esa finca
    if (Number(finca.id_productor) !== Number(id_productor)) {
        return {
            status: 409,
            error: `La finca "${finca.nombre}" pertenece a ${finca.nombre_productor} (id ${finca.id_productor}), no al productor ${id_productor}. El código de lote quedaría inconsistente.`
        };
    }

    // 3) La cámara existe, está operativa y es preenfrío o conservación
    //    (NULL = directo de finca)
    if (id_camara !== null && id_camara !== undefined) {
        const problema = await validarCamaraPreenfrio(id_camara);
        if (problema) return problema;
    }

    return null;
};

/** La cámara existe, está activa y es preenfrío (1) o conservación (2). */
const validarCamaraPreenfrio = async (id_camara) => {
    const camara = await camarasModel.getCamaraById(id_camara);
    if (!camara) {
        return { status: 409, error: "La cámara indicada no existe" };
    }
    if (Number(camara.estado) === 0) {
        return {
            status: 409,
            error: `La cámara "${camara.nombre_camara}" está fuera de servicio`
        };
    }
    if (![1, 2].includes(Number(camara.tipo_camara))) {
        return {
            status: 409,
            error: `"${camara.nombre_camara}" no es preenfrío ni conservación: no se le asigna producción.`
        };
    }
    return null;
};

// POST /api/preenfrio/produccion
const createProduccion = async (req, res) => {
    try {
        const problema = await validarCoherencia(req.body);
        if (problema) {
            return res.status(problema.status).json({ error: problema.error });
        }

        const nueva = await produccionModel.createProduccion(req.body);

        if (!nueva) {
            return res.status(409).json({
                error: "No se pudo generar el código de lote: revisa que la finca, el productor y el SKU existan"
            });
        }

        const completa = await produccionModel.getProduccionById(nueva.id_produccion);
        res.status(201).json(completa);
    } catch (error) {
        console.error("Error al crear produccion:", error);
        if (error.code === "23503") {
            return res.status(409).json({
                error: "Alguno de los catálogos indicados no existe (finca, productor, SKU, cliente o cámara)"
            });
        }
        res.status(500).json({
            error: "Error al crear la producción" +
                (error.message ? `: ${error.message}` : "")
        });
    }
};

// PUT /api/preenfrio/produccion/:id
const updateProduccion = async (req, res) => {
    try {
        const { id } = req.params;

        const existente = await produccionModel.getProduccionById(id);
        if (!existente) {
            return res.status(404).json({ error: "Producción no encontrada" });
        }

        if (Array.isArray(req.camaras)) {
            if (
                existente.id_camara === null ||
                !req.camaras.includes(Number(existente.id_camara))
            ) {
                return res.status(403).json({
                    error: "No tienes acceso a esa producción"
                });
            }
        }

        if (existente.estado === 0) {
            return res.status(409).json({
                error: "La producción está cancelada. Reactívala antes de editarla."
            });
        }

        const problema = await validarCoherencia(req.body);
        if (problema) {
            return res.status(problema.status).json({ error: problema.error });
        }

        const dependencias = await produccionModel.getDependencias(id);
        const yaRecibio = Number(dependencias.recepciones) > 0;

        const actualizada = await produccionModel.updateProduccion(id, req.body);
        if (!actualizada) {
            return res.status(409).json({
                error: "No se pudo recalcular el código de lote: revisa la finca, el productor y el SKU"
            });
        }

        const completa = await produccionModel.getProduccionById(id);

        let aviso = null;
        if (yaRecibio && existente.codigo_lote !== completa.codigo_lote) {
            aviso = `Esta producción ya tiene ${dependencias.recepciones} recepción(es) registrada(s) y el código de lote cambió de "${existente.codigo_lote}" a "${completa.codigo_lote}". Verifica las etiquetas físicas de la fruta que ya está en cámara.`;
        }

        res.status(200).json({ ...completa, aviso });
    } catch (error) {
        console.error("Error al actualizar produccion:", error);
        if (error.code === "23503") {
            return res.status(409).json({
                error: "Alguno de los catálogos indicados no existe"
            });
        }
        res.status(500).json({ error: "Error al actualizar la producción" });
    }
};

// ----------------------------------------------------------------------------
// PATCH /api/preenfrio/produccion/:id/camara
// ----------------------------------------------------------------------------
// Cambiar el preenfrío asignado (o marcar CEDA directo con id_camara null).
// Cambia el plan: lo que ya llegó sigue en la cámara donde se recibió.
const reasignarCamara = async (req, res) => {
    try {
        const { id } = req.params;
        const { id_camara } = req.body;

        const existente = await produccionModel.getProduccionById(id);
        if (!existente) {
            return res.status(404).json({ error: "Producción no encontrada" });
        }

        // Alcance sobre la cámara ACTUAL. La de destino ya la validó
        // validarCamaraEnAlcance("body") en la cadena de la ruta.
        if (Array.isArray(req.camaras)) {
            if (
                existente.id_camara === null ||
                !req.camaras.includes(Number(existente.id_camara))
            ) {
                return res.status(403).json({
                    error: "No tienes acceso a esa producción"
                });
            }
        }

        if (Number(existente.estado) === 0) {
            return res.status(409).json({ error: "La producción está cancelada" });
        }

        // Ya llegó todo: no queda nada que planear
        if (Number(existente.estado) === 3) {
            return res.status(409).json({
                error: `El lote ${existente.codigo_lote} ya se recibió completo en "${existente.nombre_camara ?? "su cámara"}". Para moverlo usa Movimientos.`
            });
        }

        const actual = existente.id_camara === null ? null : Number(existente.id_camara);
        const nueva = id_camara === null || id_camara === undefined ? null : Number(id_camara);
        if (actual === nueva) {
            return res.status(409).json({
                error: nueva === null ? "La producción ya está como directo de finca" : `El lote ya está asignado a "${existente.nombre_camara}"`
            });
        }

        if (nueva !== null) {
            const problema = await validarCamaraPreenfrio(nueva);
            if (problema) {
                return res.status(problema.status).json({ error: problema.error });
            }
        }

        await produccionModel.reasignarCamara(id, nueva);
        const completa = await produccionModel.getProduccionById(id);

        // Recepción parcial: lo recibido se queda donde está
        const avisos = [];
        const recibidas = Number(existente.tarimas_recibidas ?? 0);
        const cajasRecibidas = Number(existente.cajas_recibidas ?? 0);
        if (Number(existente.estado) === 2 || cajasRecibidas > 0) {
            avisos.push(
                `Ya se habían recibido ${recibidas} tarima(s) y ${cajasRecibidas} cajas en "${existente.nombre_camara}": esa fruta se queda ahí. El cambio aplica a lo que falta por llegar.`
            );
        }

        const destino = nueva === null ? "directo de finca (sin cámara)" : `"${completa.nombre_camara}"`;
        res.status(200).json({
            mensaje: `Lote ${completa.codigo_lote}: ${existente.nombre_camara ?? "sin cámara"} → ${destino}`,
            produccion: completa,
            avisos
        });
    } catch (error) {
        console.error("Error al reasignar la camara:", error);
        res.status(500).json({ error: "Error al cambiar la cámara" });
    }
};

// DELETE /api/preenfrio/produccion/:id
const cancelarProduccion = async (req, res) => {
    try {
        const { id } = req.params;

        const existente = await produccionModel.getProduccionById(id);
        if (!existente) {
            return res.status(404).json({ error: "Producción no encontrada" });
        }

        if (Array.isArray(req.camaras)) {
            if (
                existente.id_camara === null ||
                !req.camaras.includes(Number(existente.id_camara))
            ) {
                return res.status(403).json({
                    error: "No tienes acceso a esa producción"
                });
            }
        }

        if (existente.estado === 0) {
            return res.status(409).json({
                error: "La producción ya está cancelada"
            });
        }

        const dependencias = await produccionModel.getDependencias(id);

        if (Number(dependencias.lineas_despacho) > 0) {
            return res.status(409).json({
                error: `No se puede cancelar: la producción ya tiene ${dependencias.lineas_despacho} línea(s) de despacho. Esa fruta ya salió.`
            });
        }

        const produccion = await produccionModel.cancelarProduccion(id);

        res.status(200).json({
            mensaje: Number(dependencias.recepciones) > 0
                ? `Producción cancelada. OJO: tiene ${dependencias.recepciones} recepción(es) y su fruta sigue ocupando cámara. Revisa el inventario.`
                : "Producción cancelada correctamente",
            produccion,
            dependencias
        });
    } catch (error) {
        console.error("Error al cancelar la produccion:", error);
        res.status(500).json({ error: "Error al cancelar la producción" });
    }
};

// PATCH /api/preenfrio/produccion/:id/reactivar
const reactivarProduccion = async (req, res) => {
    try {
        const { id } = req.params;

        const existente = await produccionModel.getProduccionById(id);
        if (!existente) {
            return res.status(404).json({ error: "Producción no encontrada" });
        }

        if (Array.isArray(req.camaras)) {
            if (
                existente.id_camara === null ||
                !req.camaras.includes(Number(existente.id_camara))
            ) {
                return res.status(403).json({
                    error: "No tienes acceso a esa producción"
                });
            }
        }

        if (existente.estado !== 0) {
            return res.status(409).json({
                error: "La producción no está cancelada"
            });
        }

        await produccionModel.reactivarProduccion(id);
        const completa = await produccionModel.getProduccionById(id);

        res.status(200).json({
            mensaje: `Producción reactivada con estado "${completa.estado_texto}"`,
            produccion: completa
        });
    } catch (error) {
        console.error("Error al reactivar la produccion:", error);
        res.status(500).json({ error: "Error al reactivar la producción" });
    }
};

export const produccionController = {
    getProduccion,
    getProduccionById,
    getResumenSemana,
    createProduccion,
    updateProduccion,
    reasignarCamara,
    cancelarProduccion,
    reactivarProduccion
};
