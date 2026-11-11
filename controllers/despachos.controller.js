import despachosModel from "../models/despachos.model.js";
import ocupacionesModel from "../models/ocupaciones.model.js";
import transportesModel from "../models/transportes.model.js";
import cedisModel from "../models/cedis.model.js";

// ============================================================================
// DESPACHOS (flujo por borrador: detalle, edición, inspección, cierre)
// ============================================================================
// req.camaras lo pone cargarAlcance:
//     null  -> Admin / Coordinador
//     [...] -> Supervisor / Operativo
//
// ⚠️ ESTE CONTROLLER NO TOCA ocupaciones_camaras
//   Agregar una línea dispara trg_despacho_detalle_movimiento; quitarla llama
//   a fn_quitar_linea_despacho. Una sola vía de descuento y de reversa.
//
// ⚠️ AUDITORÍA OBLIGATORIA
//   fn_auditar_inocuidad_cierre_despacho registra cada cambio de estado,
//   inocuidad o transporte y EXIGE el usuario de la sesión. Por eso alta,
//   edición, inspección, cierre y reapertura le pasan id_usuario (y el
//   motivo) al model, que los fija dentro de la transacción. El trigger ya
//   deja el registro: aquí solo se audita a mano lo que él no ve
//   (correcciones administrativas de un cerrado y detalle de reasignación).
//
// ⚠️ LA FUNCIÓN DE REVERSA DEVUELVE TEXTO, NO EXCEPCIÓN
//   fn_quitar_linea_despacho regresa 'OK: ...' o el motivo del rechazo.
//
// ⚠️ LOS TRIGGERS DE LA BD SON LA ÚLTIMA PALABRA
//   Sus excepciones (P0001) ya traen mensajes legibles: se devuelven como 409.
// ============================================================================

/** fn_quitar_linea_despacho marca el éxito con este prefijo. */
const esExito = (respuesta) => String(respuesta).startsWith("OK:");

/** Errores de la BD con mensaje útil. Devuelve true si ya respondió. */
const responderErrorBD = (res, error) => {
    if (error.code === "P0001") {
        res.status(409).json({ error: error.message });
        return true;
    }
    if (error.code === "23514") {
        res.status(409).json({
            error: "La BD rechazó el dato por una regla de integridad" + (error.constraint ? ` (${error.constraint})` : "")
        });
        return true;
    }
    return false;
};

/** Sin usuario de sesión no se puede auditar: se responde antes de intentar. */
const sinUsuario = (req, res) => {
    if (req.id_usuario) return false;
    res.status(401).json({ error: "No se pudo identificar al usuario de la sesión" });
    return true;
};

/**
 * Acceso a un despacho ya armado. Un despacho sin líneas de cámara (borrador
 * vacío o solo fruta directa) pasa siempre: no tiene cámara que comparar.
 */
const validarAlcanceDespacho = async (id_despacho, camaras) => {
    if (!Array.isArray(camaras)) return null;
    const camarasDelDespacho = await despachosModel.getCamarasDelDespacho(id_despacho);
    if (camarasDelDespacho.length === 0) return null;
    if (!camarasDelDespacho.some((c) => camaras.includes(c))) {
        return { status: 403, error: "No tienes acceso a ese despacho: su fruta salió de otras cámaras" };
    }
    return null;
};

/** El transporte tiene sus cuatro piezas y todas activas. */
const validarTransporteParaDespacho = async (id_transporte) => {
    const transporte = await transportesModel.getTransporteById(id_transporte);
    if (!transporte) {
        return { status: 409, error: "El transporte indicado no existe" };
    }
    if (Number(transporte.estado) === 0) {
        return {
            status: 409,
            error: `El transporte "${transporte.razon_social} - ${transporte.nombre_operador}" está dado de baja`
        };
    }
    if (!transporte.catalogos_completos) {
        return {
            status: 409,
            error: `El transporte #${transporte.id_transporte} no tiene línea, operador, tracto y caja de catálogo. Vincúlalo en el catálogo de transportes antes de usarlo.`
        };
    }
    if (!transporte.catalogos_activos) {
        return {
            status: 409,
            error: `Alguna pieza del transporte #${transporte.id_transporte} (línea, operador, tracto o caja) está dada de baja. Elige otro servicio.`
        };
    }
    return { transporte };
};

