import { db } from "../database/connection.database.js";
import { zonasActuales } from "../utils/contextoZona.js";

// ============================================================================
// COSTOS DE TRANSPORTE · coordinación de transporte
// ============================================================================
// El costo del viaje se captura DESPUÉS de que el despacho sale (estado 2).
// El id_flete es la OC.
//
//   Por capturar   despachos cerrados sin flete con fruta (tipo 1) activo
//   Fletes         lo ya capturado: capturado (1), por autorizar (2),
//                  autorizado (3), rechazado (4), cancelado (0) y
//                  "por revisar" (requiere_revision: el despacho cambió)
//
// Tipos de flete:
//   1 con fruta (ligado al despacho; tarifa por zona + CEDIS + unidad)
//   2 vacío · 3 materiales (no planeados, sin despacho)
//   4 viaje adicional (LOCAL, etc.) colgado del principal, con su propia OC
//
// Presupuesto: lo pone la BD (trg_fletes_despacho). Desviación y estado:
// trg_fletes_desviacion (viaje + gastos adicionales contra la tarifa).
//
// ZONA: zonasActuales() limita al usuario a su zona (null = todas).
// Fechas como texto 'AAAA-MM-DD' para no arrastrar desfases de zona horaria.
// ============================================================================

export const ESTADOS_EDITABLES = [1, 2, 4];

// ----------------------------------------------------------------------------
// Catálogos
// ----------------------------------------------------------------------------
const getCatalogos = async () => {
    const z = zonasActuales();
    const [lineas, conceptos, motivos, relaciones, n1, zonas, cedis] = await Promise.all([
        db.query(`SELECT id_linea_fletera, razon_social FROM lineas_fleteras WHERE estado = 1 ORDER BY razon_social`),
        db.query(
            `SELECT id_concepto, nombre FROM tarifas_conceptos
             WHERE estado = 1 AND es_viaje = 0 ORDER BY orden, nombre`
        ),
        db.query(
            `SELECT id_motivo, nivel, nombre FROM motivos_desviacion
             WHERE estado = 1 AND nivel IN (2, 3) ORDER BY nivel, nombre`
        ),
        db.query(`SELECT id_padre, id_hijo FROM motivos_relacion`),
        db.query(`SELECT id_motivo, clave FROM motivos_desviacion WHERE clave IN ('fuera_presupuesto', 'no_planeado')`),
        db.query(`SELECT id_zona, nombre FROM zonas WHERE estado = 1 AND ($1::INT[] IS NULL OR id_zona = ANY($1)) ORDER BY id_zona`, [z]),
        db.query(`SELECT id_cc, cliente, cedis, acronimo FROM cedis_cliente WHERE estado = 1 ORDER BY acronimo, cliente, cedis`)
    ]);
    const clave = Object.fromEntries(n1.rows.map((r) => [r.clave, r.id_motivo]));
    return {
        lineas_fleteras: lineas.rows,
        conceptos: conceptos.rows,
        motivos: motivos.rows,
        relaciones: relaciones.rows,
        id_motivo_fuera_presupuesto: clave.fuera_presupuesto ?? null,
        id_motivo_no_planeado: clave.no_planeado ?? null,
        zonas: zonas.rows,
        cedis: cedis.rows,
        zona_fija: z && z.length === 1 ? z[0] : null
    };
};

