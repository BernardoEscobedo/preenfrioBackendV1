import { Router } from "express";
import { evidenciasController } from "../controllers/evidencias.controller.js";
import {
    validarSolicitudCarga,
    validarConfirmacion,
    validarOrigen,
    validarIdEvidencia
} from "../middlewares/evidencias.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// EVIDENCIAS · FOTOS Y VIDEOS EN SHAREPOINT  ·  v3 permisos por usuario
// ============================================================================
// :origen = despachos | pulpeos. El permiso depende del origen:
//
//                 despachos              pulpeos
//   ver           despachos.ver          pulpeos.ver
//   subir         despachos.despachar    pulpeos.pulpear
//   eliminar      despachos.corregir     (solo admin, lo decide el controller)
//
// FLUJO DE CARGA (el archivo nunca pasa por este servidor)
//   1. POST /:origen/:id/sesion     → upload_url + token_carga
//   2. PUT directo a upload_url     → SharePoint devuelve el "id" del archivo
//   3. POST /confirmar              → { token_carga, item_id }
//
// ELIMINAR conserva las reglas extra del controller:
//   · despacho en borrador → con permiso
//   · despacho cerrado     → solo admin
//   · pulpeo               → solo admin
// ============================================================================

const PERMISOS = {
    ver: { despachos: "despachos.ver", pulpeos: "pulpeos.ver" },
    subir: { despachos: "despachos.despachar", pulpeos: "pulpeos.pulpear" },
    eliminar: { despachos: "despachos.corregir", pulpeos: null }
};

// Elige la clave según :origen y la pasa a requierePermiso. Va DESPUÉS de
// validarOrigen, así req.params.origen ya es válido. Si el origen no tiene
// clave (eliminar pulpeo), solo pasa el admin.
const permisoPorOrigen = (accion) => (req, res, next) => {
    const clave = PERMISOS[accion][req.params.origen] ?? "__solo_admin__";
    return requierePermiso(clave)(req, res, next);
};

// Paso 3: el origen viaja dentro del token de carga; basta con poder subir
// en cualquiera de los dos. El controller valida el token.
router.post(
    "/confirmar",
    verifyToken,
    requierePermiso("despachos.despachar", "pulpeos.pulpear"),
    cargarAlcance,
    validarConfirmacion,
    evidenciasController.confirmarCarga
);

// Enlace temporal para mostrar el archivo
router.get(
    "/:origen/archivo/:id_evidencia/url",
    verifyToken,
    validarOrigen,
    permisoPorOrigen("ver"),
    cargarAlcance,
    validarIdEvidencia,
    evidenciasController.obtenerUrl
);

router.delete(
    "/:origen/archivo/:id_evidencia",
    verifyToken,
    validarOrigen,
    permisoPorOrigen("eliminar"),
    cargarAlcance,
    validarIdEvidencia,
    evidenciasController.eliminar
);

// Evidencias de un despacho o de un pulpeo
router.get(
    "/:origen/:id",
    verifyToken,
    validarOrigen,
    permisoPorOrigen("ver"),
    cargarAlcance,
    validarIdEvidencia,
    evidenciasController.listar
);

// Paso 1: pedir la sesión de carga
//   body: { tipo_archivo, nombre_original, mime_type, tamano_bytes,
//           descripcion, id_pulpeo_detalle? }
router.post(
    "/:origen/:id/sesion",
    verifyToken,
    validarOrigen,
    permisoPorOrigen("subir"),
    cargarAlcance,
    validarIdEvidencia,
    validarSolicitudCarga,
    evidenciasController.crearSesion
);

export default router;
