import { Router } from "express";
import { operadoresController } from "../controllers/operadores.controller.js";
import operadoresModel from "../models/operadores.model.js";
import {
    validarOperador,
    validarIdOperador
} from "../middlewares/operadores.middleware.js";
import { conservarCampos } from "../middlewares/conservar.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// OPERADORES  ·  v3 permisos por usuario
//   ver     cat_operadores.ver  ó  despachos.ver / costos.ver / cat_transportes.ver
//   editar  cat_operadores.editar
//   baja    cat_operadores.baja
// ============================================================================
// Sin cargarAlcance: trabaja para todas las plantas.
// La lectura también la abren los módulos que usan este catálogo en sus
// dropdowns.
//
// El duplicado se mide por celular.
//
// FILTROS DEL LISTADO
//   ?estado=1   ?id_linea_fletera=3   ?buscar=texto (nombre, celular o línea)
// ============================================================================

const ver = [verifyToken, requierePermiso("cat_operadores.ver", "despachos.ver", "costos.ver", "cat_transportes.ver")];
const editar = [verifyToken, requierePermiso("cat_operadores.editar")];
const baja = [verifyToken, requierePermiso("cat_operadores.baja")];

// ---- Consultas ----
router.get("/", ...ver, operadoresController.getOperadores);
router.get("/:id", ...ver, validarIdOperador, operadoresController.getOperadorById);

// ---- Alta y edición ----
router.post("/", ...editar, validarOperador, operadoresController.createOperador);

// conservarCampos va ANTES del validador: si el formulario no manda
// 'estado', se conserva el actual en vez de reactivar el registro.
router.put(
    "/:id",
    ...editar,
    validarIdOperador,
    conservarCampos(operadoresModel.getOperadorById, ["estado"]),
    validarOperador,
    operadoresController.updateOperador
);

// ---- Baja lógica ----
router.delete("/:id", ...baja, validarIdOperador, operadoresController.bajaOperador);
router.patch("/:id/reactivar", ...baja, validarIdOperador, operadoresController.reactivarOperador);

export default router;
