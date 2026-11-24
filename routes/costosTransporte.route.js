import { Router } from "express";
import { costosTransporteController as c } from "../controllers/costosTransporte.controller.js";
import {
    puedeVerCostos,
    puedeEditarCostos,
    validarId,
    validarFiltros,
    validarFlete,
    validarCita
} from "../middlewares/costosTransporte.middleware.js";
import { verifyToken } from "../middlewares/jwt.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";

// ============================================================================
// COSTOS DE TRANSPORTE
// En tu index (antes del manejador de 404):
//   import costosTransporteRouter from "./routes/costosTransporte.route.js";
//   app.use("/api/preenfrio/costos-transporte", costosTransporteRouter);
// ============================================================================

const router = Router();
const ver = [verifyToken, cargarAlcance, puedeVerCostos];
const editar = [...ver, puedeEditarCostos];

router.get("/catalogos", ...ver, c.getCatalogos);
router.get("/resumen", ...ver, c.getResumen);
router.get("/pendientes", ...ver, validarFiltros, c.getPendientes);
router.get("/fletes", ...ver, validarFiltros, c.getFletes);

router.post("/despachos/:id/flete", ...editar, validarId, validarFlete, c.crearDesdeDespacho);
router.patch("/despachos/:id/cita", ...editar, validarId, validarCita, c.actualizarCitaDespacho);
router.post("/no-planeado", ...editar, validarFlete, c.crearNoPlaneado);
router.put("/fletes/:id", ...editar, validarId, validarFlete, c.actualizar);
router.delete("/fletes/:id", ...editar, validarId, c.cancelar);

export default router;