// GET /api/preenfrio/despachos?estado=1&buscar=texto   ?inocuidad=1|0|pendiente
const getDespachos = async (req, res) => {
    try {
        const { estado, id_cc, id_transporte, fecha_desde, fecha_hasta, buscar, inocuidad } = req.query;
        const pendiente = inocuidad === "pendiente";

        const despachos = await despachosModel.getDespachos(
            {
                estado: estado !== undefined && estado !== "" ? Number(estado) : null,
                id_cc: id_cc ? Number(id_cc) : null,
                id_transporte: id_transporte ? Number(id_transporte) : null,
                fecha_desde: fecha_desde || null,
                fecha_hasta: fecha_hasta || null,
                buscar: buscar || null,
                inocuidad: !pendiente && inocuidad !== undefined && inocuidad !== "" ? Number(inocuidad) : null,
                inocuidad_pendiente: pendiente
            },
            req.camaras
        );

        res.status(200).json(despachos);
    } catch (error) {
        console.error("Error al obtener despachos:", error);
        res.status(500).json({ error: "Error al obtener los despachos" });
    }
};

// GET /api/preenfrio/despachos/:id
// El documento con su picking, su auditoría y las líneas de otro cliente.
const getDespachoById = async (req, res) => {
    try {
        const { id } = req.params;
        const despacho = await despachosModel.getDespachoById(id);
        if (!despacho) {
            return res.status(404).json({ error: "Despacho no encontrado" });
        }

        const problema = await validarAlcanceDespacho(id, req.camaras);
        if (problema) {
            return res.status(problema.status).json({ error: problema.error });
        }

        const [detalle, auditoria, descuadres] = await Promise.all([
            despachosModel.getDetalle(id),
            despachosModel.getAuditoria(id),
            despachosModel.getLineasDeOtroCliente(id)
        ]);

        res.status(200).json({ ...despacho, detalle, auditoria, lineas_de_otro_cliente: descuadres });
    } catch (error) {
        console.error("Error al obtener el despacho:", error);
        res.status(500).json({ error: "Error al obtener el despacho" });
    }
};

// GET /api/preenfrio/despachos/clientes-disponibles
const getClientesDisponibles = async (req, res) => {
    try {
        res.status(200).json(await despachosModel.getClientesConInventario(req.camaras));
    } catch (error) {
        console.error("Error al obtener los clientes disponibles:", error);
        res.status(500).json({ error: "Error al obtener los clientes" });
    }
};

// GET /api/preenfrio/despachos/:id/disponible   ?todos=1
const getDisponible = async (req, res) => {
    try {
        const { id } = req.params;
        const { todos } = req.query;

        const despacho = await despachosModel.getDespachoById(id);
        if (!despacho) {
            return res.status(404).json({ error: "Despacho no encontrado" });
        }

        const problema = await validarAlcanceDespacho(id, req.camaras);
        if (problema) {
            return res.status(problema.status).json({ error: problema.error });
        }

        const verTodos = todos === "1" || todos === "true";
        const disponible = await despachosModel.getDisponibleParaPicking(verTodos ? null : Number(despacho.id_cc), req.camaras);

        res.status(200).json({
            despacho: {
                folio: despacho.folio_despacho,
                cliente: despacho.cliente,
                cedis: despacho.cedis,
                id_cc: despacho.id_cc
            },
            inventario: disponible.map((f) => ({
                ...f,
                es_de_otro_cliente: Number(f.id_cc) !== Number(despacho.id_cc)
            }))
        });
    } catch (error) {
        console.error("Error al obtener el inventario disponible:", error);
        res.status(500).json({ error: "Error al obtener el inventario" });
    }
};

