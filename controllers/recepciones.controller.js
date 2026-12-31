import { db } from "../database/connection.database.js";
import recepcionesModel from "../models/recepciones.model.js";
import produccionModel from "../models/produccion.model.js";
import camarasModel from "../models/camaras.model.js";
import {
    verificarEvidenciasRecepcion,
    registrarEvidenciasRecepcion,
    GRUPOS
} from "./recepcionEvidencias.controller.js";
import { ErrorEvidencia } from "./despachoEvidencias.controller.js";

// ============================================================================
// v3 · EVIDENCIA DE RECEPCIÓN OBLIGATORIA
//   /lote         exige 4 fotos (grupo 1) en Completa, Parcial y No llegó
//   /no-planeada  exige 4 fotos MÁS (grupo 2)
//   Se verifican ANTES de abrir la transacción y se registran DENTRO de
//   ella: si la recepción no se guarda, tampoco la evidencia.
// ============================================================================

/** Verifica las fotos o responde el error. Devuelve la lista o null. */
const evidenciasOError = async (req, res, grupo) => {
    try {
        return await verificarEvidenciasRecepcion(req.body.evidencias, { id_usuario: req.id_usuario, grupo });
    } catch (e) {
        if (e instanceof ErrorEvidencia) {
            res.status(e.status).json({ error: e.message });
            return null;
        }
        console.error("Error al verificar la evidencia de recepción:", e);
        res.status(500).json({ error: "No se pudieron verificar las fotos de la recepción" });
        return null;
    }
};

// ============================================================================
// RECEPCIONES
// ============================================================================
// req.camaras lo pone cargarAlcance:
//     null  -> Admin / Coordinador
//     [...] -> Supervisor / Operativo
//
// ⚠️ ESTE CONTROLLER NO TOCA ocupaciones_camaras
//   El INSERT dispara los triggers que reparten la fruta entre la cámara y
//   la cola. Aquí solo se valida ANTES y se informa DESPUÉS.
//
// v2.5 · CANCELAR SÍ LIBERA LA CÁMARA
//   trg_revertir_recepcion (AFTER UPDATE) descuenta lo que esa recepción
//   metió y cierra su fila de cola. Lo que sí hay que seguir avisando: si
//   parte de esa fruta ya se movió o se despachó, la cámara solo descuenta
//   lo que todavía tiene (el trigger corta con GREATEST para no quedar en
//   negativo).
//
// CONFIRMACIÓN Y ALERTAS
//   La recepción por lote (POST /lote) registra varias líneas a la vez y
//   permite confirmarlas como completas o marcar que no llegaron. Las
//   diferencias contra el plan quedan como alerta para el coordinador.
//   Una línea confirmada no acepta más recepciones ni cancelaciones hasta
//   que se reabre (trg_proteger_linea_cerrada responde con P0001).
//
// CORRECCIONES DE LA AUDITORÍA
//   · El aviso de sobre-recepción nunca aparecía. Se leía
//     produccion.tarimas_planeadas, un alias que no existe en el SELECT de
//     producción: llegaba undefined, se volvía 0 y la condición nunca se
//     cumplía. La columna real es estiba_pallets.
//
//   · Al cancelar, las "tarimas liberadas" se calculaban restando
//     tarimas_disponibles de antes y de después. Esa cifra sale de
//     fn_tarimas_disponibles, que nunca baja de 0 y vale 0 en
//     mantenimiento: con la cámara parada salía un falso "solo se liberaron
//     0", y con la cámara sobreocupada salía un número menor al real.
//     Ahora se usa la diferencia de tarimas_ocupadas, que es el dato real.
//
//   · Al reactivar, el aviso de sobreocupación revisaba
//     tarimas_disponibles < 0, que por lo mismo nunca pasa. Ahora compara
//     ocupadas contra la capacidad.
//
//   · Al registrar, desde la segunda recepción de una cámara el mensaje
//     decía "Entraron 0 tarimas": se leía la ocupación tipo 1, que es
//     compartida y solo lleva el id de la PRIMERA recepción. Ahora se usa
//     tarimas_ingresadas (o se deduce de la cola si falta la v2.5).
//
//   · Los rechazos de los triggers (P0001) se respondían como 500. Ahora
//     son 409 con el mensaje de la BD.
// ============================================================================

// GET /api/preenfrio/recepciones?id_produccion=5&estado=1
const getRecepciones = async (req, res) => {
    try {
        const {
            id_produccion,
            id_camara,
            estado,
            fecha_desde,
            fecha_hasta,
            buscar
        } = req.query;

        const recepciones = await recepcionesModel.getRecepciones(
            {
                id_produccion: id_produccion ? Number(id_produccion) : null,
                id_camara: id_camara ? Number(id_camara) : null,
                estado: estado !== undefined && estado !== "" ? Number(estado) : null,
                fecha_desde: fecha_desde || null,
                fecha_hasta: fecha_hasta || null,
                buscar: buscar || null
            },
            req.camaras
        );

        res.status(200).json(recepciones);
    } catch (error) {
        console.error("Error al obtener recepciones:", error);
        res.status(500).json({ error: "Error al obtener las recepciones" });
    }
};

