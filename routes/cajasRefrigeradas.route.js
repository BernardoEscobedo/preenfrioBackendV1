import { Router } from "express";
import { cajasRefrigeradasController } from "../controllers/cajasRefrigeradas.controller.js";
import cajasRefrigeradasModel from "../models/cajasRefrigeradas.model.js";
import {
    validarCajaRefrigerada,
    validarIdCajaRefrigerada
} from "../middlewares/cajasRefrigeradas.middleware.js";
import { conservarCampos } from "../middlewares/conservar.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// CAJAS REFRIGERADAS  ·  v3 permisos por usuario
//   ver     cat_cajas.ver  ó  despachos.ver / costos.ver / cat_transportes.ver
//   editar  cat_cajas.editar
//   baja    cat_cajas.baja
// ============================================================================
// Sin cargarAlcance: trabaja para todas las plantas.
// La lectura también la abren los módulos que usan este catálogo en sus
// dropdowns.
//
// El duplicado se mide por placas. La inocuidad va por despacho (PATCH /despachos/:id/inocuidad).
//
// FILTROS DEL LISTADO
//   ?estado=1   ?id_linea_fletera=3   ?buscar=texto (placas, número económico o línea)
// ============================================================================

const ver = [verifyToken, requierePermiso("cat_cajas.ver", "despachos.ver", "costos.ver", "cat_transportes.ver")];
const editar = [verifyToken, requierePermiso("cat_cajas.editar")];
const baja = [verifyToken, requierePermiso("cat_cajas.baja")];

// ---- Consultas ----
router.get("/", ...ver, cajasRefrigeradasController.getCajas);
router.get("/:id", ...ver, validarIdCajaRefrigerada, cajasRefrigeradasController.getCajaById);

// ---- Alta y edición ----
router.post("/", ...editar, validarCajaRefrigerada, cajasRefrigeradasController.createCaja);

// conservarCampos va ANTES del validador: si el formulario no manda
// 'estado', se conserva el actual en vez de reactivar el registro.
router.put(
    "/:id",
    ...editar,
    validarIdCajaRefrigerada,
    conservarCampos(cajasRefrigeradasModel.getCajaById, ["estado"]),
    validarCajaRefrigerada,
    cajasRefrigeradasController.updateCaja
);

// ---- Baja lógica ----
router.delete("/:id", ...baja, validarIdCajaRefrigerada, cajasRefrigeradasController.bajaCaja);
router.patch("/:id/reactivar", ...baja, validarIdCajaRefrigerada, cajasRefrigeradasController.reactivarCaja);

export default router;
