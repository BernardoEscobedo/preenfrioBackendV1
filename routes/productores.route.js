import { Router } from "express";
import { productoresController } from "../controllers/productores.controller.js";
import productoresModel from "../models/productores.model.js";
import {
    validarProductor,
    validarIdProductor
} from "../middlewares/productores.middleware.js";
import { conservarCampos } from "../middlewares/conservar.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// PRODUCTORES  ·  v3 permisos por usuario
//   ver     cat_productores.ver  ó  produccion.ver / produccion.importar
//   editar  cat_productores.editar
//   baja    cat_productores.baja
// ============================================================================
// Sin cargarAlcance: un productor no pertenece a un preenfrío.
//
// codigo_productor aporta 2 de los 15 dígitos del código de lote: editarlo
// cambia el lote de toda la fruta de ese productor.
//
// Ojo: el filtro es ?estado, no ?activo (desde la v2.2).
// ============================================================================

const ver = [verifyToken, requierePermiso("cat_productores.ver", "produccion.ver", "produccion.importar")];
const editar = [verifyToken, requierePermiso("cat_productores.editar")];
const baja = [verifyToken, requierePermiso("cat_productores.baja")];

// ---- Consultas ----   ?estado=1   ?buscar=texto
router.get("/", ...ver, productoresController.getProductores);
router.get("/:id", ...ver, validarIdProductor, productoresController.getProductorById);

// ---- Alta y edición ----
router.post("/", ...editar, validarProductor, productoresController.createProductor);

// El alias { activo: "estado" } respeta a los clientes viejos.
router.put(
    "/:id",
    ...editar,
    validarIdProductor,
    conservarCampos(productoresModel.getProductorById, ["estado"], { activo: "estado" }),
    validarProductor,
    productoresController.updateProductor
);

// ---- Baja lógica ----  fincas y produccion referencian esta tabla
router.delete("/:id", ...baja, validarIdProductor, productoresController.bajaProductor);
router.patch("/:id/reactivar", ...baja, validarIdProductor, productoresController.reactivarProductor);

export default router;
