import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { authController } from "../controllers/auth.controller.js";
import { verifyToken } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// AUTENTICACIÓN
// ============================================================================
// Único módulo con una ruta pública (/login). Todo lo demás exige token.
// No lleva guards de rol: cualquier usuario autenticado puede consultar su
// propio perfil y cambiar su propia contraseña.
// ============================================================================

// No almacenar respuestas de autenticación en cachés.
router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});

// Límite por IP: protege ante intentos repetidos. Los éxitos no consumen
// cuota permanente. Una oficina con IP compartida comparte la cuota.
const limitarLogin = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    message: { error: "Demasiados intentos de inicio de sesión. Intenta más tarde." }
});

// Para el cambio de contraseña, el JWT ya validado identifica la cuenta.
const limitarCambioPassword = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `usuario:${req.id_usuario}`,
    message: { error: "Demasiados intentos de cambio de contraseña. Intenta más tarde." }
});

// Pública: es la puerta de entrada
router.post("/login", limitarLogin, authController.login);

// Refresca los datos de sesión sin volver a iniciar sesión.
// Útil cuando un admin cambia las cámaras asignadas y el cambio debe
// reflejarse sin cerrar sesión.
router.get("/perfil", verifyToken, authController.getPerfil);

// Cámaras asignadas con sus nombres, para mostrarlas en el dashboard
router.get("/miscamaras", verifyToken, authController.getMisCamaras);

// Cambio de contraseña propia. Restablecer la de OTRO usuario es tarea del
// módulo de Usuarios (solo admin).
router.patch("/cambiarpassword", verifyToken, limitarCambioPassword, authController.cambiarPassword);

export default router;
