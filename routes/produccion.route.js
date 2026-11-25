import { Router } from "express";
import { produccionController } from "../controllers/produccion.controller.js";
import produccionModel from "../models/produccion.model.js";
import {
    validarProduccion,
    validarReasignacion,
    validarIdProduccion
} from "../middlewares/produccion.middleware.js";
import { conservarCampos } from "../middlewares/conservar.middleware.js";
import {
    cargarAlcance,
    validarCamaraEnAlcance
} from "../middlewares/alcance.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// PRODUCCIÓN  ·  v3 permisos por usuario
//   produccion.ver             consultas
//   produccion.editar          crear, editar, cancelar y reactivar líneas
//   produccion.asignar_camara  reasignar cámara
// ============================================================================
// El permiso dice QUÉ puede hacer; cargarAlcance dice EN QUÉ CÁMARAS.
//   cargarAlcance                  → filtra la LECTURA en el SQL
//   validarCamaraEnAlcance("body") → revisa el id_camara del body antes de
//                                    escribir (NULL = CEDA directo, pasa)
//
// FILTROS DEL LISTADO
//   ?semana=38   ?estado=1   ?id_camara=1   ?id_finca=3   ?id_cc=5
//   ?fecha_desde=2026-09-14&fecha_hasta=2026-09-20
//   ?buscar=texto   código de lote, finca, cliente o acrónimo
// ============================================================================

// En el PUT, si el formulario no los manda, se conservan los actuales. Sin
// esto, id_camara pasaba a NULL (CEDA directo) y fecha_entrega se perdía.
const CAMPOS_OPCIONALES = [
    "transito",
    "fecha_entrega",
    "comentarios",
    "id_camara",
    "cajas_procesadas",
    "estiba_pallets"
];

const ver = [verifyToken, requierePermiso("produccion.ver"), cargarAlcance];
const editar = [verifyToken, requierePermiso("produccion.editar"), cargarAlcance];
const asignar = [verifyToken, requierePermiso("produccion.asignar_camara"), cargarAlcance];

// ---- Consultas ----  ("/resumen" va ANTES de "/:id")
router.get("/resumen", ...ver, produccionController.getResumenSemana);
router.get("/", ...ver, produccionController.getProduccion);
router.get("/:id", ...ver, validarIdProduccion, produccionController.getProduccionById);

// ---- Alta y edición ----
// El controller valida además que el productor sea el dueño de la finca.
router.post("/", ...editar, validarProduccion, validarCamaraEnAlcance("body"), produccionController.createProduccion);

// conservarCampos va ANTES del validador y de validarCamaraEnAlcance: así
// ambos trabajan sobre los valores finales que se van a guardar.
router.put(
    "/:id",
    ...editar,
    validarIdProduccion,
    conservarCampos(produccionModel.getProduccionById, CAMPOS_OPCIONALES),
    validarProduccion,
    validarCamaraEnAlcance("body"),
    produccionController.updateProduccion
);

// ---- Reasignación de cámara ----
// El controller la bloquea si la producción ya recibió fruta.
router.patch(
    "/:id/camara",
    ...asignar,
    validarIdProduccion,
    validarReasignacion,
    validarCamaraEnAlcance("body"),
    produccionController.reasignarCamara
);

// ---- Cancelación (estado = 0, no borra la fila) ----
router.delete("/:id", ...editar, validarIdProduccion, produccionController.cancelarProduccion);
router.patch("/:id/reactivar", ...editar, validarIdProduccion, produccionController.reactivarProduccion);

export default router;