// ----------------------------------------------------------------------------
// POST /api/preenfrio/despachos
// ----------------------------------------------------------------------------
const createDespacho = async (req, res) => {
    try {
        if (sinUsuario(req, res)) return;
        const { id_transporte, id_cc } = req.body;

        const validacion = await validarTransporteParaDespacho(id_transporte);
        if (validacion.error) {
            return res.status(validacion.status).json({ error: validacion.error });
        }

        const cliente = await cedisModel.getCedisById(id_cc);
        if (!cliente) {
            return res.status(409).json({ error: "El cliente/CEDIS indicado no existe" });
        }
        if (Number(cliente.estado) === 0) {
            return res.status(409).json({ error: `El destino "${cliente.cliente} - ${cliente.cedis}" está dado de baja` });
        }

        const nuevo = await despachosModel.createDespacho(req.body, { id_usuario: req.id_usuario });
        const completo = await despachosModel.getDespachoById(nuevo.id_despacho);

        res.status(201).json({
            mensaje: `Despacho ${completo.folio_despacho} creado en borrador`,
            despacho: completo,
            avisos: [`Inspección de inocuidad PENDIENTE para la caja ${completo.placas_caja}. Regístrala antes de cerrar el despacho.`]
        });
    } catch (error) {
        console.error("Error al crear el despacho:", error);
        if (responderErrorBD(res, error)) return;
        if (error.code === "23503") {
            return res.status(409).json({ error: "El transporte o el cliente indicados no existen" });
        }
        res.status(500).json({ error: "Error al crear el despacho" + (error.message ? `: ${error.message}` : "") });
    }
};

// ----------------------------------------------------------------------------
// PUT /api/preenfrio/despachos/:id   (y /:id/corregir para cerrados)
// ----------------------------------------------------------------------------
//   · Borrador: se puede cambiar el transporte; la BD BORRA la inspección.
//   · Cerrado:  exige motivo, no admite cambiar transporte, queda auditado.
const updateDespacho = async (req, res) => {
    try {
        if (sinUsuario(req, res)) return;
        const { id } = req.params;
        const { motivo, id_transporte } = req.body;

        const existente = await despachosModel.getDespachoById(id);
        if (!existente) {
            return res.status(404).json({ error: "Despacho no encontrado" });
        }

        const problema = await validarAlcanceDespacho(id, req.camaras);
        if (problema) {
            return res.status(problema.status).json({ error: problema.error });
        }

        const estabaCerrado = Number(existente.estado) === 2;
        const cambiaTransporte = Number(id_transporte) !== Number(existente.id_transporte);

        if (estabaCerrado && (!motivo || String(motivo).trim().length < 10)) {
            return res.status(409).json({
                error: "El despacho ya está cerrado. Para corregirlo debes indicar un motivo de al menos 10 caracteres."
            });
        }

        if (estabaCerrado && cambiaTransporte) {
            return res.status(409).json({
                error: "No se puede cambiar el transporte de un despacho cerrado. Reábrelo primero (admin) y vuelve a registrar la inspección."
            });
        }

        if (cambiaTransporte) {
            const validacion = await validarTransporteParaDespacho(id_transporte);
            if (validacion.error) {
                return res.status(validacion.status).json({ error: validacion.error });
            }
        }

        await despachosModel.updateDespacho(id, req.body, {
            id_usuario: req.id_usuario,
            motivo: motivo || (cambiaTransporte ? "Cambio de transporte" : "Edición del despacho")
        });
        const completo = await despachosModel.getDespachoById(id);

        // Corrección de un cerrado: el trigger no ve estos campos, se audita aquí
        if (estabaCerrado) {
            const campos = [
                ["Cliente", existente.id_cc, completo.id_cc],
                ["Fecha", existente.fecha_despacho, completo.fecha_despacho],
                ["Hora salida", existente.hora_salida, completo.hora_salida],
                ["Orden venta", existente.orden_venta, completo.orden_venta],
                ["Cita", existente.cita, completo.cita],
                ["Fecha cita", existente.fecha_cita, completo.fecha_cita],
                ["Temperatura", existente.temperatura_salida, completo.temperatura_salida]
            ];
            const cambios = campos
                .filter(([, antes, despues]) => String(antes) !== String(despues))
                .map(([campo, antes, despues]) => `${campo}: ${antes} → ${despues}`)
                .join("; ");

            await despachosModel.registrarAuditoria({
                id_despacho: id,
                estado_al_editar: 2,
                motivo,
                cambios: cambios || "Sin cambios detectados en los campos auditados",
                id_usuario: req.id_usuario
            });
        }

        const avisos = [];
        if (cambiaTransporte && existente.inocuidad !== null) {
            avisos.push(`Cambió el transporte: la inspección anterior se borró. Registra la inocuidad de la caja ${completo.placas_caja} antes de cerrar.`);
        }

        res.status(200).json({
            mensaje: estabaCerrado ? "Corrección registrada en la auditoría del despacho" : "Despacho actualizado",
            despacho: completo,
            avisos
        });
    } catch (error) {
        console.error("Error al actualizar el despacho:", error);
        if (responderErrorBD(res, error)) return;
        res.status(500).json({ error: "Error al actualizar el despacho" });
    }
};