// GET /api/preenfrio/recepciones/:id
const getRecepcionById = async (req, res) => {
    try {
        const { id } = req.params;

        const recepcion = await recepcionesModel.getRecepcionById(id);

        if (!recepcion) {
            return res.status(404).json({ error: "Recepción no encontrada" });
        }

        // Alcance después de traerla: distingue "no existe" de "no es tuya"
        if (Array.isArray(req.camaras)) {
            if (
                recepcion.id_camara === null ||
                !req.camaras.includes(Number(recepcion.id_camara))
            ) {
                return res.status(403).json({
                    error: "No tienes acceso a esa recepción"
                });
            }
        }

        // Se adjunta lo que generaron los triggers: cuánto entró y cuánto
        // quedó esperando. Es la respuesta a "¿por qué mi fruta no está
        // dentro de la cámara?".
        const ocupaciones = await recepcionesModel.getOcupacionesGeneradas(id);

        res.status(200).json({ ...recepcion, ocupaciones });
    } catch (error) {
        console.error("Error al obtener recepcion:", error);
        res.status(500).json({ error: "Error al obtener la recepción" });
    }
};

// GET /api/preenfrio/recepciones/esperadas?semana=39
// Lo que el preenfrío espera recibir. Es la pantalla principal del andén.
//   ?todas=1 incluye las líneas ya confirmadas como completas
const getEsperadas = async (req, res) => {
    try {
        const { semana, id_camara, todas } = req.query;

        const esperadas = await recepcionesModel.getEsperadas(
            {
                semana: semana ? Number(semana) : null,
                id_camara: id_camara ? Number(id_camara) : null,
                // Por defecto solo lo que falta confirmar: es lo que
                // necesita el andén.
                solo_pendientes: todas !== "1" && todas !== "true"
            },
            req.camaras
        );

        res.status(200).json(esperadas);
    } catch (error) {
        console.error("Error al obtener las esperadas:", error);
        res.status(500).json({ error: "Error al obtener lo esperado" });
    }
};

// GET /api/preenfrio/recepciones/disponibilidad/:id_camara
// Cuánto cabe ahora mismo. El frontend la consulta al abrir el modal de
// recepción, para avisar de antemano si algo va a quedar en cola.
const getDisponibilidad = async (req, res) => {
    try {
        const { id_camara } = req.params;

        if (!id_camara || isNaN(Number(id_camara))) {
            return res.status(400).json({
                error: "El id de cámara debe ser un número válido"
            });
        }

        if (
            Array.isArray(req.camaras) &&
            !req.camaras.includes(Number(id_camara))
        ) {
            return res.status(403).json({
                error: "No tienes acceso a esa cámara"
            });
        }

        const disponibilidad = await recepcionesModel.getDisponibilidad(id_camara);

        if (!disponibilidad) {
            return res.status(404).json({ error: "Cámara no encontrada" });
        }

        res.status(200).json(disponibilidad);
    } catch (error) {
        console.error("Error al consultar la disponibilidad:", error);
        res.status(500).json({ error: "Error al consultar la disponibilidad" });
    }
};

