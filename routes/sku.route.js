import { Router } from "express";
import { skuController } from "../controllers/sku.controller.js";
import skuModel from "../models/sku.model.js";
import { validarSku, validarIdSku } from "../middlewares/sku.middleware.js";
import { conservarCampos } from "../middlewares/conservar.middleware.js";
import { verifyToken, verifyAdmin, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// SKU DE PRODUCTO TERMINADO  ·  v3 permisos por usuario
//   ver       cat_sku.ver  ó  módulos que lo usan en dropdowns
//   editar    cat_sku.editar
//   baja      cat_sku.baja      DELETE /:id           (lógica, estado = 0)
//   eliminar  admin             DELETE /:id/eliminar  (física, excepcional)
// ============================================================================
// "cajas_por_tarima" ya es COLUMNA de sku_pt (48 general · 42 Plantain ·
// 54 Japón · 0 granel). La usa el armado de bloques como tope por tarima.
// "total_producciones": dice si el SKU admite borrado físico.
//
// FILTROS   ?estado=1   ?turno=1   ?calidad=PRIMERA   ?buscar=texto
// ============================================================================

const ver = [
    verifyToken,
    requierePermiso("cat_sku.ver", "produccion.ver", "produccion.importar", "recepciones.ver", "despachos.ver", "pulpeos.ver")
];
const editar = [verifyToken, requierePermiso("cat_sku.editar")];
const baja = [verifyToken, requierePermiso("cat_sku.baja")];

// ---- Consultas ----
router.get("/", ...ver, skuController.getSkus);
router.get("/:id", ...ver, validarIdSku, skuController.getSkuById);

// ---- Alta y edición ----
// Duplicado: código + calidad.
router.post("/", ...editar, validarSku, skuController.createSku);

// conservarCampos: si el formulario no manda 'turno', 'estado' o
// 'cajas_por_tarima', se conservan los actuales. Sin él, un SKU de turno 2
// regresaba a turno 1 y cambiaba el último dígito de los lotes siguientes.
router.put(
    "/:id",
    ...editar,
    validarIdSku,
    conservarCampos(skuModel.getSkuById, ["turno", "estado", "cajas_por_tarima"]),
    validarSku,
    skuController.updateSku
);

// ---- Baja lógica (vía normal) ----
router.delete("/:id", ...baja, validarIdSku, skuController.bajaSku);
router.patch("/:id/reactivar", ...baja, validarIdSku, skuController.reactivarSku);

// ---- Borrado físico (solo admin) ----  rechazado si hay producciones
router.delete("/:id/eliminar", verifyToken, verifyAdmin, validarIdSku, skuController.deleteSku);

export default router;