// ----------------------------------------------------------------------------
// PATCH /api/preenfrio/despachos/:id/inocuidad   (solo borradores)
// ----------------------------------------------------------------------------
const registrarInocuidad = async (req, res) => {
    try {
        if (sinUsuario(req, res)) return;
        const { id } = req.params;
        const { inocuidad, inocuidad_observaciones } = req.body;

        const despacho = await despachosModel.getDespachoById(id);
        if (!despacho) {
            return res.status(404).json({ error: "Despacho no encontrado" });
        }

        const problema = await validarAlcanceDespacho(id, req.camaras);
        if (problema) {
            return res.status(problema.status).json({ error: problema.error });
        }

        if (Number(despacho.estado) === 2) {
            return res.status(409).json({
                error: `El despacho ${despacho.folio_despacho} ya está cerrado: su inspección no se modifica. Reábrelo primero si fue un error.`
            });
        }

        const transporte = await transportesModel.getTransporteById(despacho.id_transporte);
        if (!transporte || !transporte.catalogos_completos) {
            return res.status(409).json({
                error: "El transporte de este despacho no tiene sus cuatro catálogos (línea, operador, tracto y caja). Cambia el servicio antes de inspeccionar."
            });
        }

        const actualizado = await despachosModel.registrarInocuidad(id, {
            inocuidad,
            id_usuario: req.id_usuario,
            observaciones: inocuidad_observaciones
        });

        if (!actualizado) {
            return res.status(409).json({ error: "El despacho ya no está en borrador: no se registró la inspección" });
        }

        const completo = await despachosModel.getDespachoById(id);

        const avisos = [];
        if (Number(completo.tipo_unidad) === 2) {
            avisos.push("La unidad es full: la segunda caja también debe tener la inocuidad aprobada para cerrar.");
        }

        res.status(200).json({
            mensaje:
                inocuidad === 1
                    ? `Inocuidad APROBADA para la caja ${completo.placas_caja}`
                    : `Inocuidad RECHAZADA para la caja ${completo.placas_caja}: no debe cargar fruta. Cambia de unidad o vuelve a inspeccionar.`,
            despacho: completo,
            avisos
        });
    } catch (error) {
        console.error("Error al registrar la inocuidad:", error);
        if (responderErrorBD(res, error)) return;
        if (error.code === "23503") {
            return res.status(409).json({ error: "El usuario de la sesión no existe en la BD" });
        }
        res.status(500).json({ error: "Error al registrar la inspección de inocuidad" });
    }
};

