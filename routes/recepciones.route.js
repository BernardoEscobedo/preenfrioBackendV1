import { Router } from "express";
import { recepcionesController } from "../controllers/recepciones.controller.js";
import {
    validarRecepcion,
    validarRecepcionLote,
    validarEdicionRecepcion,
    validarAtencionAlerta,
    validarReapertura,
    validarIdRecepcion,
    validarIdCierre,
    validarNoPlaneado,
    validarIdLinea
} from "../middlewares/recepciones.middleware.js";
import {
    cargarAlcance,
    validarCamaraEnAlcance
} from "../middlewares/alcance.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";
import {
    recepcionEvidenciasController as ev,
    validarSesionEvidenciaRecepcion
} from "../controllers/recepcionEvidencias.controller.js";

const router = Router();

// ============================================================================
// RECEPCIONES  ·  v3 permisos por usuario
//   recepciones.ver                  consultas
//   recepciones.recibir              registrar (camión / línea) y editar
//                                    temperatura y observaciones
//   recepciones.recibir_no_planeado  otra calidad o más cajas fuera del plan
//   recepciones.atender_alertas      alertas de diferencias y "no llegó"
//   recepciones.reabrir              reabrir líneas confirmadas
//   recepciones.cancelar             cancelar / reactivar una recepción
// ============================================================================
// ⚠️ 'recepciones.cancelar' es NUEVA: corre permisos_faltantes_v3.sql.
//
// EDITAR solo toca temperatura y observaciones: las cantidades no se editan
// nunca. Para corregir un número se cancela y se vuelve a capturar.
//
// CANCELAR libera la cámara (trg_revertir_recepcion), pero si parte de la
// fruta ya se movió o despachó el inventario queda por revisar a mano. Por
// eso es un permiso aparte y no viene con 'recibir'.
//
// ---- EL ALCANCE, EN DOS CAPAS ----
//   cargarAlcance                  → filtra la LECTURA en el SQL
//   validarCamaraEnAlcance("body") → revisa el id_camara del body
//   Si el body NO trae cámara, el controller la hereda de la producción y
//   vuelve a validar el alcance sobre la cámara heredada.
//
// FILTROS DEL LISTADO
//   ?id_produccion=5   ?id_camara=1   &estado=1
//   ?fecha_desde=2026-09-20&fecha_hasta=2026-09-23   ?buscar=texto
// ============================================================================

const con = (clave) => [verifyToken, requierePermiso(clave), cargarAlcance];
const ver = con("recepciones.ver");
const recibir = con("recepciones.recibir");
const noPlaneado = con("recepciones.recibir_no_planeado");
const alertas = con("recepciones.atender_alertas");
const reabrir = con("recepciones.reabrir");
const cancelar = con("recepciones.cancelar");

// ---- Consultas ----  (prefijos fijos ANTES de "/:id")
//   ?semana=39   ?id_camara=1   ?todas=1 (incluye lo ya confirmado)
router.get("/esperadas", ...ver, recepcionesController.getEsperadas);

// Capacidad de una cámara: el front la consulta al abrir el modal
router.get("/disponibilidad/:id_camara", ...ver, recepcionesController.getDisponibilidad);

// ---- Alertas ----   ?estado=1 pendientes · ?estado=2 atendidas
router.get("/alertas/resumen", ...alertas, recepcionesController.getResumenAlertas);
router.get("/alertas", ...alertas, recepcionesController.getAlertas);
router.patch("/alertas/:id/atender", ...alertas, validarIdCierre, validarAtencionAlerta, recepcionesController.atenderAlerta);

// Reabrir una línea confirmada como completa: vuelve a aceptar recepciones.
router.patch("/cierres/:id/reabrir", ...reabrir, validarIdCierre, validarReapertura, recepcionesController.reabrirCierre);

// ---- Recepción no planeada ----
// Crea líneas nuevas de producción (origen = 2) y las recibe completas en
// una transacción.
router.get("/no-planeada/catalogos/:id", ...noPlaneado, validarIdLinea, recepcionesController.getCatalogosNoPlaneada);
router.post("/no-planeada", ...noPlaneado, validarNoPlaneado, validarCamaraEnAlcance("body"), recepcionesController.recibirNoPlaneado);

// ---- Evidencia de recepción (v3) ----  (prefijos fijos ANTES de "/:id")
// Una sesión de carga por foto. El registro se hace al recibir (/lote o
// /no-planeada), en la misma transacción.
router.post(
    "/evidencias/sesion",
    verifyToken,
    requierePermiso("recepciones.recibir", "recepciones.recibir_no_planeado"),
    validarSesionEvidenciaRecepcion,
    ev.crearSesion
);
router.get("/evidencias/produccion/:id_produccion", ...ver, ev.listar);
router.get("/evidencias/archivo/:id_evidencia/url", ...ver, ev.obtenerUrl);

router.get("/", ...ver, recepcionesController.getRecepciones);

// Devuelve además las ocupaciones que generaron los triggers: es la
// respuesta a "¿por qué mi fruta quedó en cola?".
router.get("/:id", ...ver, validarIdRecepcion, recepcionesController.getRecepcionById);

// ---- Registrar ----
// ⚠️ Dispara trg_sync_ocupacion_recepcion, trg_actualizar_estado_produccion
// y trg_proteger_linea_cerrada. El backend NO escribe en ocupaciones_camaras.
// id_usuario sale del token, nunca del body.
router.post("/lote", ...recibir, validarRecepcionLote, validarCamaraEnAlcance("body"), recepcionesController.recibirLote);
router.post("/", ...recibir, validarRecepcion, validarCamaraEnAlcance("body"), recepcionesController.createRecepcion);

// ---- Editar (solo temperatura y observaciones) ----
router.put("/:id", ...recibir, validarIdRecepcion, validarEdicionRecepcion, recepcionesController.updateRecepcion);

// ---- Cancelar ----
// Si la línea ya se confirmó como completa, hay que reabrirla primero.
router.delete("/:id", ...cancelar, validarIdRecepcion, recepcionesController.cancelarRecepcion);

// La BD actual lo rechaza; se conserva para responder el motivo con 409.
router.patch("/:id/reactivar", ...cancelar, validarIdRecepcion, recepcionesController.reactivarRecepcion);

export default router;
