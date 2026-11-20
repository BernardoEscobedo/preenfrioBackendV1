import { Router } from "express";
import { produccionImportacionController as c } from "../controllers/produccionImportacion.controller.js";
import {
    validarCargaImportacion,
    validarAsignacionCamara,
    validarFiltrosSinCamara,
    validarSugerenciaFinca,
    validarAltaFinca
} from "../middlewares/produccionImportacion.middleware.js";
import { verifyToken, verifyCoordinador } from "../middlewares/jwt.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";

const router = Router();

// ============================================================================
// PRODUCCIÓN · IMPORTACIÓN DESDE EXCEL Y ASIGNACIÓN DE CÁMARA
// Todo es coordinador+: aquí se carga el plan y se decide la cámara.
// ============================================================================
// ZONA: /sin-camara, /camaras y /asignar-camara pasan por cargarAlcance.
// Así cada usuario ve y asigna solo la producción y las cámaras de SU zona
// (Chiapas, Colima o Tabasco). Admin, gerente y analista ven todas.
//
// La importación (/catalogos, /vista-previa, /confirmar) no se filtra por
// zona: el Excel trae la producción de la finca y la zona sale de la finca.
//
//   GET   /catalogos       fincas, SKU y destinos para corregir filas
//   POST  /vista-previa    evalúa el Excel sin guardar
//   POST  /confirmar       guarda las filas ✅ y ⚠️ (sin cámara)
//   GET   /sin-camara      producción sin cámara (?semana ?fecha_empaque)
//   GET   /camaras         preenfríos y conservaciones con su ocupación
//   PATCH /asignar-camara  { ids, id_camara }
//   GET   /fincas-sugeridas  fincas parecidas a la que falta (?id_productor ?codigo_finca ?nombre)
//   POST  /fincas            alta (o reactivación) de la finca que trae el Excel
//
// COORDINADORES DE TRANSPORTE (roles 5, 6 y 7)
//   No suben la producción del día: /catalogos, /vista-previa y /confirmar
//   les responden 403. Sí asignan cámara (o la dejan sin cámara para
//   despacho directo).
// ============================================================================

const ROLES_SIN_IMPORTAR = [5, 6, 7];

const sinCoordTransporte = (req, res, next) =>
    ROLES_SIN_IMPORTAR.includes(Number(req.id_role))
        ? res.status(403).json({
              error: "Tu rol no sube la producción del día; solo asigna cámara o despacho directo."
          })
        : next();

// ---- Importación ----
router.get("/catalogos", verifyToken, verifyCoordinador, sinCoordTransporte, c.getCatalogos);
router.post("/vista-previa", verifyToken, verifyCoordinador, sinCoordTransporte, validarCargaImportacion, c.vistaPrevia);
router.post("/confirmar", verifyToken, verifyCoordinador, sinCoordTransporte, validarCargaImportacion, c.confirmar);

// ---- Fincas que faltan en el Excel ----
router.get("/fincas-sugeridas", verifyToken, verifyCoordinador, sinCoordTransporte, validarSugerenciaFinca, c.sugerirFincas);
router.post("/fincas", verifyToken, verifyCoordinador, sinCoordTransporte, validarAltaFinca, c.altaFinca);

// ---- Asignación de cámara (filtrada por zona) ----
router.get("/sin-camara", verifyToken, verifyCoordinador, cargarAlcance, validarFiltrosSinCamara, c.getSinCamara);
router.get("/camaras", verifyToken, verifyCoordinador, cargarAlcance, c.getCamaras);
router.patch("/asignar-camara", verifyToken, verifyCoordinador, cargarAlcance, validarAsignacionCamara, c.asignarCamara);

export default router;
