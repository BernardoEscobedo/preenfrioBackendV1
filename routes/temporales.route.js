import { Router } from "express";
import { temporalesController as c, validarContratar } from "../controllers/temporales.controller.js";
import { validarReubicar, validarIdTemporal } from "../middlewares/temporales.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";
import { ampliarAlcanceTemporales } from "../utils/alcanceTemporales.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// CAJAS TEMPORALES (resguardo en caja de línea fletera)  ·  v3
//   cola.reubicar        reubicar fruta y cerrar cajas (y consultar)
//   cola.ver             consultar cajas abiertas y su fruta
//   recepciones.recibir  consultar dónde recibir si la cámara está parada
// ============================================================================
// Una caja es una cámara temporal (tipo 3): la fruta sigue en el inventario.
//
//   GET  /                         cajas abiertas
//   GET  /destinos?excluir=        cámaras operando
//   GET  /recepcion/:id_camara     dónde recibir si la planeada está parada
//   POST /reubicar                 sacar TODA la fruta de una cámara
//   GET  /:id/fruta                lotes dentro de una caja
//   POST /:id/cerrar               cerrar una caja vacía
//   POST /contratar                contratar caja (mantenimientos.contratar_caja)
// ============================================================================

const con = (...claves) => [verifyToken, requierePermiso(...claves), cargarAlcance, ampliarAlcanceTemporales];
const consultar = con("cola.reubicar", "cola.ver", "mantenimientos.ver");
const reubicar = con("cola.reubicar");

router.get("/", ...consultar, c.getAbiertas);
router.get("/destinos", ...reubicar, c.getDestinos);
router.get("/recepcion/:id_camara", ...con("cola.reubicar", "recepciones.recibir"), c.getDestinosRecepcion);
router.post("/reubicar", ...reubicar, validarReubicar, c.reubicar);
router.post("/contratar", ...con("mantenimientos.contratar_caja"), validarContratar, c.contratar);
router.get("/:id/fruta", ...consultar, validarIdTemporal, c.getFruta);
router.post("/:id/cerrar", ...reubicar, validarIdTemporal, c.cerrar);

export default router;