// ----------------------------------------------------------------------------
// POST /api/preenfrio/recepciones
// ----------------------------------------------------------------------------
// El INSERT dispara dos triggers. Aquí se valida antes y se informa después.
const createRecepcion = async (req, res) => {
    try {
        const { id_produccion, id_camara, tarimas_recibidas } = req.body;

        // ---- La producción existe y se puede recibir ----
        const produccion = await produccionModel.getProduccionById(id_produccion);

        if (!produccion) {
            return res.status(409).json({
                error: "La producción indicada no existe"
            });
        }

        if (produccion.estado === 0) {
            return res.status(409).json({
                error: `La producción ${produccion.codigo_lote} está cancelada: no se puede recibir fruta contra ella`
            });
        }

        // ---- Cámara destino ----
        // Si no se indicó, se hereda la planeada. Es lo normal: el andén
        // solo manda cámara cuando desvía el camión a otra.
        const camaraDestino = id_camara !== null ? id_camara : produccion.id_camara;

        // Alcance sobre la cámara DESTINO.
        // validarCamaraEnAlcance solo revisa el body; si la cámara se
        // heredó de la producción hay que validarla aquí.
        if (Array.isArray(req.camaras) && camaraDestino !== null) {
            if (!req.camaras.includes(Number(camaraDestino))) {
                return res.status(403).json({
                    error: "No tienes acceso a la cámara destino de esa producción"
                });
            }
        }

        // Producción sin cámara y sin cámara en el body: es CEDA directo.
        // Se permite registrar la recepción (queda el dato de que llegó),
        // pero no generará ocupación alguna.
        let avisoCamara = null;

        if (camaraDestino !== null) {
            const camara = await camarasModel.getCamaraById(camaraDestino);

            if (!camara) {
                return res.status(409).json({ error: "La cámara indicada no existe" });
            }

            if (camara.estado === 0) {
                return res.status(409).json({
                    error: `La cámara "${camara.nombre_camara}" está fuera de servicio`
                });
            }

            const disponibilidad = await recepcionesModel.getDisponibilidad(camaraDestino);

            // Mantenimiento activo: fn_tarimas_disponibles devuelve 0, así
            // que TODO se iría a la cola. Se bloquea porque casi siempre es
            // un error: el operador no sabía que la cámara estaba parada.
            if (disponibilidad.en_mantenimiento) {
                return res.status(409).json({
                    error: `La cámara "${camara.nombre_camara}" está en mantenimiento: toda la fruta quedaría en cola. Libérala o elige otra cámara.`
                });
            }

            // Desvío respecto al plan: se permite (el supervisor ve el
            // patio) pero se deja constancia en la respuesta.
            if (
                produccion.id_camara !== null &&
                Number(produccion.id_camara) !== Number(camaraDestino)
            ) {
                avisoCamara = `La producción estaba planeada para "${produccion.nombre_camara}" y se recibió en "${camara.nombre_camara}".`;
            }
        }

        // ---- Sobre-recepción ----
        // No se bloquea: en campo a veces llega más de lo planeado y hay
        // que registrarlo. Pero se avisa, porque suele ser error de captura
        // o fruta de otro proceso mezclada.
        //
        // Las tarimas planeadas viven en produccion.estiba_pallets. Antes se
        // leía un alias inexistente y el aviso nunca aparecía.
        const yaRecibidas = Number(produccion.tarimas_recibidas) || 0;
        const planeadas = Number(produccion.estiba_pallets) || 0;
        const totalTrasEsta = yaRecibidas + Number(tarimas_recibidas);

        let avisoExceso = null;
        if (planeadas > 0 && totalTrasEsta > planeadas) {
            avisoExceso = `Con esta recepción se acumulan ${totalTrasEsta} tarimas contra ${planeadas} planeadas. Verifica que no se haya mezclado fruta de otro proceso.`;
        }

        // ---- INSERT ----
        // El id_usuario sale del token, nunca del body: es quien firma la
        // recepción y no debe poder suplantarse.
        const nueva = await recepcionesModel.createRecepcion({
            ...req.body,
            id_camara: camaraDestino,
            id_usuario: req.id_usuario
        });

        // ---- Qué hicieron los triggers ----
        const completa = await recepcionesModel.getRecepcionById(nueva.id_recepcion);
        const ocupaciones = await recepcionesModel.getOcupacionesGeneradas(
            nueva.id_recepcion
        );

        const enCola = ocupaciones.find((o) => o.tipo_ocupacion === 3);
        const tarimasEnCola = Number(enCola?.cantidad_tarimas ?? 0);

        // Cuánto entró a la cámara.
        //
        // Antes se leía de la ocupación tipo 1, pero esa fila es COMPARTIDA:
        // la crea la primera recepción de la cámara y las siguientes solo le
        // suman. Como getOcupacionesGeneradas filtra por id_recepcion, a
        // partir de la segunda recepción no la encontraba y el mensaje
        // decía "Entraron 0 tarimas".
        //
        // Desde la v2.5 el trigger escribe de vuelta tarimas_ingresadas, que
        // es el dato exacto. Si la migración todavía no se corrió, se deduce:
        // lo que no quedó en la cola de ESTA recepción, entró.
        const entraron =
            completa.tarimas_ingresadas ??
            Math.max(Number(completa.tarimas_recibidas) - tarimasEnCola, 0);

        let resultado;
        if (camaraDestino === null) {
            resultado = "Recepción registrada. Esta producción no pasa por preenfrío (CEDA directo): no ocupa cámara.";
        } else if (tarimasEnCola > 0) {
            resultado = `Entraron ${entraron} tarimas a "${completa.nombre_camara}" y ${tarimasEnCola} quedaron EN COLA esperando espacio.`;
        } else {
            resultado = `Entraron ${entraron} tarimas completas a "${completa.nombre_camara}".`;
        }

        res.status(201).json({
            mensaje: "Recepción registrada correctamente",
            resultado,
            recepcion: completa,
            ocupaciones,
            avisos: [avisoCamara, avisoExceso].filter(Boolean)
        });
    } catch (error) {
        console.error("Error al crear recepcion:", error);

        // Rechazos de los triggers (por ejemplo, línea ya confirmada)
        if (error.code === "P0001") {
            return res.status(409).json({ error: error.message });
        }

        if (error.code === "23503") {
            return res.status(409).json({
                error: "La producción o la cámara indicadas no existen"
            });
        }

        res.status(500).json({
            error: "Error al registrar la recepción" +
                (error.message ? `: ${error.message}` : "")
        });
    }
};

// ----------------------------------------------------------------------------
// PUT /api/preenfrio/recepciones/:id
// ----------------------------------------------------------------------------
// Solo temperatura y observaciones.
//
// Las cantidades NO se editan: el trigger de reversa (v2.5) reacciona al
// cambio de ESTADO, no a un cambio de cantidades. Un UPDATE de
// tarimas_recibidas movería el número en la tabla sin tocar la ocupación.
//
// Para corregir un número hay que cancelar y volver a capturar — y eso sí
// devuelve la capacidad.
const updateRecepcion = async (req, res) => {
    try {
        const { id } = req.params;

        const existente = await recepcionesModel.getRecepcionById(id);

        if (!existente) {
            return res.status(404).json({ error: "Recepción no encontrada" });
        }

        if (Array.isArray(req.camaras)) {
            if (
                existente.id_camara === null ||
                !req.camaras.includes(Number(existente.id_camara))
            ) {
                return res.status(403).json({
                    error: "No tienes acceso a esa recepción"
                });
            }
        }

        if (existente.estado === 0) {
            return res.status(409).json({
                error: "La recepción está cancelada"
            });
        }

        await recepcionesModel.updateRecepcion(id, req.body);
        const completa = await recepcionesModel.getRecepcionById(id);

        res.status(200).json({
            mensaje: "Recepción actualizada. Solo se modifican temperatura y observaciones: para corregir cantidades, cancela y vuelve a capturar.",
            recepcion: completa
        });
    } catch (error) {
        console.error("Error al actualizar recepcion:", error);
        res.status(500).json({ error: "Error al actualizar la recepción" });
    }
};

