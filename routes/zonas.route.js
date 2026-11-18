import { Router } from "express";
import { zonasController } from "../controllers/zonas.controller.js";
import { verifyToken } from "../middlewares/jwt.middleware.js";

// ============================================================================
// ZONAS · solo lectura (cualquier usuario con sesión)
// ============================================================================
const router = Router();

router.get("/", verifyToken, zonasController.getZonas);

export default router;