// ----------------------------------------------------------------------------
// POST /api/preenfrio/despachos/:id/lineas   (picking desde cámara)
// ----------------------------------------------------------------------------
const agregarLinea = async (req, res) => {
    try {
        const { id } = req.params;
        const { id_ocupacion_origen, cantidad_tarimas, cantidad_cajas } = req.body;

        const despacho = await despachosModel.getDespachoById(id);
        if (!despacho) {
            return res.status(404).json({ error: "Despacho no encontrado" });
        }
        if (Number(despacho.estado) === 2) {
            return res.status(409).json({ error: `El despacho ${despacho.folio_despacho} ya está cerrado: no se le puede agregar fruta.` });
        }

        const origen = await ocupacionesModel.getOcupacionById(id_ocupacion_origen);
        if (!origen) {
            return res.status(409).json({ error: "La ocupación de origen no existe" });
        }
        if (Number(origen.estado) !== 1) {
            return res.status(409).json({ error: "Esa ocupación ya está cerrada: no queda fruta que despachar" });
        }
        if (Number(origen.tipo_ocupacion) !== 1) {
            return res.status(409).json({
                error: `Esa ocupación es "${origen.tipo_texto}". Solo se puede despachar fruta que ya está dentro de la cámara.`
            });
        }

        if (Array.isArray(req.camaras) && !req.camaras.includes(Number(origen.id_camara))) {
            return res.status(403).json({ error: "No tienes acceso a la cámara de origen de esa fruta" });
        }

        if (Number(cantidad_tarimas) > Number(origen.cantidad_tarimas)) {
            return res.status(409).json({
                error: `No puedes despachar ${cantidad_tarimas} tarimas: en "${origen.nombre_camara}" solo hay ${origen.cantidad_tarimas} de este lote.`
            });
        }
        if (Number(cantidad_cajas) > Number(origen.cantidad_cajas)) {
            return res.status(409).json({
                error: `No puedes despachar ${cantidad_cajas} cajas: en "${origen.nombre_camara}" solo hay ${origen.cantidad_cajas} de este lote.`
            });
        }

        const linea = await despachosModel.agregarLinea({
            ...req.body,
            id_despacho: Number(id),
            id_produccion: origen.id_produccion,
            id_camara_origen: origen.id_camara
        });

        const [completa, origenDespues, despachoActualizado] = await Promise.all([
            despachosModel.getLineaById(linea.id_detalle),
            ocupacionesModel.getOcupacionById(id_ocupacion_origen),
            despachosModel.getDespachoById(id)
        ]);

        const avisos = [];
        if (origen.id_cc && Number(origen.id_cc) !== Number(despacho.id_cc)) {
            avisos.push(
                `⚠️ Este lote estaba planeado para ${origen.cliente} - ${origen.cedis}, y el despacho va a ${despacho.cliente} - ${despacho.cedis}. Verifica que la reasignación sea correcta.`
            );
        }
        if (Number(despachoActualizado.inocuidad) !== 1) {
            avisos.push(
                despachoActualizado.inocuidad === null
                    ? "Inspección de inocuidad PENDIENTE: regístrala antes de cerrar."
                    : "⚠️ La inspección de inocuidad de esta caja está RECHAZADA: no podrás cerrar el despacho."
            );
        }

        res.status(201).json({
            mensaje: `Se agregaron ${cantidad_tarimas} tarimas al despacho ${despacho.folio_despacho}`,
            linea: completa,
            origen: {
                camara: origen.nombre_camara,
                tarimas_restantes: origenDespues?.cantidad_tarimas ?? 0,
                cerrada: Number(origenDespues?.estado) === 0
            },
            totales: {
                tarimas: despachoActualizado.cantidad_tarimas,
                cajas: despachoActualizado.cantidad_cajas,
                lineas: despachoActualizado.lineas
            },
            avisos
        });
    } catch (error) {
        console.error("Error al agregar la linea:", error);
        if (responderErrorBD(res, error)) return;
        if (error.code === "23503") {
            return res.status(409).json({ error: "La ocupación, el bloque o el despacho indicados no existen" });
        }
        res.status(500).json({ error: "Error al agregar la línea" + (error.message ? `: ${error.message}` : "") });
    }
};