// ----------------------------------------------------------------------------
// DELETE /api/preenfrio/recepciones/:id
// ----------------------------------------------------------------------------
// Cancelación (estado = 0). Dispara DOS triggers:
//
//   trg_actualizar_estado_produccion  recalcula el estado de la producción
//                                     (solo suma las recepciones activas)
//
//   trg_revertir_recepcion  (v2.5)    descuenta de la cámara lo que esta
//                                     recepción metió y cierra su fila de
//                                     cola
//
// Si la línea ya se confirmó como completa, trg_proteger_linea_cerrada lo
// rechaza (409): hay que reabrirla primero.
//
// Lo que se compara para saber cuánto se liberó es tarimas_ocupadas, no
// tarimas_disponibles: la segunda nunca baja de 0 y vale 0 en
// mantenimiento, así que daba cifras falsas.
const cancelarRecepcion = async (req, res) => {
    try {
        const { id } = req.params;

        const existente = await recepcionesModel.getRecepcionById(id);

        if (!existente) {
            return res.status(404).json({ error: "Recepción no encontrada" });
        }

        if (Array.isArray(req.camaras)) {
            if (
                existente.id_camara === null ||
                !req.camaras.includes(Number(existente.id_camara))
            ) {
                return res.status(403).json({
                    error: "No tienes acceso a esa recepción"
                });
            }
        }

        if (existente.estado === 0) {
            return res.status(409).json({
                error: "La recepción ya está cancelada"
            });
        }

        // Foto ANTES de cancelar: es contra esto que se compara para saber
        // cuánto pudo devolver realmente el trigger.
        const antes = existente.id_camara
            ? await recepcionesModel.getDisponibilidad(existente.id_camara)
            : null;

        const recepcion = await recepcionesModel.cancelarRecepcion(id);

        // ---- Qué liberó el trigger ----
        const despues = existente.id_camara
            ? await recepcionesModel.getDisponibilidad(existente.id_camara)
            : null;

        const esperaba = Number(existente.tarimas_ingresadas ?? 0);
        const liberadas =
            antes && despues
                ? Number(antes.tarimas_ocupadas) - Number(despues.tarimas_ocupadas)
                : 0;

        const avisos = [];

        // El caso que sigue necesitando advertencia: la fruta ya no estaba
        // toda en la cámara.
        if (existente.id_camara && liberadas < esperaba) {
            avisos.push(
                `⚠️ Esta recepción metió ${esperaba} tarima(s) pero solo se liberaron ${liberadas}: el resto ya se había movido a conservación o despachado. Revisa el inventario de "${existente.nombre_camara}".`
            );
        }

        let resultado;
        if (!existente.id_camara) {
            resultado = "Recepción cancelada. No ocupaba cámara (CEDA directo).";
        } else if (liberadas > 0) {
            resultado = `Se liberaron ${liberadas} tarima(s) en "${existente.nombre_camara}".`;
        } else if (esperaba === 0) {
            resultado = "Recepción cancelada. No había fruta dentro de la cámara que liberar.";
        } else {
            resultado = "Recepción cancelada, pero la cámara no cambió: esa fruta ya no estaba ahí.";
        }

        res.status(200).json({
            mensaje: "Recepción cancelada. El estado de la producción se recalculó.",
            resultado,
            recepcion,
            capacidad: despues
                ? {
                      camara: existente.nombre_camara,
                      ocupadas_antes: Number(antes.tarimas_ocupadas),
                      ocupadas_despues: Number(despues.tarimas_ocupadas),
                      liberadas,
                      disponibles: Number(despues.tarimas_disponibles)
                  }
                : null,
            avisos
        });
    } catch (error) {
        console.error("Error al cancelar la recepcion:", error);

        if (error.code === "P0001") {
            return res.status(409).json({ error: error.message });
        }

        res.status(500).json({ error: "Error al cancelar la recepción" });
    }
};

// ----------------------------------------------------------------------------
// PATCH /api/preenfrio/recepciones/:id/reactivar
// ----------------------------------------------------------------------------
// v2.5: trg_revertir_recepcion también cubre el camino de vuelta (0 → 1) y
// regenera la ocupación.
//
// ⚠️ Con una diferencia que SÍ hay que advertir: al reactivar, la fruta que
// originalmente quedó EN COLA se suma directo a la cámara. El trigger no
// puede reconstruir la fila de cola porque ya no se sabe si sigue habiendo
// espacio ni cuál era su lugar en el orden.
//
// En la práctica significa que una cámara puede quedar sobreocupada tras
// reactivar una recepción que había desbordado.
const reactivarRecepcion = async (req, res) => {
    try {
        const { id } = req.params;

        const existente = await recepcionesModel.getRecepcionById(id);

        if (!existente) {
            return res.status(404).json({ error: "Recepción no encontrada" });
        }

        if (Array.isArray(req.camaras)) {
            if (
                existente.id_camara === null ||
                !req.camaras.includes(Number(existente.id_camara))
            ) {
                return res.status(403).json({
                    error: "No tienes acceso a esa recepción"
                });
            }
        }

        if (existente.estado !== 0) {
            return res.status(409).json({
                error: "La recepción no está cancelada"
            });
        }

        const antes = existente.id_camara
            ? await recepcionesModel.getDisponibilidad(existente.id_camara)
            : null;

        const recepcion = await recepcionesModel.reactivarRecepcion(id);

        const despues = existente.id_camara
            ? await recepcionesModel.getDisponibilidad(existente.id_camara)
            : null;

        const avisos = [];

        // Había desbordado: lo que estaba en cola ahora entra a la cámara
        if (Number(existente.tarimas_en_cola) > 0) {
            avisos.push(
                `Esta recepción tenía ${existente.tarimas_en_cola} tarima(s) en cola. Al reactivar, todo se suma a la cámara: la fila de espera no se reconstruye porque ya no se conoce su lugar en el orden.`
            );
        }

        // La cámara quedó sobreocupada.
        // Se compara ocupadas contra capacidad: tarimas_disponibles nunca
        // baja de 0, así que con la versión anterior este aviso no salía.
        if (
            despues &&
            Number(despues.tarimas_ocupadas) > Number(despues.capacidad_max_tarimas)
        ) {
            avisos.push(
                `⚠️ "${existente.nombre_camara}" quedó sobreocupada: ${despues.tarimas_ocupadas} tarimas contra una capacidad de ${despues.capacidad_max_tarimas}. Mueve fruta a conservación o despáchala.`
            );
        }

        res.status(200).json({
            mensaje: "Recepción reactivada. El estado de la producción se recalculó.",
            resultado: existente.id_camara
                ? `Se ocuparon de nuevo ${existente.tarimas_ingresadas ?? 0} tarima(s) en "${existente.nombre_camara}".`
                : "Recepción reactivada. No ocupaba cámara (CEDA directo).",
            recepcion,
            capacidad: despues
                ? {
                      camara: existente.nombre_camara,
                      ocupadas_antes: Number(antes.tarimas_ocupadas),
                      ocupadas_despues: Number(despues.tarimas_ocupadas),
                      capacidad: Number(despues.capacidad_max_tarimas)
                  }
                : null,
            avisos
        });
    } catch (error) {
        console.error("Error al reactivar la recepcion:", error);

        // La BD actual rechaza reactivar (fn_revertir_recepcion): se
        // devuelve su mensaje en vez de un 500.
        if (error.code === "P0001") {
            return res.status(409).json({ error: error.message });
        }

        res.status(500).json({ error: "Error al reactivar la recepción" });
    }
};

