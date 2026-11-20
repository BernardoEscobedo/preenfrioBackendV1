import { Router } from "express";
import { fletesPlaneadosController as c } from "../controllers/fletesPlaneados.controller.js";
import {
    soloRolesFlete,
    validarId,
    validarTarifa,
    validarFiltrosSinFlete,
    validarFlete
} from "../middlewares/fletesPlaneados.middleware.js";
import { verifyToken, verifyCoordinador } from "../middlewares/jwt.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";

// ============================================================================
// FLETES PLANEADOS (BORRADOR) · COLIMA
// Admin, coordinador de preenfríos y coordinador de transporte Colima.
// cargarAlcance deja la zona del usuario para filtrar (zonaActual()).
//
// En tu index:
//   import fletesPlaneadosRouter from "./routes/fletesPlaneados.route.js";
//   app.use("/api/preenfrio/fletes-planeados", fletesPlaneadosRouter);
// ============================================================================

const router = Router();
const base = [verifyToken, verifyCoordinador, soloRolesFlete, cargarAlcance];

router.get("/catalogos", ...base, c.getCatalogos);
router.get("/tarifa", ...base, validarTarifa, c.getTarifa);
router.get("/sin-flete", ...base, validarFiltrosSinFlete, c.getSinFlete);
router.get("/", ...base, c.getBorradores);

router.post("/", ...base, validarFlete, c.crear);
router.put("/:id", ...base, validarId, validarFlete, c.actualizar);
router.delete("/:id", ...base, validarId, c.cancelar);

export default router;
