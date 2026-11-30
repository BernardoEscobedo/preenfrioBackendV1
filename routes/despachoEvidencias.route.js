import { Router } from "express";
import { despachoEvidenciasController as c, validarSesionEvidencia } from "../controllers/despachoEvidencias.controller.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

// ============================================================================
// EVIDENCIAS DEL ASISTENTE DE DESPACHO
// En tu index (antes del manejador de 404):
//   import despachoEvidenciasRouter from "./routes/despachoEvidencias.route.js";
//   app.use(`${API}/despacho-evidencias`, despachoEvidenciasRouter);
// ============================================================================
//   POST /sesion   una sesión de carga por archivo (inocuidad o carga)
// El registro se hace al confirmar el despacho (POST /despachos/completo).
// ============================================================================

const router = Router();

router.post("/sesion", verifyToken, requierePermiso("despachos.despachar"), validarSesionEvidencia, c.crearSesion);

export default router;
