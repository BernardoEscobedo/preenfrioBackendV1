import { Router } from "express";
import { tarimasController as c } from "../controllers/tarimas.controller.js";
import { tarimasCamarasController } from "../controllers/tarimasCamaras.controller.js";
import {
    validarArmado,
    validarAgregarTarimas,
    validarSesionPulpeo,
    validarConfirmarPulpeo,
    validarIdNumerico
} from "../middlewares/tarimas.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// BLOQUES POR TARIMA Y PULPEOS  ·  v3 permisos por usuario
//   pulpeos.ver           consultas e historial
//   pulpeos.armar_bloque  armar, completar posiciones y retirar tarima
//   pulpeos.pulpear       pulpeo por tarima (sesión de foto y confirmación)
// ============================================================================
//   GET   /camaras                         pestañas: preenfríos, conservaciones
//                                          y cajas temporales abiertas
//   GET   /?id_camara=1                    bloques con sus tarimas y semáforo
//   GET   /lotes?id_camara=1               lotes dentro de la cámara (armar)
//   POST  /bloques                         armar bloque (10 o 12 posiciones)
//   POST  /bloques/:id/tarimas             completar posiciones libres
//   GET   /:id/pulpeos                     historial de la tarima
//   PATCH /:id/retirar                     la tarima salió del bloque
//   POST  /:id/pulpeo/sesion               pulpeo · paso 1 (foto obligatoria)
//   POST  /pulpeo/confirmar                pulpeo · paso 3
//
// El traslado del bloque está en POST /movimientos/bloque.
// Cancelar un pulpeo sigue en DELETE /pulpeos/:id.
// ============================================================================

const con = (clave) => [verifyToken, requierePermiso(clave), cargarAlcance];
const ver = con("pulpeos.ver");
const armar = con("pulpeos.armar_bloque");
const pulpear = con("pulpeos.pulpear");

router.get("/camaras", ...ver, tarimasCamarasController.getCamaras);
router.get("/", ...ver, c.getBloques);
router.get("/lotes", ...armar, c.getLotes);
router.post("/bloques", ...armar, validarArmado, c.armarBloque);
router.post("/bloques/:id/tarimas", ...armar, validarIdNumerico, validarAgregarTarimas, c.agregarTarimas);

// Prefijo fijo antes de "/:id"
router.post("/pulpeo/confirmar", ...pulpear, validarConfirmarPulpeo, c.confirmarPulpeo);

router.get("/:id/pulpeos", ...ver, validarIdNumerico, c.getHistorial);
router.patch("/:id/retirar", ...armar, validarIdNumerico, c.retirarTarima);
router.post("/:id/pulpeo/sesion", ...pulpear, validarIdNumerico, validarSesionPulpeo, c.crearSesionPulpeo);

export default router;
