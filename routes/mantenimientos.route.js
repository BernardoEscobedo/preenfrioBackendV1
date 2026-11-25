import { Router } from "express";
import { mantenimientosController } from "../controllers/mantenimientos.controller.js";
import {
    validarMantenimiento,
    validarEdicionMantenimiento,
    validarFechaTransicion,
    validarIdMantenimiento
} from "../middlewares/mantenimientos.middleware.js";
import {
    cargarAlcance,
    validarCamaraEnAlcance
} from "../middlewares/alcance.middleware.js";
import { verifyToken, verifyAdmin, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// MANTENIMIENTOS DE CÁMARA  ·  v3 permisos por usuario
//   mantenimientos.ver     consultas
//   mantenimientos.crear   registrar, iniciar un preventivo y editar
//   mantenimientos.cerrar  finalizar y cancelar
//   admin                  liberar bloqueo huérfano y borrado físico
// ============================================================================
// Paros TEMPORALES. No confundir con camaras.estado = 0 (baja definitiva).
//
// ⚠️ ESTE MÓDULO BLOQUEA LA CÁMARA: en estado 2 queda con 0 espacios y la
// BD rechaza recepciones y traslados hacia ella.
//   Preventivo  se programa (estado 1) y bloquea A SU HORA
//   Correctivo  nace en estado 2 y bloquea al registrarlo
//
//   PATCH /:id/iniciar    1 → 2
//   PATCH /:id/finalizar  2 → 3   la cámara vuelve a operar
//   DELETE /:id           1 → 4   cancela un preventivo programado
// ============================================================================

const con = (clave) => [verifyToken, requierePermiso(clave), cargarAlcance];
const ver = con("mantenimientos.ver");
const crear = con("mantenimientos.crear");
const cerrar = con("mantenimientos.cerrar");

// ---- Consultas ----  (prefijos fijos ANTES de "/:id")
router.get("/tablero", ...ver, mantenimientosController.getTablero);
router.get("/camara/:id_camara/fruta", ...ver, mantenimientosController.getFrutaDentro);
router.get("/activos", ...ver, mantenimientosController.getActivos);
router.get("/bloqueos-huerfanos", ...ver, mantenimientosController.getBloqueosHuerfanos);
//   ?fecha_desde=   ?fecha_hasta=
router.get("/resumen", ...ver, mantenimientosController.getResumen);
//   ?id_camara=1   ?estado=2   ?tipo=1   ?fecha_desde=   ?fecha_hasta=
router.get("/", ...ver, mantenimientosController.getMantenimientos);
router.get("/:id", ...ver, validarIdMantenimiento, mantenimientosController.getMantenimientoById);

// ---- Alta ----
router.post("/", ...crear, validarMantenimiento, validarCamaraEnAlcance("body"), mantenimientosController.createMantenimiento);

// ---- Edición ----
router.put("/:id", ...crear, validarIdMantenimiento, validarEdicionMantenimiento, mantenimientosController.updateMantenimiento);

// ---- Iniciar ya un preventivo ----
router.patch("/:id/iniciar", ...crear, validarIdMantenimiento, validarFechaTransicion, mantenimientosController.iniciarMantenimiento);

// ---- Finalizar ----  body: { fecha?, hora?, comentario? }
router.patch("/:id/finalizar", ...cerrar, validarIdMantenimiento, validarFechaTransicion, mantenimientosController.finalizarMantenimiento);

// ---- Cancelar (solo programados) ----  body: { comentario? }
router.delete("/:id", ...cerrar, validarIdMantenimiento, mantenimientosController.cancelarMantenimiento);

// ---- Salida de emergencia (admin) ----
router.post("/bloqueos/:id_ocupacion/liberar", verifyToken, verifyAdmin, cargarAlcance, mantenimientosController.liberarBloqueo);

// ---- Borrado físico (admin) ----
router.delete("/:id/eliminar", verifyToken, verifyAdmin, cargarAlcance, validarIdMantenimiento, mantenimientosController.deleteMantenimiento);

export default router;