// ----------------------------------------------------------------------------
// Despachos por capturar
// ----------------------------------------------------------------------------
// Zona del despacho = zona de las fincas de su fruta. Si lleva fruta de más
// de una zona se marca (la BD no deja ligarle un solo flete).
// oc_borrador: la fruta trae una OC planeada en Colima (borrador): no se
// captura otra para no duplicar.
const SQL_DESPACHOS = `
    WITH base AS (
        SELECT d.id_despacho, d.folio_despacho, d.estado, d.fecha_despacho, d.hora_salida, d.id_cc,
               d.cantidad_tarimas, d.cantidad_cajas, d.cita, d.orden_venta, d.fecha_cita,
               t.id_linea_fletera, t.tipo_unidad, lf.razon_social,
               cc.cliente, cc.cedis, cc.acronimo AS acronimo_cc,
               z.zonas, z.id_zona
        FROM despachos d
        JOIN transportes t           ON t.id_transporte = d.id_transporte
        LEFT JOIN lineas_fleteras lf ON lf.id_linea_fletera = t.id_linea_fletera
        JOIN cedis_cliente cc        ON cc.id_cc = d.id_cc
        JOIN LATERAL (
            SELECT COUNT(DISTINCT fi.zona)::INT AS zonas, MIN(fi.zona) AS id_zona
            FROM despachos_detalle dd
            JOIN produccion p ON p.id_produccion = dd.id_produccion
            JOIN fincas fi    ON fi.id_finca     = p.id_finca
            WHERE dd.id_despacho = d.id_despacho
        ) z ON z.zonas > 0
        WHERE __FILTRO__
    )
    SELECT b.id_despacho, b.folio_despacho, b.estado,
           to_char(b.fecha_despacho, 'YYYY-MM-DD') AS fecha_despacho, b.hora_salida,
           b.id_cc, b.cliente, b.cedis, b.acronimo_cc,
           b.cantidad_tarimas, b.cantidad_cajas, b.cita, b.orden_venta,
           to_char(b.fecha_cita, 'YYYY-MM-DD') AS fecha_cita,
           b.id_linea_fletera, b.razon_social, b.tipo_unidad,
           b.zonas, b.id_zona, zn.nombre AS zona,
           tr.id_tarifa, tr.monto AS tarifa,
           (SELECT string_agg(DISTINCT fx.id_flete::TEXT, ', ')
            FROM despachos_detalle dd
            JOIN produccion p ON p.id_produccion = dd.id_produccion
            JOIN fletes fx    ON fx.id_flete = p.id_flete AND fx.estado = 5
            WHERE dd.id_despacho = b.id_despacho) AS oc_borrador,
           EXISTS (SELECT 1 FROM fletes f
                   WHERE f.id_despacho = b.id_despacho AND f.tipo = 1 AND f.estado <> 0) AS con_flete
    FROM base b
    LEFT JOIN zonas zn ON zn.id_zona = b.id_zona
    LEFT JOIN LATERAL (
        SELECT id_tarifa, monto FROM tarifas_rutas
        WHERE id_zona = b.id_zona AND id_cc = b.id_cc AND tipo_unidad = COALESCE(b.tipo_unidad, 1)
          AND vigente_desde <= b.fecha_despacho
          AND (vigente_hasta IS NULL OR vigente_hasta >= b.fecha_despacho)
        ORDER BY vigente_desde DESC LIMIT 1
    ) tr ON TRUE
`;

const getPendientes = async ({ desde = null, hasta = null, buscar = null }) =>
    (
        await db.query(
            SQL_DESPACHOS.replace(
                "__FILTRO__",
                `d.estado = 2
                 AND NOT EXISTS (SELECT 1 FROM fletes f
                                 WHERE f.id_despacho = d.id_despacho AND f.tipo = 1 AND f.estado <> 0)
                 AND ($2::DATE IS NULL OR d.fecha_despacho >= $2)
                 AND ($3::DATE IS NULL OR d.fecha_despacho <= $3)`
            ) +
                `
            WHERE ($1::INT[] IS NULL OR b.id_zona = ANY($1))
              AND ($4::TEXT IS NULL OR concat_ws(' ', b.folio_despacho, b.cliente, b.cedis, b.acronimo_cc,
                                                 b.razon_social, b.cita, b.orden_venta) ILIKE '%' || $4 || '%')
            ORDER BY b.fecha_despacho, b.folio_despacho
            LIMIT 500`,
            [zonasActuales(), desde, hasta, buscar]
        )
    ).rows;

