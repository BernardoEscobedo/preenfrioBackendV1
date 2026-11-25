import { Router } from "express";
import { despachosController } from "../controllers/despachos.controller.js";
import { despachoCompletoController } from "../controllers/despachoCompleto.controller.js";
import {
    validarDespacho,
    validarLinea,
    validarMotivo,
    validarInocuidadDespacho,
    validarIdDespacho,
    validarIdDetalle
} from "../middlewares/despachos.middleware.js";
import { validarDespachoCompleto } from "../middlewares/despachoCompleto.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";
import { verifyToken, verifyAdmin, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// DESPACHOS  ·  v3 permisos por usuario
//   despachos.ver        consultas y auditoría
//   despachos.despachar  asistente en un paso, crear documento, picking,
//                        inspección de inocuidad y cierre
//   despachos.corregir   editar el documento y corregir con motivo
//   despachos.reabrir    regresar un cerrado a borrador (con motivo)
//   admin                eliminar borradores sin líneas
// ============================================================================
// El packing list está en su propia ruta (despachos.packing_list).
//
// ---- LA CADENA DE TRIGGERS ----
//   Línea de cámara → trg_despacho_detalle_movimiento (movimiento tipo 3)
//                     → trg_sync_ocupacion_movimiento → trg_cerrar_tarimas_sin_cajas
//                     → trg_recalcular_totales_despacho
//   Línea directa   → valida lo pendiente y NO genera movimiento
//
// ---- CIERRE ----
//   trg_validar_cierre y trg_validar_cierre_full: sin líneas, inspección
//   pendiente o rechazada, full sin 2ª caja aprobada, o fruta de otro
//   cliente sin confirmar → no se cierra.
// ============================================================================

const con = (clave) => [verifyToken, requierePermiso(clave), cargarAlcance];
const ver = con("despachos.ver");
const despachar = con("despachos.despachar");
const corregir = con("despachos.corregir");

// ---- Consultas ----  (prefijos fijos ANTES de "/:id")
router.get("/clientes-disponibles", ...ver, despachosController.getClientesDisponibles);
// Destinos con fruta directa de finca pendiente
router.get("/clientes-directo", ...despachar, despachoCompletoController.getClientesDirecto);
// Tarimas de bloque y fruta directa para el asistente.   ?id_cc=3   ?todos=1
router.get("/tarimas", ...despachar, despachoCompletoController.getTarimas);
// Listado. Lee vw_despachos.
router.get("/", ...ver, despachosController.getDespachos);
router.get("/:id", ...ver, validarIdDespacho, despachosController.getDespachoById);
router.get("/:id/disponible", ...ver, validarIdDespacho, despachosController.getDisponible);
router.get("/:id/auditoria", ...ver, validarIdDespacho, despachosController.getAuditoria);

// ---- ⭐ Despacho en un paso (asistente) ----
// Registra y CIERRA en una sola transacción.
router.post("/completo", ...despachar, validarDespachoCompleto, despachoCompletoController.crearDespachoCompleto);

// ---- Documento (flujo por pasos) ----
router.post("/", ...despachar, validarDespacho, despachosController.createDespacho);
router.put("/:id", ...corregir, validarIdDespacho, validarDespacho, despachosController.updateDespacho);
router.put("/:id/corregir", ...corregir, validarIdDespacho, validarMotivo, validarDespacho, despachosController.updateDespacho);

// ---- Inspección de inocuidad (borradores) ----
router.patch("/:id/inocuidad", ...despachar, validarIdDespacho, validarInocuidadDespacho, despachosController.registrarInocuidad);

// ---- Picking (borradores) ----
router.post("/:id/lineas", ...despachar, validarIdDespacho, validarLinea, despachosController.agregarLinea);
router.delete("/:id/lineas/:id_detalle", ...despachar, validarIdDespacho, validarIdDetalle, despachosController.quitarLinea);

// ---- Cierre ----  con fruta de otro cliente: ?confirmar=1
router.patch("/:id/cerrar", ...despachar, validarIdDespacho, despachosController.cerrarDespacho);

// ---- Reabrir a borrador (siempre con motivo, siempre auditado) ----
router.patch("/:id/reabrir", ...con("despachos.reabrir"), validarIdDespacho, validarMotivo, despachosController.reabrirDespacho);

// ---- Eliminar ----  solo admin, solo borradores SIN líneas
router.delete("/:id", verifyToken, verifyAdmin, cargarAlcance, validarIdDespacho, despachosController.deleteDespacho);

export default router;
