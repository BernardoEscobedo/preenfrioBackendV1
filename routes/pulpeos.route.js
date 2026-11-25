import { Router } from "express";
import { pulpeosController } from "../controllers/pulpeos.controller.js";
import {
    validarPulpeo,
    validarEdicionPulpeo,
    validarIdPulpeo
} from "../middlewares/pulpeos.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// PULPEOS — CONTROL DE TEMPERATURA  ·  v3 permisos por usuario
//   pulpeos.ver       consultas, pendientes y curva
//   pulpeos.pulpear   registrar y editar número/observaciones
//   pulpeos.cancelar  cancelar / reactivar una lectura
// ============================================================================
// ⚠️ 'pulpeos.cancelar' es NUEVA: corre permisos_faltantes_v3.sql.
//
// CANCELAR va aparte: saca la lectura de la evidencia de cadena de frío.
// Puede ser legítimo (termómetro descalibrado), pero también es la forma de
// desaparecer una medición incómoda.
//
// LAS TEMPERATURAS NO SE EDITAN: el PUT solo toca número y observaciones.
// Si la medición estuvo mal, se cancela y se toma otra.
//
// El alcance se resuelve por las cámaras donde está la fruta del bloque.
// ============================================================================

const con = (clave) => [verifyToken, requierePermiso(clave), cargarAlcance];
const ver = con("pulpeos.ver");
const pulpear = con("pulpeos.pulpear");
const cancelar = con("pulpeos.cancelar");

// ---- Consultas ----  (prefijos fijos ANTES de "/:id")
// Bloques que necesitan medición.   ?horas=4
router.get("/pendientes", ...ver, pulpeosController.getPendientes);
// Curva de enfriamiento de un bloque
router.get("/curva/:id_bloque", ...ver, pulpeosController.getCurva);
//   ?id_bloque=3   ?estado=1   ?fuera_de_objetivo=1   ?fecha_desde=   ?fecha_hasta=
router.get("/", ...ver, pulpeosController.getPulpeos);
router.get("/:id", ...ver, validarIdPulpeo, pulpeosController.getPulpeoById);

// ---- Registrar ----
// Pulpeo y detalle en TRANSACCIÓN. id_usuario sale del token.
router.post("/", ...pulpear, validarPulpeo, pulpeosController.createPulpeo);

// ---- Editar (solo número y observaciones) ----
router.put("/:id", ...pulpear, validarIdPulpeo, validarEdicionPulpeo, pulpeosController.updatePulpeo);

// ---- Cancelar (baja lógica) ----
router.delete("/:id", ...cancelar, validarIdPulpeo, pulpeosController.cancelarPulpeo);
router.patch("/:id/reactivar", ...cancelar, validarIdPulpeo, pulpeosController.reactivarPulpeo);

export default router;
