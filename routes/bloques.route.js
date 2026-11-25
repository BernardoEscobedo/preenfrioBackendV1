import { Router } from "express";
import { bloquesController } from "../controllers/bloques.controller.js";
import {
    validarBloque,
    validarLineaBloque,
    validarIdBloque,
    validarIdDetalleBloque
} from "../middlewares/bloques.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";
import { verifyToken, verifyAdmin, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// BLOQUES FÍSICOS  ·  v3 permisos por usuario
//   pulpeos.ver           consultas
//   pulpeos.armar_bloque  armar, editar, componer, desarmar y rearmar
//   admin                 borrado físico
// ============================================================================
// Un bloque es el montón de tarimas que se pulpea como unidad.
//
// ⚠️ LOS TOTALES LOS DERIVA UN TRIGGER (trg_recalcular_totales_bloque):
//   el backend nunca escribe cantidad_tarimas ni cantidad_cajas.
//
// EL ALCANCE SE RESUELVE POR EL CONTENIDO: bloques_fruta no tiene
// id_camara. Al agregar una línea la cámara sale de la producción, así que
// la valida el controller.
// ============================================================================

const ver = [verifyToken, requierePermiso("pulpeos.ver"), cargarAlcance];
const armar = [verifyToken, requierePermiso("pulpeos.armar_bloque"), cargarAlcance];

// ---- Consultas ----   ?estado=1   ?fecha_desde=   ?fecha_hasta=   ?buscar=B001
router.get("/", ...ver, bloquesController.getBloques);
// Con su composición y la bandera mezcla_procesos
router.get("/:id", ...ver, validarIdBloque, bloquesController.getBloqueById);

// ---- Encabezado ----
router.post("/", ...armar, validarBloque, bloquesController.createBloque);
router.put("/:id", ...armar, validarIdBloque, validarBloque, bloquesController.updateBloque);

// ---- Composición ----
// Bloqueada si el bloque ya salió en un despacho. UNIQUE(id_bloque,
// id_produccion): si llegan más tarimas del mismo lote, se edita la línea.
router.post("/:id/lineas", ...armar, validarIdBloque, validarLineaBloque, bloquesController.agregarLinea);
router.put("/:id/lineas/:id_detalle", ...armar, validarIdBloque, validarIdDetalleBloque, validarLineaBloque, bloquesController.actualizarLinea);
router.delete("/:id/lineas/:id_detalle", ...armar, validarIdBloque, validarIdDetalleBloque, bloquesController.quitarLinea);

// ---- Desarmar (baja lógica) ----  los pulpeos se conservan
router.delete("/:id", ...armar, validarIdBloque, bloquesController.desarmarBloque);
router.patch("/:id/rearmar", ...armar, validarIdBloque, bloquesController.rearmarBloque);

// ---- Borrado físico (solo admin) ----
// El controller lo rechaza si hay pulpeos o líneas de despacho.
router.delete("/:id/eliminar", verifyToken, verifyAdmin, cargarAlcance, validarIdBloque, bloquesController.deleteBloque);

export default router;