// ============================================================================
// RECEPCIÓN POR LOTE · confirmación y alertas
// ============================================================================
// El operativo recibe un camión: captura por línea (lote + SKU) lo que bajó
// y marca cada línea como:
//
//   parcial    llega más después: solo se registra la recepción
//   completa   ya no llega más: se compara contra el plan
//   no_llego   hoy no llegó nada: alerta, la línea sigue abierta
//
// Todo va en UNA transacción: o entran todas las líneas o ninguna. Las
// recepciones se insertan igual que en el alta individual, así que los
// triggers de inventario reparten entre cámara y cola como siempre.
//
// La diferencia contra el plan NO la calcula este controller: la calcula
// trg_cierre_recepcion con las recepciones reales. Sin tolerancia: una caja
// de más o de menos ya es alerta.
// ============================================================================

const ERRORES_NEGOCIO = ["P0001", "23514"];

/** Errores de la BD con mensaje útil. Devuelve true si ya respondió. */
const responderErrorBD = (res, error) => {
    if (ERRORES_NEGOCIO.includes(error.code)) {
        res.status(409).json({ error: error.message });
        return true;
    }
    if (error.code === "23505") {
        res.status(409).json({
            error: "Otra persona confirmó esa línea al mismo tiempo. Actualiza la pantalla."
        });
        return true;
    }
    if (error.code === "23503") {
        res.status(409).json({ error: "La producción o la cámara indicadas no existen" });
        return true;
    }
    return false;
};

const etiquetaLinea = (f) => `${f.codigo_lote ?? `Línea ${f.id_produccion}`} · ${f.codigo_sku}`;

