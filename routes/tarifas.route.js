import { Router } from "express";
import { tarifasController as c } from "../controllers/tarifas.controller.js";
import {
    puedeVerTarifas,
    puedeEditarTarifas,
    validarId,
    validarFiltros,
    validarNueva,
    validarCorreccion,
    validarTerminar
} from "../middlewares/tarifas.middleware.js";
import { verifyToken } from "../middlewares/jwt.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";

// ============================================================================
// RUTAS Y TARIFAS
// En tu index:
//   import tarifasRouter from "./routes/tarifas.route.js";
//   app.use("/api/preenfrio/tarifas", tarifasRouter);
// ============================================================================

const router = Router();
const ver = [verifyToken, cargarAlcance, puedeVerTarifas];
const editar = [...ver, puedeEditarTarifas];

router.get("/catalogos", ...ver, c.getCatalogos);
router.get("/sin-tarifa", ...ver, validarFiltros, c.getSinTarifa);
router.get("/", ...ver, validarFiltros, c.listar);

router.post("/", ...editar, validarNueva, c.crear);
router.put("/:id", ...editar, validarId, validarCorreccion, c.corregir);
router.patch("/:id/terminar", ...editar, validarId, validarTerminar, c.terminar);
router.delete("/:id", ...editar, validarId, c.eliminar);

export default router;