// ----------------------------------------------------------------------------
// DELETE /api/preenfrio/despachos/:id/lineas/:id_detalle
// ----------------------------------------------------------------------------
// Línea de cámara: la fruta regresa a su cámara. Línea directa de finca: se
// borra y esas cajas vuelven a quedar pendientes de despachar.
const quitarLinea = async (req, res) => {
    try {
        const { id, id_detalle } = req.params;

        const despacho = await despachosModel.getDespachoById(id);
        if (!despacho) {
            return res.status(404).json({ error: "Despacho no encontrado" });
        }

        const linea = await despachosModel.getLineaById(id_detalle);
        if (!linea) {
            return res.status(404).json({ error: "Línea no encontrada" });
        }
        if (Number(linea.id_despacho) !== Number(id)) {
            return res.status(409).json({ error: "Esa línea no pertenece a este despacho" });
        }

        if (Array.isArray(req.camaras) && linea.id_camara_origen !== null && !req.camaras.includes(Number(linea.id_camara_origen))) {
            return res.status(403).json({ error: "No tienes acceso a la cámara de origen de esa línea" });
        }

        const resultado = await despachosModel.quitarLinea(id_detalle);
        if (!esExito(resultado)) {
            return res.status(409).json({ error: resultado });
        }

        const despachoActualizado = await despachosModel.getDespachoById(id);
        res.status(200).json({
            mensaje: linea.id_camara_origen === null ? "OK: línea directa quitada; esas cajas vuelven a quedar pendientes" : resultado,
            lote: linea.codigo_lote,
            devuelto_a: linea.camara_origen ?? null,
            totales: {
                tarimas: despachoActualizado.cantidad_tarimas,
                cajas: despachoActualizado.cantidad_cajas,
                lineas: despachoActualizado.lineas
            }
        });
    } catch (error) {
        console.error("Error al quitar la linea:", error);
        if (responderErrorBD(res, error)) return;
        res.status(500).json({ error: "Error al quitar la línea" });
    }
};

// ----------------------------------------------------------------------------
// PATCH /api/preenfrio/despachos/:id/cerrar   (con otro cliente: ?confirmar=1)
// ----------------------------------------------------------------------------
const cerrarDespacho = async (req, res) => {
    try {
        if (sinUsuario(req, res)) return;
        const { id } = req.params;

        const despacho = await despachosModel.getDespachoById(id);
        if (!despacho) {
            return res.status(404).json({ error: "Despacho no encontrado" });
        }

        const problema = await validarAlcanceDespacho(id, req.camaras);
        if (problema) {
            return res.status(problema.status).json({ error: problema.error });
        }

        if (Number(despacho.estado) === 2) {
            return res.status(409).json({ error: "El despacho ya está cerrado" });
        }
        if (Number(despacho.lineas) === 0) {
            return res.status(409).json({ error: "No puedes cerrar un despacho sin líneas de picking" });
        }
        if (despacho.inocuidad === null) {
            return res.status(409).json({
                error: `La inspección de inocuidad de la caja ${despacho.placas_caja} está PENDIENTE. Regístrala antes de cerrar.`
            });
        }
        if (Number(despacho.inocuidad) !== 1) {
            return res.status(409).json({
                error: `La caja ${despacho.placas_caja} tiene la INOCUIDAD RECHAZADA: no puede transportar fruta. Cambia de unidad o vuelve a inspeccionar.`
            });
        }

        const descuadres = await despachosModel.getLineasDeOtroCliente(id);
        const confirmado = req.query.confirmar === "1";
        if (descuadres.length > 0 && !confirmado) {
            return res.status(409).json({
                error: `Este despacho lleva ${descuadres.length} línea(s) de fruta planeada para otro cliente. Revísalas y vuelve a cerrar con ?confirmar=1 si la reasignación es correcta.`,
                lineas_de_otro_cliente: descuadres
            });
        }

        await despachosModel.cerrarDespacho(id, {
            id_usuario: req.id_usuario,
            confirmarReasignacion: descuadres.length > 0 && confirmado,
            auditoria:
                descuadres.length > 0
                    ? {
                          estado_al_editar: 1,
                          motivo: "Cierre confirmado con fruta reasignada de otro cliente",
                          cambios: descuadres
                              .map((d) => `Lote ${d.codigo_lote}: planeado para ${d.cliente_fruta} → despachado a ${d.cliente_despacho}`)
                              .join("; "),
                          id_usuario: req.id_usuario
                      }
                    : null
        });

        const completo = await despachosModel.getDespachoById(id);
        res.status(200).json({
            mensaje: `Despacho ${completo.folio_despacho} cerrado: ${completo.cantidad_tarimas} tarimas y ${completo.cantidad_cajas} cajas salieron a ${completo.cliente} - ${completo.cedis}`,
            despacho: completo
        });
    } catch (error) {
        console.error("Error al cerrar el despacho:", error);
        if (responderErrorBD(res, error)) return;
        res.status(500).json({ error: "Error al cerrar el despacho" });
    }
};

