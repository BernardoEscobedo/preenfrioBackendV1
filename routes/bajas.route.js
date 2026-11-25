import { Router } from "express";
import { bajasController } from "../controllers/bajas.controller.js";
import { validarMotivoBaja, validarIdBaja } from "../middlewares/bajas.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// BAJAS DE CÁMARAS Y EMPLEADOS · HISTORIAL  ·  v3 permisos por usuario
//   cat_camaras.baja     baja / reactivación de cámaras
//   cat_empleados.baja   baja / reactivación de empleados
//   historial            cualquiera de las dos
// ============================================================================
// Toda baja es lógica (estado = 0), exige motivo (mínimo 10 caracteres) y
// queda en historial_estados con usuario, fecha y foto del registro.
//
// La cuenta de usuario se deshabilita en su propio módulo (solo admin),
// pero su historial también aparece aquí.
// ============================================================================

const camaras = [verifyToken, requierePermiso("cat_camaras.baja")];
const empleados = [verifyToken, requierePermiso("cat_empleados.baja")];
const consulta = [verifyToken, requierePermiso("cat_camaras.baja", "cat_empleados.baja")];

// ---- Consultas ----
//   ?tabla=camaras   ?id_registro=3   ?accion=BAJA
//   ?fecha_desde=2026-09-01&fecha_hasta=2026-09-30
router.get("/historial", ...consulta, bajasController.getHistorial);
router.get("/inactivos", ...consulta, bajasController.getDadosDeBaja);

// ---- Cámaras ----
// Solo si está vacía, sin cola, sin mantenimiento en proceso y sin
// producción pendiente de llegar.
router.patch("/camaras/:id", ...camaras, validarIdBaja, validarMotivoBaja(), bajasController.bajaCamara);
router.patch("/camaras/:id/reactivar", ...camaras, validarIdBaja, validarMotivoBaja(false), bajasController.reactivarCamara);

// ---- Empleados ----
// La baja deshabilita su cuenta. La reactivación NO la habilita.
router.patch("/empleados/:id", ...empleados, validarIdBaja, validarMotivoBaja(), bajasController.bajaEmpleado);
router.patch("/empleados/:id/reactivar", ...empleados, validarIdBaja, validarMotivoBaja(false), bajasController.reactivarEmpleado);

export default router;
