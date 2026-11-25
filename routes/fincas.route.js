import { Router } from "express";
import { fincasController } from "../controllers/fincas.controller.js";
import fincasModel from "../models/fincas.model.js";
import { validarFinca, validarIdFinca } from "../middlewares/fincas.middleware.js";
import { conservarCampos } from "../middlewares/conservar.middleware.js";
import { verifyToken, requierePermiso } from "../middlewares/jwt.middleware.js";

const router = Router();

// ============================================================================
// FINCAS  ·  v3 permisos por usuario
//   ver     cat_fincas.ver  ó  produccion.ver / produccion.importar
//   editar  cat_fincas.editar
//   baja    cat_fincas.baja
// ============================================================================
// Sin cargarAlcance: la finca es el ORIGEN de la fruta.
//
// fincas.zona define la LETRA INICIAL del código de lote (1→A Chiapas ·
// 2→B Colima · 3→C Tabasco) y codigo_finca aporta otros 3 dígitos. Un error
// aquí no avisa: los lotes salen mal y se descubre semanas después.
//
// FILTROS   ?id_productor=3   ?zona=1   ?estado=1   ?buscar=texto
// ============================================================================

const ver = [verifyToken, requierePermiso("cat_fincas.ver", "produccion.ver", "produccion.importar")];
const editar = [verifyToken, requierePermiso("cat_fincas.editar")];
const baja = [verifyToken, requierePermiso("cat_fincas.baja")];

// ---- Consultas ----
router.get("/", ...ver, fincasController.getFincas);
router.get("/:id", ...ver, validarIdFinca, fincasController.getFincaById);

// ---- Alta y edición ----
// El controller verifica productor activo y código único por productor
router.post("/", ...editar, validarFinca, fincasController.createFinca);

router.put(
    "/:id",
    ...editar,
    validarIdFinca,
    conservarCampos(fincasModel.getFincaById, ["estado"]),
    validarFinca,
    fincasController.updateFinca
);

// ---- Baja lógica ----  produccion.id_finca sigue apuntando aquí
router.delete("/:id", ...baja, validarIdFinca, fincasController.bajaFinca);
router.patch("/:id/reactivar", ...baja, validarIdFinca, fincasController.reactivarFinca);

export default router;