// POST /api/preenfrio/recepciones/lote
const recibirLote = async (req, res) => {
    const {
        fecha_recepcion,
        hora_recepcion,
        id_camara,
        temperatura,
        observaciones,
        lineas
    } = req.body;

    // ---- Evidencia: 4 fotos, antes de tocar la BD ----
    const evidencias = await evidenciasOError(req, res, GRUPOS.PLANEADO);
    if (!evidencias) return;

    const client = await db.connect();

    try {
        await client.query("BEGIN");

        const filas = await recepcionesModel.getLineasParaRecibir(
            client,
            lineas.map((l) => l.id_produccion)
        );
        const porId = new Map(filas.map((f) => [Number(f.id_produccion), f]));

        // ---- Validar todas las líneas antes de insertar nada ----
        const problemas = [];
        let sinAcceso = false;

        for (const l of lineas) {
            const f = porId.get(l.id_produccion);
            if (!f) {
                problemas.push(`La línea ${l.id_produccion} no existe`);
                continue;
            }
            const nombre = etiquetaLinea(f);
            const destino = id_camara ?? f.id_camara;

            if (Number(f.estado) === 0) problemas.push(`${nombre} está cancelada`);
            else if (f.id_cierre_vigente)
                problemas.push(`${nombre} ya se confirmó como completa: el coordinador debe reabrirla`);
            else if (destino === null)
                problemas.push(`${nombre} no tiene preenfrío asignado: el coordinador debe asignarlo antes de recibir`);
            else if (Array.isArray(req.camaras) && !req.camaras.includes(Number(destino))) sinAcceso = true;

            if (
                l.cierre === "completa" &&
                Number(f.cajas_recibidas) + Number(f.tarimas_recibidas) + l.cajas + l.tarimas === 0
            ) {
                problemas.push(`${nombre}: no se ha recibido nada. Si no llegó, márcala como "No llegó"`);
            }
        }

        if (sinAcceso) {
            await client.query("ROLLBACK");
            return res.status(403).json({ error: "No tienes acceso a la cámara destino de alguna de las líneas" });
        }

        // ---- Cámaras que van a recibir fruta ----
        const camarasConFruta = new Set(
            lineas
                .filter((l) => l.cajas > 0 || l.tarimas > 0)
                .map((l) => id_camara ?? porId.get(l.id_produccion)?.id_camara)
                .filter((c) => c !== null && c !== undefined)
                .map(Number)
        );

        for (const idCam of camarasConFruta) {
            const disp = await recepcionesModel.getDisponibilidad(idCam, client);
            if (!disp) problemas.push("La cámara indicada no existe");
            else if (Number(disp.estado) !== 1)
                problemas.push(`La cámara "${disp.nombre_camara}" está fuera de servicio`);
            else if (disp.en_mantenimiento)
                problemas.push(
                    `La cámara "${disp.nombre_camara}" está en mantenimiento: toda la fruta quedaría en cola. Libérala o elige otra cámara.`
                );
        }

        if (problemas.length) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                error: `No se registró nada: ${problemas.slice(0, 6).join("; ")}`,
                problemas
            });
        }

        // ---- 1) Recepciones (disparan los triggers de inventario) ----
        const insertadas = [];
        for (const l of lineas) {
            if (l.cajas === 0 && l.tarimas === 0) continue;
            const f = porId.get(l.id_produccion);
            const r = await recepcionesModel.createRecepcion(
                {
                    id_produccion: l.id_produccion,
                    id_camara: id_camara ?? f.id_camara,
                    fecha_recepcion,
                    hora_recepcion,
                    cajas_recibidas: l.cajas,
                    tarimas_recibidas: l.tarimas,
                    tarimas_ingresadas: null,
                    cajas_ingresadas: null,
                    temperatura,
                    id_usuario: req.id_usuario,
                    observaciones: l.observaciones ?? observaciones
                },
                client
            );
            insertadas.push(r.id_recepcion);
        }

        // ---- 2) Confirmaciones ----
        const cierres = new Map();
        for (const l of lineas) {
            const f = porId.get(l.id_produccion);
            const datos = {
                id_produccion: l.id_produccion,
                fecha_cierre: fecha_recepcion,
                id_camara: id_camara ?? f.id_camara,
                observaciones: l.observaciones ?? observaciones,
                id_usuario: req.id_usuario
            };
            if (l.cierre === "completa") {
                cierres.set(l.id_produccion, await recepcionesModel.confirmarCompleta(client, datos));
            } else if (l.cierre === "no_llego") {
                const nl = await recepcionesModel.marcarNoLlego(client, datos);
                cierres.set(l.id_produccion, nl ?? { tipo_cierre: 2, alerta_estado: 1, repetido: true });
            }
        }

        // ---- 3) Evidencia (misma transacción) ----
        await registrarEvidenciasRecepcion(client, evidencias, {
            ids_produccion: lineas.map((l) => l.id_produccion),
            ids_recepcion: insertadas,
            id_camara: id_camara ?? porId.get(lineas[0].id_produccion)?.id_camara ?? null,
            id_usuario: req.id_usuario
        });

        // ---- 4) Qué hicieron los triggers ----
        const resultado = await recepcionesModel.getResultadoRecepciones(client, insertadas);
        const recepPorLinea = new Map(resultado.map((r) => [Number(r.id_produccion), r]));

        await client.query("COMMIT");

        // ---- Respuesta ----
        const avisos = [];
        let alertas = 0;

        const detalle = lineas.map((l) => {
            const f = porId.get(l.id_produccion);
            const r = recepPorLinea.get(l.id_produccion);
            const c = cierres.get(l.id_produccion);
            const totalCajas = Number(f.cajas_recibidas) + l.cajas;
            const totalTarimas = Number(f.tarimas_recibidas) + l.tarimas;

            if (c && Number(c.alerta_estado) === 1 && !c.repetido) alertas += 1;
            if (r && Number(r.tarimas_en_cola) > 0) {
                avisos.push(
                    `${etiquetaLinea(f)}: ${r.tarimas_en_cola} tarima(s) quedaron EN COLA esperando espacio en "${r.nombre_camara}".`
                );
            }
            if (id_camara !== null && f.id_camara !== null && Number(f.id_camara) !== Number(id_camara) && r) {
                avisos.push(
                    `${etiquetaLinea(f)} estaba planeada para "${f.nombre_camara}" y se recibió en otra cámara.`
                );
            }

            return {
                id_produccion: l.id_produccion,
                codigo_lote: f.codigo_lote,
                codigo_sku: f.codigo_sku,
                cierre: l.cierre,
                recibido_ahora: { cajas: l.cajas, tarimas: l.tarimas },
                entraron: r ? Number(r.tarimas_ingresadas) : 0,
                en_cola: r ? Number(r.tarimas_en_cola) : 0,
                total: { cajas: totalCajas, tarimas: totalTarimas },
                plan: { cajas: Number(f.cajas_planeadas), tarimas: Number(f.tarimas_planeadas) },
                diferencia:
                    l.cierre === "completa" && c
                        ? { cajas: Number(c.diferencia_cajas), tarimas: Number(c.diferencia_tarimas) }
                        : null,
                alerta: Boolean(c && Number(c.alerta_estado) === 1)
            };
        });

        const completas = lineas.filter((l) => l.cierre === "completa").length;
        const noLlego = lineas.filter((l) => l.cierre === "no_llego").length;

        const partes = [];
        if (insertadas.length) partes.push(`${insertadas.length} recepción(es) registrada(s)`);
        if (completas) partes.push(`${completas} línea(s) confirmada(s) como completa(s)`);
        if (noLlego) partes.push(`${noLlego} marcada(s) como "no llegó"`);

        res.status(201).json({
            mensaje: partes.join(", ") || "Sin cambios",
            alertas,
            avisos,
            lineas: detalle
        });
    } catch (error) {
        await client.query("ROLLBACK");
        if (error instanceof ErrorEvidencia) return res.status(error.status).json({ error: error.message });
        console.error("Error al recibir el lote:", error);
        if (responderErrorBD(res, error)) return;
        res.status(500).json({ error: "Error al registrar la recepción. No se guardó nada." });
    } finally {
        client.release();
    }
};

