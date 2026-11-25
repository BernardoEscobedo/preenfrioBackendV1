import { Router } from "express";
import { permisosController as c } from "../controllers/permisos.controller.js";
import { cargarPermisos, soloAdmin, validarId, validarAsignacion } from "../middlewares/permisos.middleware.js";
import { verifyToken } from "../middlewares/jwt.middleware.js";

// ============================================================================
// PERMISOS POR USUARIO
// En tu index (antes del manejador de 404):
//   import permisosRouter from "./routes/permisos.route.js";
//   app.use("/api/preenfrio/permisos", permisosRouter);
// ============================================================================

const router = Router();
const admin = [verifyToken, cargarPermisos, soloAdmin];

router.get("/mios", verifyToken, c.getMios);
router.get("/catalogo", ...admin, c.getCatalogo);
router.get("/usuarios/:id", ...admin, validarId, c.getUsuario);
router.put("/usuarios/:id", ...admin, validarId, validarAsignacion, c.guardar);

export default router;
