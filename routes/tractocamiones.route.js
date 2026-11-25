import { Router } from "express";
import { tractocamionesController } from "../controllers/tractocamiones.controller.js";
import tractocamionesModel from "../models/tractocamiones.model.js";
import {
    validarTractocamion,
    validarIdTractocamion
} from "../middlewares/tractocamiones.middleware.js";
import { conservarCampos } from "../middlewares/conservar.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// TRACTOCAMIONES  ·  v3 permisos por usuario
//   ver     cat_tractos.ver  ó  despachos.ver / costos.ver / cat_transportes.ver
//   editar  cat_tractos.editar
//   baja    cat_tractos.baja
// ============================================================================
// Sin cargarAlcance: trabaja para todas las plantas.
// La lectura también la abren los módulos que usan este catálogo en sus
// dropdowns.
//
// El duplicado se mide por placas, ignorando guiones y espacios.
//
// FILTROS DEL LISTADO
//   ?estado=1   ?id_linea_fletera=3   ?buscar=texto (placas, número económico o línea)
// ============================================================================

const ver = [verifyToken, requierePermiso("cat_tractos.ver", "despachos.ver", "costos.ver", "cat_transportes.ver")];
const editar = [verifyToken, requierePermiso("cat_tractos.editar")];
const baja = [verifyToken, requierePermiso("cat_tractos.baja")];

// ---- Consultas ----
router.get("/", ...ver, tractocamionesController.getTractocamiones);
router.get("/:id", ...ver, validarIdTractocamion, tractocamionesController.getTractocamionById);

// ---- Alta y edición ----
router.post("/", ...editar, validarTractocamion, tractocamionesController.createTractocamion);

// conservarCampos va ANTES del validador: si el formulario no manda
// 'estado', se conserva el actual en vez de reactivar el registro.
router.put(
    "/:id",
    ...editar,
    validarIdTractocamion,
    conservarCampos(tractocamionesModel.getTractocamionById, ["estado"]),
    validarTractocamion,
    tractocamionesController.updateTractocamion
);

// ---- Baja lógica ----
router.delete("/:id", ...baja, validarIdTractocamion, tractocamionesController.bajaTractocamion);
router.patch("/:id/reactivar", ...baja, validarIdTractocamion, tractocamionesController.reactivarTractocamion);

export default router;
