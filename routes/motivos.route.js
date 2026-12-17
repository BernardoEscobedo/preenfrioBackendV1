import { Router } from "express";
import { motivosController as c } from "../controllers/motivos.controller.js";
import {
    puedeVerMotivos,
    puedeEditarMotivos,
    puedeDarBajaMotivos,
    validarId,
    validarNuevo,
    validarEdicion,
    validarHijos,
    validarEstado
} from "../middlewares/motivos.middleware.js";
import { verifyToken } from "../middlewares/jwt.middleware.js";
// ============================================================================
// MOTIVOS DE DESVIACIÓN · permisos por usuario (cat_motivos.*)
//   ver     cat_motivos.ver | editar | baja
//   editar  cat_motivos.editar   crear, renombrar, enlazar hijos
//   baja    cat_motivos.baja     dar de baja / reactivar y borrar
// En tu index (antes del manejador de 404):
//   import motivosRouter from "./routes/motivos.route.js";
//   app.use("/api/preenfrio/motivos-desviacion", motivosRouter);
// ============================================================================
const router = Router();
const ver = [verifyToken, puedeVerMotivos];
const editar = [...ver, puedeEditarMotivos];
const baja = [...ver, puedeDarBajaMotivos];

router.get("/", ...ver, c.listar);
router.post("/", ...editar, validarNuevo, c.crear);
router.put("/:id", ...editar, validarId, validarEdicion, c.actualizar);
router.put("/:id/hijos", ...editar, validarId, validarHijos, c.enlazarHijos);
router.patch("/:id/estado", ...baja, validarId, validarEstado, c.cambiarEstado);
router.delete("/:id", ...baja, validarId, c.eliminar);

export default router;
