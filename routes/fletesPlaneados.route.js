import { Router } from "express";
import { fletesPlaneadosController as c } from "../controllers/fletesPlaneados.controller.js";
import {
    soloRolesFlete,
    validarId,
    validarTarifa,
    validarFiltrosSinFlete,
    validarFlete
} from "../middlewares/fletesPlaneados.middleware.js";
import { verifyToken } from "../middlewares/jwt.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";

// ============================================================================
// FLETES PLANEADOS (BORRADOR) · COLIMA
// Admin (1), coordinador de preenfríos (2) y coordinador de transporte
// Colima (6). El permiso lo decide SOLO soloRolesFlete: no se usa
// verifyCoordinador, que dejaba fuera al coordinador de transporte.
// cargarAlcance deja la zona del usuario para filtrar (zonaActual()).
//
// En tu index:
//   import fletesPlaneadosRouter from "./routes/fletesPlaneados.route.js";
//   app.use("/api/preenfrio/fletes-planeados", fletesPlaneadosRouter);
// ============================================================================

const router = Router();
const base = [verifyToken, soloRolesFlete, cargarAlcance];

router.get("/catalogos", ...base, c.getCatalogos);
router.get("/tarifa", ...base, validarTarifa, c.getTarifa);
router.get("/sin-flete", ...base, validarFiltrosSinFlete, c.getSinFlete);
router.get("/", ...base, c.getBorradores);

router.post("/", ...base, validarFlete, c.crear);
router.put("/:id", ...base, validarId, validarFlete, c.actualizar);
router.delete("/:id", ...base, validarId, c.cancelar);

export default router;
