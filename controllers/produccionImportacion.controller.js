import { db } from "../database/connection.database.js";
import model from "../models/produccionImportacion.model.js";
import { evaluarFilas, marcarYaImportadas, resumir } from "../utils/importacionProduccion.js";

// ============================================================================
// PRODUCCIÓN · IMPORTACIÓN DESDE EXCEL Y ASIGNACIÓN DE PREENFRÍO
// ============================================================================
// FLUJO
//   1. El navegador lee el Excel y manda las filas tal cual vienen.
//   2. POST /vista-previa evalúa cada fila (✅ ⚠️ ❌ u omitida). No guarda.
//   3. El usuario elige destinos, corrige errores y decide lotes; cada
//      cambio vuelve a pedir la vista previa.
//   4. POST /confirmar vuelve a evaluar TODO dentro de una transacción y
//      guarda las filas ✅ y ⚠️, sin cámara.
//   5. El coordinador asigna preenfrío o conservación en PATCH /asignar-camara.
//      Lo que no se asigna sale directo de finca.
//
// LA CONFIRMACIÓN NO CONFÍA EN LA VISTA PREVIA
//   Entre una y otra puede cambiar un catálogo u otra persona puede subir el
//   mismo archivo. Se recalcula todo bajo un bloqueo, y si el número de
//   filas a guardar no coincide con el que vio el usuario, se le regresa la
//   vista previa nueva en lugar de guardar algo distinto.
// ============================================================================

const LOCK_IMPORTACION = [712026, 3];
const LOCK_FINCAS = 712027;
const ZONA_TEXTO = { 1: "Chiapas", 2: "Colima", 3: "Tabasco" };

// ----------------------------------------------------------------------------
// Sugerencias de finca: mismo código en otro productor y nombres parecidos
// ----------------------------------------------------------------------------
const PALABRAS_VACIAS = new Set(["EL", "LA", "LOS", "LAS", "DE", "DEL", "Y", "FINCA", "RANCHO", "PREDIO", "SAN", "SANTA"]);
const normalizarNombre = (t) =>
    String(t ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase()
        .replace(/[^A-Z0-9 ]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
const palabras = (t) => normalizarNombre(t).split(" ").filter((p) => p.length > 1 && !PALABRAS_VACIAS.has(p));

const parecido = (a, b) => {
    const na = normalizarNombre(a);
    const nb = normalizarNombre(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1;
    if (na.includes(nb) || nb.includes(na)) return 0.8;
    const pa = new Set(palabras(a));
    const pb = new Set(palabras(b));
    if (!pa.size || !pb.size) return 0;
    const comunes = [...pa].filter((p) => pb.has(p)).length;
    return comunes / Math.max(pa.size, pb.size);
};

const armarSugerencias = (fincas, { id_productor, codigo_finca, nombre }) =>
    fincas
        .map((f) => {
            const mismoCodigo = String(f.codigo_finca).toUpperCase() === codigo_finca;
            const mismoProductor = Number(f.id_productor) === id_productor;
            const similitud = nombre ? parecido(nombre, f.nombre) : 0;
            let motivo = null;
            if (mismoProductor && mismoCodigo) motivo = Number(f.estado) === 1 ? "misma" : "baja";
            else if (mismoCodigo && similitud >= 0.5) motivo = "mismo_codigo_y_nombre";
            else if (mismoCodigo) motivo = "mismo_codigo";
            else if (similitud >= 0.5) motivo = "nombre_parecido";
            if (!motivo) return null;
            const puntos =
                { misma: 100, baja: 90, mismo_codigo_y_nombre: 80, mismo_codigo: 50, nombre_parecido: 30 }[motivo] +
                similitud * 10 +
                (Number(f.estado) === 1 ? 2 : 0);
            return {
                id_finca: f.id_finca,
                codigo_finca: f.codigo_finca,
                nombre: f.nombre,
                zona: Number(f.zona),
                zona_texto: ZONA_TEXTO[Number(f.zona)] ?? "Sin zona",
                org_inv_nombre: f.org_inv_nombre || null,
                estado: Number(f.estado),
                id_productor: f.id_productor,
                codigo_productor: f.codigo_productor,
                nombre_productor: f.nombre_productor,
                productor_activo: Number(f.productor_estado) === 1,
                motivo,
                similitud: Math.round(similitud * 100),
                puntos
            };
        })
        .filter(Boolean)
        .sort((a, b) => b.puntos - a.puntos || a.codigo_productor.localeCompare(b.codigo_productor))
        .slice(0, 10)
        .map(({ puntos, ...resto }) => resto);

// GET /produccion-importacion/fincas-sugeridas?id_productor&codigo_finca&nombre
const sugerirFincas = async (req, res) => {
    try {
        const filtros = req.filtros;
        res.status(200).json(armarSugerencias(await model.getFincasParaSugerir(), filtros));
    } catch (error) {
        console.error("Error al sugerir fincas:", error);
        res.status(500).json({ error: "Error al buscar fincas parecidas" });
    }
};

// POST /produccion-importacion/fincas
// body: { id_productor, codigo_finca, nombre, zona, org_inv_nombre? }
// Si la finca (productor + código) ya existe dada de baja, se reactiva.
// Si ya existe activa, no se duplica.
const altaFinca = async (req, res) => {
    const d = req.body;
    const client = await db.connect();
    try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1, $2)", [LOCK_FINCAS, d.id_productor]);

        const productor = await model.getProductor(client, d.id_productor);
        if (!productor) {
            await client.query("ROLLBACK");
            return res.status(404).json({ error: "El productor no existe" });
        }
        if (Number(productor.estado) !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: `El productor ${productor.codigo_productor} está dado de baja: reactívalo primero` });
        }

        const existentes = await model.getFincaPorCodigo(client, d.id_productor, d.codigo_finca);
        const activa = existentes.find((f) => Number(f.estado) === 1);
        if (activa) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                error: `La finca ${productor.codigo_productor} ${d.codigo_finca} ya existe activa ("${activa.nombre}"): revalida el archivo`
            });
        }

        let mensaje;
        if (existentes.length) {
            await model.reactivarFinca(client, existentes[0].id_finca, d.org_inv_nombre);
            mensaje = `Finca ${productor.codigo_productor} ${d.codigo_finca} "${existentes[0].nombre}" reactivada`;
        } else {
            await model.crearFinca(client, d);
            mensaje = `Finca ${productor.codigo_productor} ${d.codigo_finca} "${d.nombre}" dada de alta en ${ZONA_TEXTO[d.zona]}`;
        }
        await client.query("COMMIT");

        res.status(201).json({
            mensaje,
            aviso: d.org_inv_nombre ? null : "Quedó sin organización de inventario: complétala en Catálogos › Fincas."
        });
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("Error al dar de alta la finca:", error);
        if (["23502", "23503", "23505", "23514", "P0001"].includes(error.code)) {
            return res.status(409).json({ error: `La BD rechazó la finca: ${error.message}` });
        }
        res.status(500).json({ error: "Error al dar de alta la finca" });
    } finally {
        client.release();
    }
};

