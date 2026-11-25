import { Router } from "express";
import { cedisController } from "../controllers/cedis.controller.js";
import cedisModel from "../models/cedis.model.js";
import { validarCedis, validarIdCedis } from "../middlewares/cedis.middleware.js";
import { conservarCampos } from "../middlewares/conservar.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// CEDIS / CLIENTE  ·  v3 permisos por usuario
//   ver     cat_cedis.ver  ó  módulos que lo usan en dropdowns
//   editar  cat_cedis.editar
//   baja    cat_cedis.baja
// ============================================================================
// Sin cargarAlcance: un cliente es el DESTINO de la fruta.
//
// 'acronimo' es la llave que cruza con el Excel de planeación semanal:
// cambiarlo rompe el enlace con las hojas que ya circulan.
//
// FILTROS DEL LISTADO   ?estado=1   ?buscar=texto
// ============================================================================

const ver = [
    verifyToken,
    requierePermiso("cat_cedis.ver", "produccion.ver", "produccion.importar", "despachos.ver", "costos.ver", "cat_tarifas.ver")
];
const editar = [verifyToken, requierePermiso("cat_cedis.editar")];
const baja = [verifyToken, requierePermiso("cat_cedis.baja")];

// ---- Consultas ----
router.get("/", ...ver, cedisController.getCedis);

// Búsqueda por la llave de negocio (la usa la importación del Excel).
// Va ANTES de "/:id".
router.get("/acronimo/:acronimo", ...ver, cedisController.getByAcronimo);

router.get("/:id", ...ver, validarIdCedis, cedisController.getCedisById);

// ---- Alta y edición ----
// Duplicados: el acrónimo y la pareja cliente + cedis.
router.post("/", ...editar, validarCedis, cedisController.createCedis);

// conservarCampos va ANTES del validador: si el formulario no manda
// 'estado', se conserva el actual en vez de reactivar el destino.
router.put(
    "/:id",
    ...editar,
    validarIdCedis,
    conservarCampos(cedisModel.getCedisById, ["estado"]),
    validarCedis,
    cedisController.updateCedis
);

// ---- Baja lógica ----  produccion.id_cc y despachos.id_cc siguen apuntando aquí
router.delete("/:id", ...baja, validarIdCedis, cedisController.bajaCedis);
router.patch("/:id/reactivar", ...baja, validarIdCedis, cedisController.reactivarCedis);

export default router;
