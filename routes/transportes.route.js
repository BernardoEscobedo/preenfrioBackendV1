import { Router } from "express";
import { transportesController } from "../controllers/transportes.controller.js";
import transportesModel from "../models/transportes.model.js";
import {
    validarTransporte,
    validarIdTransporte
} from "../middlewares/transportes.middleware.js";
import { conservarCampos } from "../middlewares/conservar.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// TRANSPORTES (línea + operador + tracto + caja)  ·  v3 permisos por usuario
//   ver     cat_transportes.ver  ó  despachos.ver / costos.ver
//   editar  cat_transportes.editar
//   baja    cat_transportes.baja
// ============================================================================
// Sin cargarAlcance: trabaja para todas las plantas.
// La lectura también la abren los módulos que usan este catálogo en sus
// dropdowns.
//
// Duplicado = combinación de los 4 IDs. Con despachos no se cambia la combinación (409 + trg_proteger_transporte_asignado).
//
// FILTROS DEL LISTADO
//   ?estado=1   ?completos=1 (dropdown de despacho)   ?id_linea_fletera=3   ?buscar=texto
// ============================================================================

const ver = [verifyToken, requierePermiso("cat_transportes.ver", "despachos.ver", "costos.ver")];
const editar = [verifyToken, requierePermiso("cat_transportes.editar")];
const baja = [verifyToken, requierePermiso("cat_transportes.baja")];

// ---- Consultas ----
router.get("/", ...ver, transportesController.getTransportes);
router.get("/:id", ...ver, validarIdTransporte, transportesController.getTransporteById);

// ---- Alta y edición ----
router.post("/", ...editar, validarTransporte, transportesController.createTransporte);

// conservarCampos va ANTES del validador: si el formulario no manda
// 'estado', se conserva el actual en vez de reactivar el registro.
router.put(
    "/:id",
    ...editar,
    validarIdTransporte,
    conservarCampos(transportesModel.getTransporteById, ["estado"]),
    validarTransporte,
    transportesController.updateTransporte
);

// ---- Baja lógica ----
router.delete("/:id", ...baja, validarIdTransporte, transportesController.bajaTransporte);
router.patch("/:id/reactivar", ...baja, validarIdTransporte, transportesController.reactivarTransporte);

export default router;
