import { Router } from "express";
import { usuariosController } from "../controllers/usuarios.controller.js";
import {
    validarUsuarioNuevo,
    validarUsuarioEdicion,
    validarIdUsuario
} from "../middlewares/usuarios.middleware.js";
import { validarMotivoBaja } from "../middlewares/bajas.middleware.js";
import { verifyToken, verifyAdmin } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// USUARIOS  ·  todo reservado al ADMINISTRADOR (usuarios.es_admin)
// ============================================================================
// v3: también /roles pasa a admin. El rol ya no da permisos: solo es el
// puesto que se muestra, y únicamente lo usa esta pantalla.
//
// Los permisos, zonas y cámaras de cada usuario se asignan en
// /api/preenfrio/permisos/usuarios/:id.
//
// DESHABILITAR ES LA VÍA NORMAL DE BAJA y exige motivo: queda en el
// historial (GET /bajas/historial). El borrado físico solo prospera con
// cuentas creadas por error, sin registros.
// ============================================================================

const admin = [verifyToken, verifyAdmin];

// ---- Consultas ----
router.get("/usuarios", ...admin, usuariosController.getUsuarios);
router.get("/roles", ...admin, usuariosController.getRoles);

// Usuarios habilitados que no son admin y no tienen zona de trabajo
router.get("/sincamaras", ...admin, usuariosController.getSinCamaras);

router.get("/usuario/:id", ...admin, validarIdUsuario, usuariosController.getUsuarioById);

// ---- Alta y edición ----
router.post("/registrarusuario", ...admin, validarUsuarioNuevo, usuariosController.createUsuario);
router.put("/actualizarusuario/:id", ...admin, validarIdUsuario, validarUsuarioEdicion, usuariosController.updateUsuario);

// ---- Habilitar / deshabilitar (quedan en el historial) ----
// body: { motivo }  obligatorio al deshabilitar, opcional al habilitar
router.patch("/deshabilitar/:id", ...admin, validarIdUsuario, validarMotivoBaja(), usuariosController.deshabilitarUsuario);
router.patch("/habilitar/:id", ...admin, validarIdUsuario, validarMotivoBaja(false), usuariosController.habilitarUsuario);
router.patch("/resetpassword/:id", ...admin, validarIdUsuario, usuariosController.resetPassword);

// Borrado físico: solo altas por error sin registros asociados
router.delete("/eliminarusuario/:id", ...admin, validarIdUsuario, usuariosController.deleteUsuario);

// ============================================================================
// ZONA DE TRABAJO — qué cámaras ve cada usuario
// ============================================================================
router.get("/zonatrabajo/:id", ...admin, validarIdUsuario, usuariosController.getZonaTrabajo);
router.post("/zonatrabajo/:id", ...admin, validarIdUsuario, usuariosController.guardarZonaTrabajo);
router.post("/zonatrabajo/:id/camara", ...admin, validarIdUsuario, usuariosController.asignarCamara);
router.delete("/zonatrabajo/:id/camara/:id_camara", ...admin, validarIdUsuario, usuariosController.quitarCamara);

export default router;
