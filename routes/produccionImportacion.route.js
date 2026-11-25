import { Router } from "express";
import { produccionImportacionController as c } from "../controllers/produccionImportacion.controller.js";
import {
    validarCargaImportacion,
    validarAsignacionCamara,
    validarFiltrosSinCamara,
    validarSugerenciaFinca,
    validarAltaFinca
} from "../middlewares/produccionImportacion.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";
import { cargarAlcance } from "../middlewares/alcance.middleware.js";

const router = Router();

// ============================================================================
// PRODUCCIÓN · IMPORTACIÓN DESDE EXCEL Y ASIGNACIÓN DE CÁMARA  ·  v3
//   produccion.importar        subir el Excel y dar de alta la finca faltante
//   produccion.asignar_camara  asignar cámara o dejar para despacho directo
// ============================================================================
// v3 · SE RETIRA sinCoordTransporte (roles 5, 6 y 7 fijos en código).
//   Ahora un coordinador de transporte simplemente NO tiene
//   'produccion.importar' y sí 'produccion.asignar_camara'. Lo decide el
//   admin en la pantalla de permisos.
//
// ZONA: /sin-camara, /camaras y /asignar-camara pasan por cargarAlcance.
// La importación no se filtra por zona: la zona sale de la finca.
//
//   GET   /catalogos         fincas, SKU y destinos para corregir filas
//   POST  /vista-previa      evalúa el Excel sin guardar
//   POST  /confirmar         guarda las filas ✅ y ⚠️ (sin cámara)
//   GET   /fincas-sugeridas  fincas parecidas a la que falta
//   POST  /fincas            alta (o reactivación) de la finca del Excel
//   GET   /sin-camara        producción sin cámara (?semana ?fecha_empaque)
//   GET   /camaras           preenfríos y conservaciones con su ocupación
//   PATCH /asignar-camara    { ids, id_camara }
// ============================================================================

const importar = [verifyToken, requierePermiso("produccion.importar")];
const asignar = [verifyToken, requierePermiso("produccion.asignar_camara"), cargarAlcance];

// ---- Importación ----
router.get("/catalogos", ...importar, c.getCatalogos);
router.post("/vista-previa", ...importar, validarCargaImportacion, c.vistaPrevia);
router.post("/confirmar", ...importar, validarCargaImportacion, c.confirmar);

// ---- Fincas que faltan en el Excel ----
router.get("/fincas-sugeridas", ...importar, validarSugerenciaFinca, c.sugerirFincas);
router.post("/fincas", ...importar, validarAltaFinca, c.altaFinca);

// ---- Asignación de cámara (filtrada por zona) ----
router.get("/sin-camara", ...asignar, validarFiltrosSinCamara, c.getSinCamara);
router.get("/camaras", ...asignar, c.getCamaras);
router.patch("/asignar-camara", ...asignar, validarAsignacionCamara, c.asignarCamara);

export default router;