const evaluar = async (ejecutor, filas, destinos) => {
    const catalogos = await model.getCatalogos(ejecutor);
    const resultados = evaluarFilas(filas, catalogos, destinos);
    const huellas = [...new Set(resultados.map((r) => r.huella).filter(Boolean))];
    const conteo = await model.contarHuellas(ejecutor, huellas);
    marcarYaImportadas(resultados, conteo);
    return { filas: resultados, ...resumir(resultados) };
};

// GET /api/preenfrio/produccion-importacion/catalogos
const getCatalogos = async (req, res) => {
    try {
        res.status(200).json(await model.getListasCorreccion());
    } catch (error) {
        console.error("Error al obtener catálogos de importación:", error);
        res.status(500).json({ error: "Error al obtener los catálogos" });
    }
};

// POST /api/preenfrio/produccion-importacion/vista-previa
// body: { filas: [...], destinos: { "CLAVE": id_cc } }
const vistaPrevia = async (req, res) => {
    try {
        const { filas, destinos } = req.body;
        res.status(200).json(await evaluar(db, filas, destinos));
    } catch (error) {
        console.error("Error en la vista previa:", error);
        res.status(500).json({ error: "Error al evaluar el archivo" });
    }
};

// POST /api/preenfrio/produccion-importacion/confirmar
// body: { filas, destinos, nombre_archivo, esperadas }
const confirmar = async (req, res) => {
    const { filas, destinos, nombre_archivo, esperadas } = req.body;
    const client = await db.connect();

    try {
        await client.query("BEGIN");
        // Dos personas subiendo el mismo archivo a la vez no deben duplicar
        await client.query("SELECT pg_advisory_xact_lock($1, $2)", LOCK_IMPORTACION);

        const evaluacion = await evaluar(client, filas, destinos);
        const aGuardar = evaluacion.filas.filter((r) => r.estado === "ok" || r.estado === "aviso");

        if (esperadas !== undefined && aGuardar.length !== esperadas) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                error: `La validación cambió desde la vista previa: ahora se guardarían ${aGuardar.length} fila(s), no ${esperadas}. Revisa la vista previa actualizada.`,
                vista_previa: evaluacion
            });
        }

        if (aGuardar.length === 0) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: "No hay filas listas para guardar", vista_previa: evaluacion });
        }

        // Equivalencias elegidas a mano: solo las de filas que se guardan
        const nuevas = new Map();
        for (const r of aGuardar) {
            if (r.destino.origen === "seleccion") nuevas.set(r.destino.clave, r.destino);
        }
        await model.guardarEquivalencias(client, [...nuevas.values()], req.id_usuario ?? null);

        const id_importacion = await model.crearImportacion(client, {
            nombre_archivo: nombre_archivo ?? null,
            filas_archivo: evaluacion.resumen.total,
            filas_insertadas: aGuardar.length,
            filas_omitidas: evaluacion.resumen.omitida,
            filas_con_error: evaluacion.resumen.error,
            id_usuario: req.id_usuario ?? null
        });

        const ids = await model.insertarFilas(
            client,
            aGuardar.map((r) => ({ ...r.datos, huella: r.huella })),
            id_importacion
        );

        await client.query("COMMIT");

        res.status(201).json({
            mensaje: `Se guardaron ${ids.length} línea(s) de producción. Falta asignarles preenfrío.`,
            id_importacion,
            insertadas: ids.length,
            omitidas: evaluacion.resumen.omitida,
            con_error: evaluacion.resumen.error,
            equivalencias_guardadas: nuevas.size
        });
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("Error al confirmar la importación:", error);
        if (["23503", "23514", "P0001"].includes(error.code)) {
            return res.status(409).json({ error: `La BD rechazó la carga: ${error.message}` });
        }
        res.status(500).json({ error: "Error al guardar la producción. No se guardó ninguna fila." });
    } finally {
        client.release();
    }
};

