import { Router } from "express";
import { camarasController } from "../controllers/camaras.controller.js";
import { validarCamara, validarIdCamara } from "../middlewares/camaras.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// CÁMARAS  ·  v3 permisos por usuario
//   ver     cat_camaras.ver  ó  cualquier módulo operativo que la use
//   editar  cat_camaras.editar
//   baja    cat_camaras.baja  (vive en /bajas/camaras)
// ============================================================================
// Este catálogo alimenta los DROPDOWNS de todo el sistema: sin él, quien
// mueve inventario o recibe no podría elegir la cámara. Por eso la lectura
// también la abre cualquier permiso operativo. El alcance garantiza que
// solo vea las suyas.
//
// La capacidad que se define aquí es el tope de los triggers de recepción y
// cola: capturarla mal descuadra toda la planta.
// ============================================================================

const VER_CAMARAS = [
    "cat_camaras.ver",
    "inicio.ver",
    "produccion.ver",
    "recepciones.ver",
    "pulpeos.ver",
    "cola.ver",
    "movimientos.ver",
    "despachos.ver",
    "mantenimientos.ver"
];

const ver = [verifyToken, requierePermiso(...VER_CAMARAS), cargarAlcance];
const editar = [verifyToken, requierePermiso("cat_camaras.editar")];

// ---- Consultas (filtradas por alcance) ----
// Incluye las dadas de baja al final: es también la pantalla del catálogo.
router.get("/camaras", ...ver, camarasController.getCamaras);

// Por tipo: 1=preenfrío · 2=conservación. Solo operativas.
router.get("/tipo/:tipo", ...ver, camarasController.getCamarasByTipo);

// El controller valida el alcance sobre el resultado
router.get("/camara/:id_camara", ...ver, validarIdCamara, camarasController.getCamaraById);

// ---- Alta y edición ----
router.post("/registrarcamara", ...editar, validarCamara, camarasController.createCamara);

// El controller impide bajar la capacidad por debajo de lo que ya tiene dentro
router.put("/actualizarcamara/:id_camara", ...editar, validarIdCamara, validarCamara, camarasController.updateCamara);

export default router;