// Un despacho (para capturar o para la cita), bloqueado
const getDespacho = async (c, id_despacho) => {
    await c.query(`SELECT id_despacho FROM despachos WHERE id_despacho = $1 FOR UPDATE`, [id_despacho]);
    return (await c.query(SQL_DESPACHOS.replace("__FILTRO__", "d.id_despacho = $1"), [id_despacho])).rows[0];
};

// ----------------------------------------------------------------------------
// Fletes capturados
// ----------------------------------------------------------------------------
const SELECT_FLETE = `
    SELECT v.*,
           to_char(v.fecha, 'YYYY-MM-DD') AS fecha_txt,
           d.cita, d.orden_venta, to_char(d.fecha_cita, 'YYYY-MM-DD') AS fecha_cita_txt,
           COALESCE((SELECT json_agg(json_build_object(
                        'id_concepto', fc.id_concepto, 'nombre', tc.nombre,
                        'monto', fc.monto, 'comentario', fc.comentario)
                      ORDER BY fc.id_flete_concepto)
                     FROM fletes_conceptos fc
                     JOIN tarifas_conceptos tc ON tc.id_concepto = fc.id_concepto
                     WHERE fc.id_flete = v.id_flete), '[]'::json) AS conceptos,
           COALESCE((SELECT json_agg(json_build_object(
                        'id_flete', a.id_flete, 'id_linea_fletera', a.id_linea_fletera,
                        'razon_social', la.razon_social, 'tipo_unidad', a.tipo_unidad,
                        'monto_viaje', a.monto_viaje, 'id_motivo_n2', a.id_motivo_n2,
                        'id_motivo_n3', a.id_motivo_n3, 'justificacion', a.justificacion,
                        'estado', a.estado)
                      ORDER BY a.id_flete)
                     FROM fletes a
                     JOIN lineas_fleteras la ON la.id_linea_fletera = a.id_linea_fletera
                     WHERE a.id_flete_principal = v.id_flete AND a.tipo = 4 AND a.estado <> 0), '[]'::json) AS adicionales
    FROM vw_fletes v
    LEFT JOIN despachos d ON d.id_despacho = v.id_despacho
`;

// estado: 'activos' (1, 2, 4) · 'corregir' (rechazados y por revisar) · 'todos' · '0'..'4'
const getFletes = async ({ estado = "activos", desde = null, hasta = null, buscar = null }) =>
    (
        await db.query(
            `${SELECT_FLETE}
             WHERE v.tipo IN (1, 2, 3) AND v.estado <> 5
               AND ($1::INT[] IS NULL OR v.id_zona = ANY($1))
               AND (CASE $2::TEXT
                        WHEN 'todos'    THEN TRUE
                        WHEN 'activos'  THEN v.estado IN (1, 2, 4)
                        WHEN 'corregir' THEN v.estado = 4 OR (v.requiere_revision = 1 AND v.estado <> 0)
                        ELSE v.estado::TEXT = $2::TEXT
                    END)
               AND ($3::DATE IS NULL OR v.fecha >= $3)
               AND ($4::DATE IS NULL OR v.fecha <= $4)
               AND ($5::TEXT IS NULL OR concat_ws(' ', v.id_flete, v.folio_despacho, v.cliente, v.cedis,
                                                  v.acronimo_cc, v.razon_social, d.cita, d.orden_venta) ILIKE '%' || $5 || '%')
             ORDER BY v.fecha DESC, v.id_flete DESC
             LIMIT 500`,
            [zonasActuales(), estado, desde, hasta, buscar]
        )
    ).rows;

const getFlete = async (ejecutor, id) =>
    (await ejecutor.query(`${SELECT_FLETE} WHERE v.id_flete = $1`, [id])).rows[0];

