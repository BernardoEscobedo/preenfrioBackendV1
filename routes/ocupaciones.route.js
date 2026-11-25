import { Router } from "express";
import { ocupacionesController } from "../controllers/ocupaciones.controller.js";
import {
    validarPromocion,
    validarPrioridad,
    validarIdOcupacion
} from "../middlewares/ocupaciones.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// OCUPACIONES Y COLA (Procesos en cámara)  ·  v3 permisos por usuario
//   cola.ver        tablero, cola, críticas, inventario, historial
//   cola.ingresar   promover de la cola a la cámara
//   cola.priorizar  prioridad manual (gana sobre la criticidad calculada)
// ============================================================================
// ⚠️ 'cola.priorizar' es NUEVA: corre permisos_faltantes_v3.sql.
//
// Este módulo NO da de alta ocupaciones: las generan los triggers de
// recepción y movimiento.
//
// ---- EL ORDEN DE LA COLA (v2.3) ----
//   1º prioridad manual · 2º criticidad · 3º fecha de empaque (FEFO) · 4º llegada
//   holgura = días para la cita − tránsito − días de preenfrío
//     NIVEL 1 CRÍTICA  holgura ≤ 0 · o 5+ días de empacada
//     NIVEL 2 URGENTE  holgura = 1
//     NIVEL 3 NORMAL   holgura 2 a 4
//     NIVEL 4 HOLGADA  holgura 5+ · o sin cita
//
// PRIORIZAR va aparte porque puede poner fruta holgada delante de fruta con
// la cita encima. El motivo es obligatorio cuando la prioridad es mayor a 0.
//
// Ninguna acción recibe id_camara en el body: el controller valida el
// alcance contra la cámara de la ocupación.
// ============================================================================

const con = (clave) => [verifyToken, requierePermiso(clave), cargarAlcance];
const ver = con("cola.ver");

// ---- Consultas ----  (prefijos fijos ANTES de "/:id")
//   ?tipo_camara=1   ?solo_operativas=1
router.get("/tablero", ...ver, ocupacionesController.getTablero);
//   ?id_camara=1   ?nivel_maximo=1|2
router.get("/cola", ...ver, ocupacionesController.getCola);
// Reporte de arranque de turno: CITA_VENCIDA · SALE_HOY · FRUTA_VIEJA
router.get("/criticas", ...ver, ocupacionesController.getCriticas);
//   ?id_camara=1   ?id_cc=3   ?nivel_maximo=2   ?buscar=texto
router.get("/inventario", ...ver, ocupacionesController.getInventario);
//   ?id_camara=1   ?fecha_desde=   ?fecha_hasta=
router.get("/historial", ...ver, ocupacionesController.getHistorial);
router.get("/:id", ...ver, validarIdOcupacion, ocupacionesController.getOcupacionById);

// ---- Promover de la cola a la cámara ----
// fn_promover_de_cola devuelve TEXTO: el controller lee el prefijo 'OK:'
// para decidir entre 200 y 409. Si se deja atrás fruta más crítica, la
// respuesta lo advierte en "avisos" sin bloquear.
router.post("/:id/promover", ...con("cola.ingresar"), validarIdOcupacion, validarPromocion, ocupacionesController.promoverDeCola);

// ---- Prioridad manual en la cola ----
router.patch("/:id/prioridad", ...con("cola.priorizar"), validarIdOcupacion, validarPrioridad, ocupacionesController.setPrioridad);

export default router;