// ----------------------------------------------------------------------------
// PATCH /api/preenfrio/despachos/:id/reabrir   (admin, con motivo)
// ----------------------------------------------------------------------------
// El trigger registra "Estado: 2 -> 1" con el usuario y el motivo. La
// inspección se conserva; si se cambia el transporte, la BD la borra.
const reabrirDespacho = async (req, res) => {
    try {
        if (sinUsuario(req, res)) return;
        const { id } = req.params;
        const { motivo } = req.body;

        const despacho = await despachosModel.getDespachoById(id);
        if (!despacho) {
            return res.status(404).json({ error: "Despacho no encontrado" });
        }
        if (Number(despacho.estado) !== 2) {
            return res.status(409).json({ error: "El despacho no está cerrado" });
        }

        const reabierto = await despachosModel.reabrirDespacho(id, { id_usuario: req.id_usuario, motivo });
        if (!reabierto) {
            return res.status(409).json({ error: "El despacho ya no estaba cerrado" });
        }

        const completo = await despachosModel.getDespachoById(id);
        res.status(200).json({
            mensaje: `Despacho ${completo.folio_despacho} reabierto a borrador. Quedó registrado en la auditoría.`,
            despacho: completo
        });
    } catch (error) {
        console.error("Error al reabrir el despacho:", error);
        if (responderErrorBD(res, error)) return;
        res.status(500).json({ error: "Error al reabrir el despacho" });
    }
};

// ----------------------------------------------------------------------------
// DELETE /api/preenfrio/despachos/:id   (solo borradores vacíos)
// ----------------------------------------------------------------------------
const deleteDespacho = async (req, res) => {
    try {
        const { id } = req.params;

        const despacho = await despachosModel.getDespachoById(id);
        if (!despacho) {
            return res.status(404).json({ error: "Despacho no encontrado" });
        }
        if (Number(despacho.estado) === 2) {
            return res.status(409).json({ error: "No se puede eliminar un despacho cerrado: ese camión ya salió." });
        }
        if (Number(despacho.lineas) > 0) {
            return res.status(409).json({
                error: `El despacho tiene ${despacho.lineas} línea(s) de picking. Quítalas primero para devolver la fruta.`
            });
        }

        const problema = await validarAlcanceDespacho(id, req.camaras);
        if (problema) {
            return res.status(problema.status).json({ error: problema.error });
        }

        const eliminado = await despachosModel.deleteDespacho(id);
        res.status(200).json({ mensaje: `Despacho ${eliminado.folio_despacho} eliminado`, despacho: eliminado });
    } catch (error) {
        console.error("Error al eliminar el despacho:", error);
        if (responderErrorBD(res, error)) return;
        if (error.code === "23503") {
            return res.status(409).json({ error: "No se puede eliminar: el despacho tiene registros asociados (auditoría o evidencias)" });
        }
        res.status(500).json({ error: "Error al eliminar el despacho" });
    }
};

// GET /api/preenfrio/despachos/:id/auditoria
const getAuditoria = async (req, res) => {
    try {
        const { id } = req.params;
        const despacho = await despachosModel.getDespachoById(id);
        if (!despacho) {
            return res.status(404).json({ error: "Despacho no encontrado" });
        }
        const problema = await validarAlcanceDespacho(id, req.camaras);
        if (problema) {
            return res.status(problema.status).json({ error: problema.error });
        }
        res.status(200).json(await despachosModel.getAuditoria(id));
    } catch (error) {
        console.error("Error al obtener la auditoria:", error);
        res.status(500).json({ error: "Error al obtener la auditoría" });
    }
};

export const despachosController = {
    getDespachos,
    getDespachoById,
    getClientesDisponibles,
    getDisponible,
    createDespacho,
    updateDespacho,
    registrarInocuidad,
    agregarLinea,
    quitarLinea,
    cerrarDespacho,
    reabrirDespacho,
    deleteDespacho,
    getAuditoria
};