const getResumen = async () =>
    (
        await db.query(
            `SELECT COUNT(*) FILTER (WHERE estado = 2)::INT AS por_autorizar,
                    COUNT(*) FILTER (WHERE estado = 4)::INT AS rechazados,
                    COUNT(*) FILTER (WHERE requiere_revision = 1 AND estado <> 0)::INT AS por_revisar,
                    COUNT(*) FILTER (WHERE estado = 3)::INT AS autorizados
             FROM fletes
             WHERE tipo IN (1, 2, 3) AND estado <> 5
               AND ($1::INT[] IS NULL OR id_zona = ANY($1))`,
            [zonasActuales()]
        )
    ).rows[0];

// ----------------------------------------------------------------------------
// Validaciones de catálogo (dentro de la transacción)
// ----------------------------------------------------------------------------
const getTarifa = async (c, id_zona, id_cc, tipo_unidad, fecha) =>
    (
        await c.query(
            `SELECT id_tarifa, monto FROM tarifas_rutas
             WHERE id_zona = $1 AND id_cc = $2 AND tipo_unidad = $3
               AND vigente_desde <= $4 AND (vigente_hasta IS NULL OR vigente_hasta >= $4)
             ORDER BY vigente_desde DESC LIMIT 1`,
            [id_zona, id_cc, tipo_unidad, fecha]
        )
    ).rows[0] ?? null;

const getIdMotivoN1 = async (c, clave) =>
    (await c.query(`SELECT id_motivo FROM motivos_desviacion WHERE clave = $1`, [clave])).rows[0]?.id_motivo ?? null;

const getHijosMotivo = async (c, id_padre) =>
    (await c.query(`SELECT id_hijo FROM motivos_relacion WHERE id_padre = $1`, [id_padre])).rows.map((r) => Number(r.id_hijo));

const getNivelesMotivos = async (c, ids) =>
    (await c.query(`SELECT id_motivo, nivel FROM motivos_desviacion WHERE estado = 1 AND id_motivo = ANY($1::INT[])`, [ids])).rows;

const getConceptosActivos = async (c, ids) =>
    (
        await c.query(
            `SELECT id_concepto FROM tarifas_conceptos WHERE estado = 1 AND es_viaje = 0 AND id_concepto = ANY($1::INT[])`,
            [ids]
        )
    ).rows.map((r) => Number(r.id_concepto));

const getLineasActivas = async (c, ids) =>
    (
        await c.query(`SELECT id_linea_fletera FROM lineas_fleteras WHERE estado = 1 AND id_linea_fletera = ANY($1::INT[])`, [ids])
    ).rows.map((r) => Number(r.id_linea_fletera));

const existeZona = async (c, id) => Boolean((await c.query(`SELECT 1 FROM zonas WHERE id_zona = $1 AND estado = 1`, [id])).rowCount);
const existeCedis = async (c, id) =>
    Boolean((await c.query(`SELECT 1 FROM cedis_cliente WHERE id_cc = $1 AND estado = 1`, [id])).rowCount);

// ----------------------------------------------------------------------------
// Escritura
// ----------------------------------------------------------------------------
const bloquearFlete = async (c, id) =>
    (
        await c.query(
            `SELECT id_flete, tipo, estado, requiere_revision, id_despacho, id_zona, presupuesto,
                    to_char(fecha, 'YYYY-MM-DD') AS fecha
             FROM fletes WHERE id_flete = $1 FOR UPDATE`,
            [id]
        )
    ).rows[0];

const insertarFlete = async (c, d) =>
    (
        await c.query(
            `INSERT INTO fletes
                 (tipo, id_despacho, id_flete_principal, id_zona, id_cc, id_linea_fletera, tipo_unidad,
                  fecha, monto_viaje, id_motivo_n2, id_motivo_n3, justificacion,
                  estado, requiere_revision, id_usuario)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 1, 0, $13)
             RETURNING id_flete`,
            [
                d.tipo,
                d.id_despacho ?? null,
                d.id_flete_principal ?? null,
                d.id_zona ?? null,
                d.id_cc ?? null,
                d.id_linea_fletera ?? null,
                d.tipo_unidad ?? null,
                d.fecha,
                d.monto_viaje,
                d.id_motivo_n2 ?? null,
                d.id_motivo_n3 ?? null,
                d.justificacion ?? null,
                d.id_usuario ?? null
            ]
        )
    ).rows[0];