// GET /api/preenfrio/recepciones/alertas?estado=1
const getAlertas = async (req, res) => {
    try {
        const { estado } = req.query;
        const alertas = await recepcionesModel.getAlertas(
            { estado: estado === "1" || estado === "2" ? Number(estado) : null },
            req.camaras
        );
        res.status(200).json(alertas);
    } catch (error) {
        console.error("Error al obtener alertas:", error);
        res.status(500).json({ error: "Error al obtener las alertas de recepción" });
    }
};

// GET /api/preenfrio/recepciones/alertas/resumen
const getResumenAlertas = async (req, res) => {
    try {
        res.status(200).json(await recepcionesModel.getResumenAlertas(req.camaras));
    } catch (error) {
        console.error("Error al obtener el resumen de alertas:", error);
        res.status(500).json({ error: "Error al obtener el resumen de alertas" });
    }
};

/** Alcance del coordinador sobre una alerta (req.camaras suele ser null). */
const fueraDeAlcance = (req, cierre) =>
    Array.isArray(req.camaras) &&
    (cierre.id_camara_alerta === null || !req.camaras.includes(Number(cierre.id_camara_alerta)));

// PATCH /api/preenfrio/recepciones/alertas/:id/atender
const atenderAlerta = async (req, res) => {
    try {
        const { id } = req.params;
        const cierre = await recepcionesModel.getCierreById(id);

        if (!cierre || Number(cierre.alerta_estado) === 0) {
            return res.status(404).json({ error: "Alerta no encontrada" });
        }
        if (fueraDeAlcance(req, cierre)) {
            return res.status(403).json({ error: "No tienes acceso a esa alerta" });
        }
        if (Number(cierre.alerta_estado) === 2) {
            return res.status(409).json({ error: "La alerta ya estaba atendida" });
        }

        const atendida = await recepcionesModel.atenderAlerta(id, {
            comentario: req.body.comentario,
            id_usuario: req.id_usuario
        });
        if (!atendida) {
            return res.status(409).json({ error: "Otra persona atendió la alerta al mismo tiempo" });
        }

        res.status(200).json({
            mensaje: `Alerta del lote ${cierre.codigo_lote} atendida`,
            alerta: await recepcionesModel.getCierreById(id)
        });
    } catch (error) {
        console.error("Error al atender la alerta:", error);
        res.status(500).json({ error: "Error al atender la alerta" });
    }
};

// PATCH /api/preenfrio/recepciones/cierres/:id/reabrir
// La línea vuelve a aceptar recepciones. Si su alerta seguía pendiente se
// da por atendida con el motivo.
const reabrirCierre = async (req, res) => {
    try {
        const { id } = req.params;
        const cierre = await recepcionesModel.getCierreById(id);

        if (!cierre) {
            return res.status(404).json({ error: "Confirmación no encontrada" });
        }
        if (fueraDeAlcance(req, cierre)) {
            return res.status(403).json({ error: "No tienes acceso a esa línea" });
        }
        if (Number(cierre.tipo_cierre) !== 1 || !cierre.vigente) {
            return res.status(409).json({ error: "Esa línea no está confirmada como completa" });
        }

        const reabierta = await recepcionesModel.reabrirCierre(id, {
            motivo: req.body.motivo,
            id_usuario: req.id_usuario
        });
        if (!reabierta) {
            return res.status(409).json({ error: "La línea ya se había reabierto" });
        }

        res.status(200).json({
            mensaje: `Línea ${cierre.codigo_lote} · ${cierre.codigo_sku} reabierta: ya puede recibir fruta y volver a confirmarse.`
        });
    } catch (error) {
        console.error("Error al reabrir la línea:", error);
        res.status(500).json({ error: "Error al reabrir la línea" });
    }
};

// ============================================================================
// RECEPCIÓN NO PLANEADA · supervisor+
// ============================================================================
// Fruta que llegó y no estaba en la planeación: otra calidad (SKU) o más
// cajas de la misma. Cada renglón crea una línea nueva de producción
// (origen = 2) colgada de la línea planeada, con la misma finca, productor,
// semana, empaque y cámara; el CEDIS lo eligen en el momento. Luego se
// registra su recepción (los triggers reparten entre cámara y cola) y se
// confirma completa (plan = recibido: no genera diferencia).
// El motivo es obligatorio y queda en comentarios de la producción y en la
// observación de la recepción.
// ============================================================================

// GET /api/preenfrio/recepciones/no-planeada/catalogos/:id
const getCatalogosNoPlaneada = async (req, res) => {
    try {
        const r = await recepcionesModel.getCatalogosNoPlaneada(Number(req.params.id));
        if (!r.skus.length) return res.status(404).json({ error: "Línea no encontrada" });
        res.status(200).json(r);
    } catch (error) {
        console.error("Error al obtener catálogos de recepción no planeada:", error);
        res.status(500).json({ error: "Error al obtener los catálogos" });
    }
};

