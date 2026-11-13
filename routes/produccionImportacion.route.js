import { Router } from "express";
import { produccionImportacionController as c } from "../controllers/produccionImportacion.controller.js";
import {
    validarCargaImportacion,
    validarAsignacionCamara,
    validarFiltrosSinCamara
} from "../middlewares/produccionImportacion.middleware.js";
import { verifyToken, verifyCoordinador } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// PRODUCCIÓN · IMPORTACIÓN DESDE EXCEL Y ASIGNACIÓN DE PREENFRÍO
// Todo es coordinador+: aquí se carga el plan y se decide el preenfrío.
// ============================================================================
// Sin cargarAlcance: la producción importada todavía no tiene cámara, así
// que no pertenece a ninguna planta hasta que el coordinador la asigna.
//
//   GET   /catalogos       fincas, SKU y destinos para corregir filas
//   POST  /vista-previa    evalúa el Excel sin guardar
//   POST  /confirmar       guarda las filas ✅ y ⚠️ (sin cámara)
//   GET   /sin-camara      producción sin preenfrío (?semana ?fecha_empaque)
//   GET   /camaras         preenfríos operativos con su ocupación
//   PATCH /asignar-camara  { ids, id_camara }
//
// COORDINADORES DE TRANSPORTE (roles 5, 6 y 7)
//   No suben la producción del día: /catalogos, /vista-previa y /confirmar
//   les responden 403. Sí asignan preenfrío (o la dejan sin preenfrío para
//   despacho directo).
// ============================================================================

const ROLES_SIN_IMPORTAR = [5, 6, 7];

const sinCoordTransporte = (req, res, next) =>
    ROLES_SIN_IMPORTAR.includes(Number(req.id_role))
        ? res.status(403).json({
              error: "Tu rol no sube la producción del día; solo asigna preenfrío o despacho directo."
          })
        : next();

router.get("/catalogos", verifyToken, verifyCoordinador, sinCoordTransporte, c.getCatalogos);
router.post("/vista-previa", verifyToken, verifyCoordinador, sinCoordTransporte, validarCargaImportacion, c.vistaPrevia);
router.post("/confirmar", verifyToken, verifyCoordinador, sinCoordTransporte, validarCargaImportacion, c.confirmar);

router.get("/sin-camara", verifyToken, verifyCoordinador, validarFiltrosSinCamara, c.getSinCamara);
router.get("/camaras", verifyToken, verifyCoordinador, c.getCamaras);
router.patch("/asignar-camara", verifyToken, verifyCoordinador, validarAsignacionCamara, c.asignarCamara);

export default router;