// Guarda viaje y motivos. Se llama DESPUÉS de los gastos adicionales: el
// trigger recalcula la desviación con ellos y decide el estado.
const guardarPrincipal = async (c, id, d) =>
    (
        await c.query(
            `UPDATE fletes
             SET monto_viaje = $2, id_motivo_n2 = $3, id_motivo_n3 = $4, justificacion = $5,
                 requiere_revision = 0, id_usuario = $6
             WHERE id_flete = $1
             RETURNING estado, presupuesto`,
            [id, d.monto_viaje, d.id_motivo_n2, d.id_motivo_n3, d.justificacion, d.id_usuario ?? null]
        )
    ).rows[0];

// Datos del viaje de un no planeado (vacío / materiales)
const guardarViajeNoPlaneado = (c, id, d) =>
    c.query(
        `UPDATE fletes SET id_zona = $2, id_cc = $3, id_linea_fletera = $4, tipo_unidad = $5, fecha = $6
         WHERE id_flete = $1`,
        [id, d.id_zona, d.id_cc, d.id_linea_fletera, d.tipo_unidad, d.fecha]
    );

const reemplazarConceptos = async (c, id_flete, conceptos) => {
    await c.query(`DELETE FROM fletes_conceptos WHERE id_flete = $1`, [id_flete]);
    for (const k of conceptos) {
        await c.query(`INSERT INTO fletes_conceptos (id_flete, id_concepto, monto, comentario) VALUES ($1, $2, $3, $4)`, [
            id_flete,
            k.id_concepto,
            k.monto,
            k.comentario
        ]);
    }
};

// Viajes adicionales (tipo 4) activos del principal
const getIdsAdicionales = async (c, id_principal) =>
    (
        await c.query(
            `SELECT id_flete FROM fletes WHERE id_flete_principal = $1 AND tipo = 4 AND estado <> 0 FOR UPDATE`,
            [id_principal]
        )
    ).rows.map((r) => Number(r.id_flete));

const actualizarAdicional = (c, id, fecha, a, id_usuario) =>
    c.query(
        `UPDATE fletes
         SET id_linea_fletera = $2, tipo_unidad = $3, fecha = $4, monto_viaje = $5,
             id_motivo_n2 = $6, id_motivo_n3 = $7, justificacion = $8, id_usuario = $9
         WHERE id_flete = $1 AND tipo = 4 AND estado IN (1, 2, 4)`,
        [id, a.id_linea_fletera, a.tipo_unidad, fecha, a.monto_viaje, a.id_motivo_n2, a.id_motivo_n3, a.justificacion, id_usuario ?? null]
    );

const cancelarFletes = async (c, ids, id_usuario) => {
    if (!ids.length) return;
    await c.query(`UPDATE fletes SET estado = 0, id_usuario = $2 WHERE id_flete = ANY($1::INT[]) AND estado <> 3`, [
        ids,
        id_usuario ?? null
    ]);
};

const actualizarCita = (c, id_despacho, cita, orden_venta) =>
    c.query(`UPDATE despachos SET cita = $2, orden_venta = $3 WHERE id_despacho = $1`, [id_despacho, cita, orden_venta]);

const costosTransporteModel = {
    getCatalogos,
    getPendientes,
    getDespacho,
    getFletes,
    getFlete,
    getResumen,
    getTarifa,
    getIdMotivoN1,
    getHijosMotivo,
    getNivelesMotivos,
    getConceptosActivos,
    getLineasActivas,
    existeZona,
    existeCedis,
    bloquearFlete,
    insertarFlete,
    guardarPrincipal,
    guardarViajeNoPlaneado,
    reemplazarConceptos,
    getIdsAdicionales,
    actualizarAdicional,
    cancelarFletes,
    actualizarCita
};

export default costosTransporteModel;
