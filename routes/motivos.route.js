import { Router } from "express";
import { motivosController as c } from "../controllers/motivos.controller.js";
import {
    puedeVerMotivos,
    puedeEditarMotivos,
    validarId,
    validarNuevo,
    validarEdicion,
    validarHijos,
    validarEstado
} from "../middlewares/motivos.middleware.js";
import { verifyToken } from "../middlewares/jwt.middleware.js";

// ============================================================================
// MOTIVOS DE DESVIACIÓN
// En tu index (antes del manejador de 404):
//   import motivosRouter from "./routes/motivos.route.js";
//   app.use("/api/preenfrio/motivos-desviacion", motivosRouter);
// ============================================================================

const router = Router();
const ver = [verifyToken, puedeVerMotivos];
const editar = [...ver, puedeEditarMotivos];

router.get("/", ...ver, c.listar);
router.post("/", ...editar, validarNuevo, c.crear);
router.put("/:id", ...editar, validarId, validarEdicion, c.actualizar);
router.put("/:id/hijos", ...editar, validarId, validarHijos, c.enlazarHijos);
router.patch("/:id/estado", ...editar, validarId, validarEstado, c.cambiarEstado);
router.delete("/:id", ...editar, validarId, c.eliminar);

export default router;
