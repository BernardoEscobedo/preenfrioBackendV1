import { Router } from "express";
import { getPacking } from "../controllers/packing.controller.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

// ============================================================================
// PACKING LIST · GET /api/preenfrio/packing/:id_despacho  ·  v3
//   despachos.packing_list   imprimir
// ============================================================================
// Editar el packing sigue siendo editar el despacho (despachos.corregir).
// ============================================================================

const router = Router();

router.get("/:id_despacho", verifyToken, requierePermiso("despachos.packing_list"), cargarAlcance, getPacking);

export default router;