// POST /api/preenfrio/recepciones/no-planeada
const recibirNoPlaneado = async (req, res) => {
    const { id_produccion_origen, fecha_recepcion, hora_recepcion, id_camara, temperatura, motivo, lineas } = req.body;

    // ---- Evidencia: 4 fotos MÁS de lo no planeado ----
    const evidencias = await evidenciasOError(req, res, GRUPOS.NO_PLANEADO);
    if (!evidencias) return;

    const client = await db.connect();
    try {
        await client.query("BEGIN");

        const origen = await recepcionesModel.getOrigenNoPlaneada(client, id_produccion_origen);
        if (!origen) {
            await client.query("ROLLBACK");
            return res.status(404).json({ error: "La línea planeada no existe" });
        }
        if (Number(origen.estado) === 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: `La línea ${origen.codigo_lote ?? ""} está cancelada` });
        }

        const destino = id_camara ?? origen.id_camara;
        if (destino === null || destino === undefined) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: "La línea no tiene preenfrío asignado: no se puede recibir" });
        }
        if (Array.isArray(req.camaras) && !req.camaras.includes(Number(destino))) {
            await client.query("ROLLBACK");
            return res.status(403).json({ error: "No tienes acceso a la cámara destino" });
        }

        const disp = await recepcionesModel.getDisponibilidad(destino, client);
        const problemas = [];
        if (!disp) problemas.push("La cámara indicada no existe");
        else if (Number(disp.estado) !== 1) problemas.push(`La cámara "${disp.nombre_camara}" está fuera de servicio`);
        else if (disp.en_mantenimiento)
            problemas.push(`La cámara "${disp.nombre_camara}" está en mantenimiento: toda la fruta quedaría en cola`);

        const idsSku = [...new Set(lineas.map((l) => l.id_sku))];
        const skus = await recepcionesModel.getSkusActivos(client, idsSku);
        if (skus.length !== idsSku.length) problemas.push("Algún SKU no existe o está dado de baja");
        const idsCc = [...new Set(lineas.map((l) => l.id_cc))];
        const ccs = await recepcionesModel.getCedisActivos(client, idsCc);
        if (ccs.length !== idsCc.length) problemas.push("Algún CEDIS no existe o está dado de baja");

        if (problemas.length) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: `No se registró nada: ${problemas.join("; ")}` });
        }

        const codigoSku = new Map(skus.map((s) => [Number(s.id_sku), s.codigo_sku]));
        const nota = `NO PLANEADA (de ${origen.codigo_lote ?? `línea ${origen.id_produccion}`} · ${origen.codigo_sku}): ${motivo}`.slice(0, 250);

        const creadas = [];
        const insertadas = [];
        for (const l of lineas) {
            const nueva = await recepcionesModel.crearProduccionNoPlaneada(client, {
                semana: origen.semana,
                id_finca: origen.id_finca,
                id_productor: origen.id_productor,
                fecha_empaque: origen.fecha_empaque,
                transito: origen.transito,
                fecha_entrega: origen.fecha_entrega,
                id_cc: l.id_cc,
                id_sku: l.id_sku,
                cajas: l.cajas,
                tarimas: l.tarimas,
                comentarios: nota,
                id_camara: origen.id_camara ?? destino,
                codigo_lote: l.codigo_lote,
                id_produccion_origen: origen.id_produccion
            });
            const r = await recepcionesModel.createRecepcion(
                {
                    id_produccion: nueva.id_produccion,
                    id_camara: destino,
                    fecha_recepcion,
                    hora_recepcion,
                    cajas_recibidas: l.cajas,
                    tarimas_recibidas: l.tarimas,
                    tarimas_ingresadas: null,
                    cajas_ingresadas: null,
                    temperatura,
                    id_usuario: req.id_usuario,
                    observaciones: nota
                },
                client
            );
            await recepcionesModel.confirmarCompleta(client, {
                id_produccion: nueva.id_produccion,
                fecha_cierre: fecha_recepcion,
                id_camara: destino,
                observaciones: nota,
                id_usuario: req.id_usuario
            });
            insertadas.push(r.id_recepcion);
            creadas.push({ ...nueva, codigo_sku: codigoSku.get(l.id_sku), cajas: l.cajas, tarimas: l.tarimas });
        }

        // ---- Evidencia de lo no planeado (misma transacción) ----
        await registrarEvidenciasRecepcion(client, evidencias, {
            ids_produccion: [Number(origen.id_produccion), ...creadas.map((x) => Number(x.id_produccion))],
            ids_recepcion: insertadas,
            id_camara: destino,
            id_usuario: req.id_usuario
        });

        const resultado = await recepcionesModel.getResultadoRecepciones(client, insertadas);
        await client.query("COMMIT");

        const avisos = resultado
            .filter((r) => Number(r.tarimas_en_cola) > 0)
            .map((r) => {
                const c = creadas.find((x) => Number(x.id_produccion) === Number(r.id_produccion));
                return `${c?.codigo_lote ?? ""} · ${c?.codigo_sku ?? ""}: ${r.tarimas_en_cola} tarima(s) quedaron EN COLA en "${r.nombre_camara}".`;
            });
        const cajas = creadas.reduce((s, c) => s + c.cajas, 0);
        const tarimas = creadas.reduce((s, c) => s + c.tarimas, 0);

        res.status(201).json({
            mensaje: `${creadas.length} línea(s) no planeada(s) recibida(s): ${cajas} cj · ${tarimas} tar`,
            alertas: 0,
            avisos,
            lineas: creadas
        });
    } catch (error) {
        await client.query("ROLLBACK");
        if (error instanceof ErrorEvidencia) return res.status(error.status).json({ error: error.message });
        console.error("Error al recibir lo no planeado:", error);
        if (responderErrorBD(res, error)) return;
        res.status(500).json({ error: "Error al registrar lo no planeado. No se guardó nada." });
    } finally {
        client.release();
    }
};

export const recepcionesController = {
    getCatalogosNoPlaneada,
    recibirNoPlaneado,
    getRecepciones,
    getRecepcionById,
    getEsperadas,
    getDisponibilidad,
    createRecepcion,
    updateRecepcion,
    cancelarRecepcion,
    reactivarRecepcion,
    recibirLote,
    getAlertas,
    getResumenAlertas,
    atenderAlerta,
    reabrirCierre
};
