import { Router } from "express";
import { empleadosController } from "../controllers/empleados.controller.js";
import { validarEmpleado, validarIdEmpleado } from "../middlewares/empleados.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// EMPLEADOS  ·  v3 permisos por usuario
//   cat_empleados.ver     consultas
//   cat_empleados.editar  alta y edición
//   cat_empleados.baja    vive en /bajas/empleados (deshabilita la cuenta)
// ============================================================================
// Sin cargarAlcance: el personal es de toda la empresa.
// ============================================================================

const ver = [verifyToken, requierePermiso("cat_empleados.ver")];
const editar = [verifyToken, requierePermiso("cat_empleados.editar")];

// Incluye a los dados de baja al final: es la pantalla del catálogo.
router.get("/empleados", ...ver, empleadosController.getEmpleados);

// Empleados ACTIVOS sin cuenta: alimenta el dropdown del alta de usuarios
router.get("/sinusuario", ...ver, empleadosController.getSinUsuario);

router.get("/empleado/:id", ...ver, validarIdEmpleado, empleadosController.getEmpleadoById);
router.post("/registrarempleado", ...editar, validarEmpleado, empleadosController.createEmpleado);
router.put("/actualizarempleado/:id", ...editar, validarIdEmpleado, validarEmpleado, empleadosController.updateEmpleado);

export default router;
