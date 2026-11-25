import { Router } from "express";
import { lineasFleterasController } from "../controllers/lineasFleteras.controller.js";
import lineasFleterasModel from "../models/lineasFleteras.model.js";
import {
    validarLineaFletera,
    validarIdLineaFletera
} from "../middlewares/lineasFleteras.middleware.js";
import { conservarCampos } from "../middlewares/conservar.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// LÍNEAS FLETERAS  ·  v3 permisos por usuario
//   ver     cat_lineas.ver  ó  despachos.ver / costos.ver / cat_transportes.ver
//   editar  cat_lineas.editar
//   baja    cat_lineas.baja
// ============================================================================
// Sin cargarAlcance: trabaja para todas las plantas.
// La lectura también la abren los módulos que usan este catálogo en sus
// dropdowns.
//
// El duplicado se mide por RFC, ignorando espacios y guiones.
//
// FILTROS DEL LISTADO
//   ?estado=1   ?buscar=texto (razón social, RFC o teléfono)
// ============================================================================

const ver = [verifyToken, requierePermiso("cat_lineas.ver", "despachos.ver", "costos.ver", "cat_transportes.ver")];
const editar = [verifyToken, requierePermiso("cat_lineas.editar")];
const baja = [verifyToken, requierePermiso("cat_lineas.baja")];

// ---- Consultas ----
router.get("/", ...ver, lineasFleterasController.getLineas);
router.get("/:id", ...ver, validarIdLineaFletera, lineasFleterasController.getLineaById);

// ---- Alta y edición ----
router.post("/", ...editar, validarLineaFletera, lineasFleterasController.createLinea);

// conservarCampos va ANTES del validador: si el formulario no manda
// 'estado', se conserva el actual en vez de reactivar el registro.
router.put(
    "/:id",
    ...editar,
    validarIdLineaFletera,
    conservarCampos(lineasFleterasModel.getLineaById, ["estado"]),
    validarLineaFletera,
    lineasFleterasController.updateLinea
);

// ---- Baja lógica ----
router.delete("/:id", ...baja, validarIdLineaFletera, lineasFleterasController.bajaLinea);
router.patch("/:id/reactivar", ...baja, validarIdLineaFletera, lineasFleterasController.reactivarLinea);

export default router;
