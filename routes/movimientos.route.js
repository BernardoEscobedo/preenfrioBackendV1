import { Router } from "express";
import { movimientosController } from "../controllers/movimientos.controller.js";
import { movimientoBloqueController } from "../controllers/movimientoBloque.controller.js";
import { validarTrasladoBloque } from "../middlewares/movimientoBloque.middleware.js";
import {
    validarMovimiento,
    validarReversa,
    validarIdMovimiento
} from "../middlewares/movimientos.middleware.js";
import {
    cargarAlcance,
    validarCamaraEnAlcance
} from "../middlewares/alcance.middleware.js";
import { verifyToken, verifyAdmin, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// MOVIMIENTOS DE INVENTARIO  ·  v3 permisos por usuario
//   movimientos.ver       consultas
//   movimientos.mover     trasladar (bloque o lote) a conservación
//   movimientos.revertir  movimiento inverso (vía oficial de corrección)
//   admin                 borrado físico (vía excepcional)
// ============================================================================
//   tipo 1 = ingreso a preenfrío        lo genera la recepción
//   tipo 2 = preenfrío → conservación   ← lo ÚNICO que crea este módulo
//   tipo 3 = salida por despacho        lo genera el detalle de despachos
//
// ---- EL ALCANCE ----
//   cargarAlcance             filtra la lectura (OR sobre origen y destino)
//   validarCamaraEnAlcance    valida la cámara DESTINO del body
//   El controller valida la cámara ORIGEN (sale de id_ocupacion_origen).
//
// ---- DOS VÍAS DE CORRECCIÓN, Y NO SON EQUIVALENTES ----
//   POST /:id/revertir  crea el inverso; la bitácora conserva las dos filas
//   DELETE /:id         borra la fila (el trigger devuelve la fruta), pero
//                       también la evidencia. Solo para capturas que nunca
//                       debieron existir.
// ============================================================================

const con = (clave) => [verifyToken, requierePermiso(clave), cargarAlcance];
const ver = con("movimientos.ver");
const mover = con("movimientos.mover");

// ---- Consultas ----  (prefijos fijos ANTES de "/:id")
// Fruta en PREENFRÍO candidata a conservación, por criticidad.  ?id_camara=1
router.get("/trasladables", ...ver, movimientosController.getTrasladables);
//   ?fecha_desde=   ?fecha_hasta=
router.get("/resumen", ...ver, movimientosController.getResumen);
// "¿Por dónde pasó esta fruta?" ante un reclamo
router.get("/trazabilidad/:id_produccion", ...ver, movimientosController.getTrazabilidad);
//   ?tipo_movimiento=2   ?id_produccion=5   ?id_camara=1   ?buscar=texto
router.get("/", ...ver, movimientosController.getMovimientos);
router.get("/:id", ...ver, validarIdMovimiento, movimientosController.getMovimientoById);

// ---- ⭐ Trasladar un BLOQUE (completo o parcial) ----
//   body: { id_bloque, id_tarimas: [..], id_camara_destino,
//           fecha_movimiento?, hora_movimiento?, temperatura?, observaciones? }
router.post(
    "/bloque",
    ...mover,
    validarTrasladoBloque,
    validarCamaraEnAlcance("body", "id_camara_destino"),
    movimientoBloqueController.trasladarBloque
);

// ---- Traslado por lote (solo fruta que NO está en un bloque) ----
// ⚠️ Dispara trg_sync_ocupacion_movimiento. El controller valida antes que
// no se mueva más de lo que hay.
router.post(
    "/",
    ...mover,
    validarMovimiento,
    validarCamaraEnAlcance("body", "id_camara_destino"),
    movimientosController.createMovimiento
);

// ---- ⭐ Revertir · LA VÍA OFICIAL ----
// Motivo obligatorio. No revierte dos veces, ni tipo 1/3, ni fruta que ya
// se movió del destino.
router.post("/:id/revertir", ...con("movimientos.revertir"), validarIdMovimiento, validarReversa, movimientosController.revertirMovimiento);

// ---- Eliminar · VÍA EXCEPCIONAL (solo admin, con motivo) ----
router.delete("/:id", verifyToken, verifyAdmin, cargarAlcance, validarIdMovimiento, movimientosController.deleteMovimiento);

export default router;