// GET /api/preenfrio/produccion-importacion/sin-camara?semana=41&fecha_empaque=2026-10-06
const getSinCamara = async (req, res) => {
    try {
        const { semana, fecha_empaque } = req.query;
        res.status(200).json(
            await model.getSinCamara({
                semana: semana ? Number(semana) : null,
                fecha_empaque: fecha_empaque || null
            })
        );
    } catch (error) {
        console.error("Error al obtener producción sin cámara:", error);
        res.status(500).json({ error: "Error al obtener la producción sin preenfrío" });
    }
};

// GET /api/preenfrio/produccion-importacion/camaras
const getCamaras = async (req, res) => {
    try {
        res.status(200).json(await model.getCamarasPreenfrio());
    } catch (error) {
        console.error("Error al obtener cámaras:", error);
        res.status(500).json({ error: "Error al obtener las cámaras" });
    }
};

// PATCH /api/preenfrio/produccion-importacion/asignar-camara
// body: { ids: [..], id_camara }
// Para quitar una cámara asignada por error: PATCH /produccion/:id/camara
// con id_camara null (bloqueado si ya hubo recepciones).
const asignarCamara = async (req, res) => {
    const { ids, id_camara } = req.body;
    const client = await db.connect();

    try {
        await client.query("BEGIN");

        const camara = await model.getCamaraById(client, id_camara);
        if (!camara) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: "La cámara indicada no existe" });
        }
        if (Number(camara.estado) !== 1) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: `"${camara.nombre_camara}" está fuera de servicio` });
        }
        // Preenfrío (1) o conservación (2). Una caja temporal no se planea.
        if (![1, 2].includes(Number(camara.tipo_camara))) {
            await client.query("ROLLBACK");
            return res.status(409).json({
                error: `"${camara.nombre_camara}" no es preenfrío ni conservación: no se le asigna producción`
            });
        }

        const filas = await model.getParaAsignar(client, ids);
        const problemas = [];
        if (filas.length !== ids.length) problemas.push(`${ids.length - filas.length} línea(s) no existen`);
        for (const f of filas) {
            if (Number(f.estado) === 0) problemas.push(`${f.codigo_lote} está cancelada`);
            else if (f.id_camara !== null) problemas.push(`${f.codigo_lote} ya tiene cámara asignada`);
            else if (f.recepciones > 0) problemas.push(`${f.codigo_lote} ya tiene recepciones`);
        }
        if (problemas.length) {
            await client.query("ROLLBACK");
            return res.status(409).json({ error: `No se asignó nada: ${problemas.slice(0, 5).join("; ")}` });
        }

        await model.asignarCamara(client, ids, id_camara);
        await client.query("COMMIT");

        const tarimas = filas.reduce((s, f) => s + Number(f.estiba_pallets ?? 0), 0);
        const avisos = [];
        if (tarimas > Number(camara.capacidad_max_tarimas)) {
            avisos.push(
                `Asignaste ${tarimas} tarimas y "${camara.nombre_camara}" recibe ${camara.capacidad_max_tarimas} por ciclo: el excedente esperará en cola.`
            );
        }

        res.status(200).json({
            mensaje: `${ids.length} línea(s) (${tarimas} tarimas) asignadas a "${camara.nombre_camara}"`,
            asignadas: ids.length,
            tarimas,
            avisos
        });
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("Error al asignar cámara:", error);
        res.status(500).json({ error: "Error al asignar la cámara" });
    } finally {
        client.release();
    }
};

export const produccionImportacionController = {
    sugerirFincas,
    altaFinca,
    getCatalogos,
    vistaPrevia,
    confirmar,
    getSinCamara,
    getCamaras,
    asignarCamara
};
