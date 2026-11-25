import { Router } from "express";
import { fletesPlaneadosController as c } from "../controllers/fletesPlaneados.controller.js";
import {
    validarId,
    validarTarifa,
    validarFiltrosSinFlete,
    validarFlete
} from "../middlewares/fletesPlaneados.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";

// ============================================================================
// FLETES PLANEADOS (BORRADOR) · COLIMA  ·  v3
//   produccion.planear_flete   todo el módulo
//   produccion.asignar_camara  SOLO GET /catalogos (lectura)
// ============================================================================
// /catalogos también acepta asignar_camara: la pestaña "Asignar preenfrío"
// los carga al abrir, y un usuario que asigna cámara pero no planea fletes
// (ej. coordinador de Chiapas) recibía 403. Crear, editar y cancelar siguen
// exigiendo planear_flete.
//
// v3 · SE RETIRA soloRolesFlete (roles 1, 2 y 6 fijos en código).
// cargarAlcance deja la zona del usuario para filtrar (zonaActual()).
//
// En tu index:
//   import fletesPlaneadosRouter from "./routes/fletesPlaneados.route.js";
//   app.use("/api/preenfrio/fletes-planeados", fletesPlaneadosRouter);
// ============================================================================

const router = Router();
const base = [verifyToken, requierePermiso("produccion.planear_flete"), cargarAlcance];
const lectura = [verifyToken, requierePermiso("produccion.planear_flete", "produccion.asignar_camara"), cargarAlcance];

router.get("/catalogos", ...lectura, c.getCatalogos);
router.get("/tarifa", ...base, validarTarifa, c.getTarifa);
router.get("/sin-flete", ...base, validarFiltrosSinFlete, c.getSinFlete);
router.get("/", ...base, c.getBorradores);
router.post("/", ...base, validarFlete, c.crear);
router.put("/:id", ...base, validarId, validarFlete, c.actualizar);
router.delete("/:id", ...base, validarId, c.cancelar);

export default router;
