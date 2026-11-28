import { db } from "../database/connection.database.js";
import { zonasActuales } from "../utils/contextoZona.js";

// ============================================================================
// DESPACHO POR TARIMA DE BLOQUE, A GRANEL Y DIRECTO DE FINCA
// ============================================================================
// Tres orígenes de fruta para el asistente de despacho:
//
//   · TARIMA de bloque: la tarima física armada en una cámara, completa,
//     media o mixta. Sube entera.
//   · A GRANEL / SIN BLOQUE: fruta RECIBIDA en una cámara (preenfrío o
//     conservación) que no está armada en bloques (CEDA, granel). Sale por
//     cajas desde sus montones (ocupaciones), los más antiguos primero.
//   · DIRECTO de finca (origen 2): producción sin cámara asignada, nunca
//     recibida. Se despacha por cajas contra lo planeado.
//
// Cada lote trae su fecha_entrega de Producción: el asistente la usa como
// fecha de cita del despacho.
//
// ZONA: todo se filtra además por la zona de la finca contra la del usuario
// (utils/contextoZona.js). Admin, gerente y analista ven todas.
//
// Las consultas de escritura reciben el CLIENTE de la transacción del
// despacho completo.
// ============================================================================

const zona = () => process.env.ZONA_HORARIA || "America/Mexico_City";

// Condición de zona sobre una producción (alias pz/fz para no chocar)
const ZONA_PRODUCCION = (columnaProduccion, param) => `
    ($${param}::INT[] IS NULL OR EXISTS (
        SELECT 1 FROM produccion pz JOIN fincas fz ON fz.id_finca = pz.id_finca
        WHERE pz.id_produccion = ${columnaProduccion} AND fz.zona = ANY($${param})
    ))`;

// ----------------------------------------------------------------------------
// Tarimas disponibles para despachar
// ----------------------------------------------------------------------------
// Tarimas activas de bloques armados en las cámaras del alcance. Por defecto
// solo las TARIMAS que llevan fruta del cliente (aunque el bloque sea mixto):
// las de otro cliente se ocultan y se cuentan en ocultas_bloque. Una tarima
// mixta (cliente + otro) sí se muestra: sube entera y pide confirmar.
// Con "todos" se ven todas.
// Zona: la tarima debe llevar fruta de fincas de la zona del usuario.
const getTarimasDisponibles = async (id_cc, todos, camaras = null) =>
    (await db.query(
        `
        SELECT
            b.id_bloque, b.codigo_bloque, b.posiciones,
            t.id_tarima, t.posicion, t.id_camara, c.nombre_camara, c.tipo_camara,
            ROUND(EXTRACT(EPOCH FROM ((now() AT TIME ZONE $4) - t.fecha_hora_ingreso)) / 3600, 1) AS horas,
            up.temperatura_promedio AS ultima_temperatura,
            l.lotes,
            l.cajas::INT AS cajas,
            l.fecha_empaque,
            l.del_cliente,
            CASE WHEN $2::BOOLEAN THEN 0 ELSE (
                SELECT COUNT(*)::INT FROM bloques_tarimas t3
                WHERE t3.id_bloque = b.id_bloque AND t3.estado = 1
                  AND ($3::INT[] IS NULL OR t3.id_camara = ANY($3))
                  AND NOT EXISTS (
                      SELECT 1 FROM bloques_tarimas_detalle d3
                      JOIN produccion p3 ON p3.id_produccion = d3.id_produccion
                      WHERE d3.id_tarima = t3.id_tarima AND p3.id_cc = $1)
            ) END AS ocultas_bloque
        FROM bloques_tarimas t
        JOIN bloques_fruta b ON b.id_bloque = t.id_bloque
        JOIN camaras c       ON c.id_camara = t.id_camara
        JOIN LATERAL (
            SELECT
                json_agg(json_build_object(
                    'id_produccion', d.id_produccion,
                    'cantidad_cajas', d.cantidad_cajas,
                    'codigo_lote', p.codigo_lote,
                    'codigo_sku', s.codigo_sku,
                    'calidad_sku', s.calidad,
                    'codigo_finca', f.codigo_finca,
                    'nombre_finca', f.nombre,
                    'codigo_productor', po.codigo_productor,
                    'id_cc', p.id_cc,
                    'acronimo_cc', cc.acronimo,
                    'fecha_empaque', p.fecha_empaque,
                    'fecha_entrega', p.fecha_entrega
                ) ORDER BY d.cantidad_cajas DESC, d.id_detalle) AS lotes,
                SUM(d.cantidad_cajas) AS cajas,
                MIN(p.fecha_empaque) AS fecha_empaque,
                BOOL_OR(p.id_cc = $1) AS del_cliente,
                BOOL_OR($5::INT[] IS NULL OR f.zona = ANY($5)) AS de_la_zona
            FROM bloques_tarimas_detalle d
            JOIN produccion p          ON p.id_produccion = d.id_produccion
            LEFT JOIN sku_pt s         ON s.id_sku        = p.id_sku
            LEFT JOIN fincas f         ON f.id_finca      = p.id_finca
            LEFT JOIN productores po   ON po.id_productor = p.id_productor
            LEFT JOIN cedis_cliente cc ON cc.id_cc        = p.id_cc
            WHERE d.id_tarima = t.id_tarima
        ) l ON l.lotes IS NOT NULL
        LEFT JOIN LATERAL (
            SELECT p.temperatura_promedio FROM pulpeos p
            WHERE p.id_tarima = t.id_tarima AND p.estado = 1
            ORDER BY p.fecha_hora DESC, p.id_pulpeo DESC LIMIT 1
        ) up ON TRUE
        WHERE t.estado = 1 AND b.estado = 1 AND c.estado = 1
          AND l.de_la_zona
          AND ($3::INT[] IS NULL OR t.id_camara = ANY($3))
          AND ($2::BOOLEAN OR l.del_cliente)
        ORDER BY l.fecha_empaque NULLS LAST, b.codigo_bloque, t.posicion
        `,
        [id_cc, todos, camaras, zona(), zonasActuales()]
    )).rows;

// Resumen de la fruta del cliente en cámara que NO está armada en bloques.
// (Se conserva por compatibilidad; el detalle lo da getGranelDisponible.)
const getSinBloque = async (id_cc, camaras = null) =>
    (await db.query(
        `
        WITH inv AS (
            SELECT v.id_camara, v.id_produccion, SUM(v.cajas_disponibles)::INT AS cajas
            FROM vw_inventario_disponible v
            WHERE v.id_cc = $1 AND v.id_produccion IS NOT NULL
              AND ($2::INT[] IS NULL OR v.id_camara = ANY($2))
              AND ${ZONA_PRODUCCION("v.id_produccion", 3)}
            GROUP BY v.id_camara, v.id_produccion
        ),
        blo AS (
            SELECT t.id_camara, d.id_produccion, SUM(d.cantidad_cajas)::INT AS cajas
            FROM bloques_tarimas t
            JOIN bloques_fruta b ON b.id_bloque = t.id_bloque
            JOIN bloques_tarimas_detalle d ON d.id_tarima = t.id_tarima
            WHERE t.estado = 1 AND b.estado = 1
            GROUP BY t.id_camara, d.id_produccion
        )
        SELECT COUNT(*)::INT AS lotes,
               COALESCE(SUM(inv.cajas - COALESCE(blo.cajas, 0)), 0)::INT AS cajas
        FROM inv
        LEFT JOIN blo ON blo.id_camara = inv.id_camara AND blo.id_produccion = inv.id_produccion
        WHERE inv.cajas - COALESCE(blo.cajas, 0) > 0
        `,
        [id_cc, camaras, zonasActuales()]
    )).rows[0];

// ----------------------------------------------------------------------------
// A granel / sin bloque (fruta RECIBIDA en cámara que no está en bloques)
// ----------------------------------------------------------------------------
// Por cámara y lote: lo que hay en la cámara menos lo que ya está armado en
// tarimas de bloque. Por defecto solo la del cliente; con "todos", la de
// cualquier cliente. Siempre de la zona y del alcance de cámaras.
const getGranelDisponible = async (id_cc, todos, camaras = null) =>
    (await db.query(
        `
        WITH inv AS (
            SELECT v.id_camara, v.nombre_camara, v.id_produccion,
                   MIN(v.codigo_lote)      AS codigo_lote,
                   MIN(v.codigo_sku)       AS codigo_sku,
                   MIN(v.calidad_sku)      AS calidad_sku,
                   MIN(v.codigo_finca)     AS codigo_finca,
                   MIN(v.nombre_finca)     AS nombre_finca,
                   MIN(v.codigo_productor) AS codigo_productor,
                   MIN(v.id_cc)            AS id_cc,
                   MIN(v.cliente)          AS cliente,
                   MIN(v.cedis)            AS cedis,
                   MIN(v.acronimo_cc)      AS acronimo_cc,
                   MIN(v.fecha_empaque)    AS fecha_empaque,
                   MIN(v.fecha_entrega)    AS fecha_entrega,
                   SUM(v.tarimas_disponibles)::INT AS tarimas,
                   SUM(v.cajas_disponibles)::INT   AS cajas
            FROM vw_inventario_disponible v
            WHERE v.id_produccion IS NOT NULL
              AND ($2::BOOLEAN OR v.id_cc = $1)
              AND ($3::INT[] IS NULL OR v.id_camara = ANY($3))
              AND ${ZONA_PRODUCCION("v.id_produccion", 4)}
            GROUP BY v.id_camara, v.nombre_camara, v.id_produccion
        ),
        blo AS (
            SELECT t.id_camara, d.id_produccion,
                   SUM(d.cantidad_cajas)::INT       AS cajas,
                   COUNT(DISTINCT t.id_tarima)::INT AS tarimas
            FROM bloques_tarimas t
            JOIN bloques_fruta b ON b.id_bloque = t.id_bloque
            JOIN bloques_tarimas_detalle d ON d.id_tarima = t.id_tarima
            WHERE t.estado = 1 AND b.estado = 1
            GROUP BY t.id_camara, d.id_produccion
        )
        SELECT inv.id_camara, inv.nombre_camara, inv.id_produccion, inv.codigo_lote,
               inv.codigo_sku, inv.calidad_sku, inv.codigo_finca, inv.nombre_finca,
               inv.codigo_productor, inv.id_cc, inv.cliente, inv.cedis, inv.acronimo_cc,
               inv.fecha_empaque, inv.fecha_entrega,
               (inv.cajas - COALESCE(blo.cajas, 0))::INT              AS cajas_disponibles,
               GREATEST(inv.tarimas - COALESCE(blo.tarimas, 0), 0)::INT AS tarimas_disponibles,
               (inv.id_cc IS DISTINCT FROM $1)                         AS de_otro_cliente
        FROM inv
        LEFT JOIN blo ON blo.id_camara = inv.id_camara AND blo.id_produccion = inv.id_produccion
        WHERE inv.cajas - COALESCE(blo.cajas, 0) > 0
        ORDER BY (inv.id_cc IS DISTINCT FROM $1), inv.fecha_empaque, inv.codigo_lote, inv.nombre_camara
        `,
        [id_cc, todos, camaras, zonasActuales()]
    )).rows;

// ----------------------------------------------------------------------------
// Directo de finca (sin cámara, sin recepción)
// ----------------------------------------------------------------------------
// Producción sin cámara con cajas pendientes de despachar. Por defecto solo
// la del cliente; con "todos", la de cualquier cliente. Siempre de la zona.
const getDirectoDisponible = async (id_cc, todos) =>
    (await db.query(
        `
        SELECT v.*, (v.id_cc IS DISTINCT FROM $1) AS de_otro_cliente
        FROM vw_produccion_directa v
        WHERE v.cajas_pendientes > 0
          AND ($2::BOOLEAN OR v.id_cc = $1)
          AND ${ZONA_PRODUCCION("v.id_produccion", 3)}
        ORDER BY (v.id_cc IS DISTINCT FROM $1), v.fecha_empaque, v.codigo_lote
        `,
        [id_cc, todos, zonasActuales()]
    )).rows;

// Destinos que tienen fruta directa pendiente (para el paso 1 del asistente)
const getClientesDirecto = async () =>
    (await db.query(
        `
        SELECT v.id_cc, v.cliente, v.cedis, v.acronimo_cc,
               COUNT(*)::INT                  AS procesos,
               SUM(v.tarimas_pendientes)::INT AS tarimas_disponibles,
               SUM(v.cajas_pendientes)::INT   AS cajas_disponibles,
               MIN(v.fecha_entrega)           AS fecha_entrega_proxima
        FROM vw_produccion_directa v
        WHERE v.cajas_pendientes > 0 AND v.id_cc IS NOT NULL
          AND ${ZONA_PRODUCCION("v.id_produccion", 1)}
        GROUP BY v.id_cc, v.cliente, v.cedis, v.acronimo_cc
        ORDER BY MIN(v.fecha_entrega) NULLS LAST, v.cliente, v.cedis
        `,
        [zonasActuales()]
    )).rows;

// ----------------------------------------------------------------------------
// Dentro de la transacción
// ----------------------------------------------------------------------------

// Tarimas elegidas, bloqueadas, con sus lotes
const bloquearTarimas = async (c, ids) =>
    (await c.query(
        `
        SELECT t.id_tarima, t.posicion, t.id_camara, t.estado, t.id_bloque,
               b.codigo_bloque, b.estado AS estado_bloque, cam.nombre_camara,
               COALESCE((
                   SELECT json_agg(json_build_object(
                       'id_produccion', d.id_produccion,
                       'cantidad_cajas', d.cantidad_cajas,
                       'codigo_lote', p.codigo_lote,
                       'id_cc', p.id_cc,
                       'cliente', cc.cliente,
                       'cedis', cc.cedis
                   ) ORDER BY d.cantidad_cajas DESC, d.id_detalle)
                   FROM bloques_tarimas_detalle d
                   JOIN produccion p ON p.id_produccion = d.id_produccion
                   LEFT JOIN cedis_cliente cc ON cc.id_cc = p.id_cc
                   WHERE d.id_tarima = t.id_tarima
               ), '[]'::json) AS lotes
        FROM bloques_tarimas t
        JOIN bloques_fruta b ON b.id_bloque = t.id_bloque
        JOIN camaras cam     ON cam.id_camara = t.id_camara
        WHERE t.id_tarima = ANY($1::INT[])
        ORDER BY t.id_tarima
        FOR UPDATE OF t
        `,
        [ids]
    )).rows;

// Montones del lote dentro de la cámara, los más antiguos primero
const getOcupacionesLote = async (c, id_camara, id_produccion) =>
    (await c.query(
        `
        SELECT o.id_ocupacion, o.cantidad_tarimas, o.cantidad_cajas
        FROM ocupaciones_camaras o
        JOIN recepciones r ON r.id_recepcion = o.id_recepcion
        WHERE o.id_camara = $1 AND r.id_produccion = $2
          AND o.tipo_ocupacion = 1 AND o.estado = 1 AND o.trazabilidad_verificada
          AND o.cantidad_cajas > 0
        ORDER BY o.fecha_inicio, o.hora_inicio, o.id_ocupacion
        FOR UPDATE OF o
        `,
        [id_camara, id_produccion]
    )).rows;

// Cajas del lote que siguen armadas en tarimas activas de bloque en la cámara
const getCajasEnBloque = async (c, id_camara, id_produccion) =>
    Number(
        (await c.query(
            `
            SELECT COALESCE(SUM(d.cantidad_cajas), 0)::INT AS cajas
            FROM bloques_tarimas t
            JOIN bloques_fruta b ON b.id_bloque = t.id_bloque
            JOIN bloques_tarimas_detalle d ON d.id_tarima = t.id_tarima
            WHERE t.estado = 1 AND b.estado = 1
              AND t.id_camara = $1 AND d.id_produccion = $2
            `,
            [id_camara, id_produccion]
        )).rows[0].cajas
    );

// Producciones de la fruta a granel (para validar cliente y estado).
// La de otra zona no se regresa: el controller la trata como inexistente.
const getProduccionesGranel = async (c, ids) =>
    (await c.query(
        `
        SELECT p.id_produccion, p.codigo_lote, p.estado, p.id_cc, cc.cliente, cc.cedis
        FROM produccion p
        JOIN fincas f ON f.id_finca = p.id_finca
        LEFT JOIN cedis_cliente cc ON cc.id_cc = p.id_cc
        WHERE p.id_produccion = ANY($1::INT[])
          AND ($2::INT[] IS NULL OR f.zona = ANY($2))
        `,
        [ids, zonasActuales()]
    )).rows;

// Producción directa elegida, bloqueada, con lo pendiente.
// La de otra zona no se regresa: el controller la trata como inexistente.
const bloquearDirectas = async (c, ids) =>
    (await c.query(
        `
        SELECT p.id_produccion, p.codigo_lote, p.id_camara, p.estado, p.id_cc,
               cc.cliente, cc.cedis,
               p.cajas_procesadas::INT AS cajas_planeadas,
               COALESCE((SELECT SUM(dd.cantidad_cajas) FROM despachos_detalle dd
                          WHERE dd.id_produccion = p.id_produccion AND dd.origen = 2), 0)::INT AS cajas_despachadas
        FROM produccion p
        JOIN fincas f ON f.id_finca = p.id_finca
        LEFT JOIN cedis_cliente cc ON cc.id_cc = p.id_cc
        WHERE p.id_produccion = ANY($1::INT[])
          AND ($2::INT[] IS NULL OR f.zona = ANY($2))
        ORDER BY p.id_produccion
        FOR UPDATE OF p
        `,
        [ids, zonasActuales()]
    )).rows;

// Línea directa: sin montón ni cámara. El trigger valida lo pendiente.
const agregarLineaDirecta = async (c, l) =>
    (await c.query(
        `INSERT INTO despachos_detalle (
            id_despacho, id_produccion, id_ocupacion_origen, id_camara_origen,
            cantidad_tarimas, cantidad_cajas, origen
         ) VALUES ($1, $2, NULL, NULL, $3, $4, 2) RETURNING id_detalle`,
        [l.id_despacho, l.id_produccion, l.cantidad_tarimas, l.cantidad_cajas]
    )).rows[0];

// Las tarimas salen del bloque con el despacho
const retirarTarimas = async (c, ids, id_despacho) => {
    if (!ids.length) return;
    await c.query(
        `UPDATE bloques_tarimas
         SET estado = 0, id_despacho = $2,
             fecha_hora_retiro = (now() AT TIME ZONE $3)::TIMESTAMP
         WHERE id_tarima = ANY($1::INT[])`,
        [ids, id_despacho, zona()]
    );
};

// Bloques que se quedaron sin tarimas: desarmados
const cerrarBloquesVacios = async (c, ids_bloque) => {
    if (!ids_bloque.length) return [];
    return (await c.query(
        `UPDATE bloques_fruta b SET estado = 0
         WHERE b.id_bloque = ANY($1::INT[]) AND b.estado = 1
           AND NOT EXISTS (SELECT 1 FROM bloques_tarimas t WHERE t.id_bloque = b.id_bloque AND t.estado = 1)
         RETURNING codigo_bloque`,
        [ids_bloque]
    )).rows.map((r) => r.codigo_bloque);
};

const despachoTarimasModel = {
    getTarimasDisponibles,
    getSinBloque,
    getGranelDisponible,
    getDirectoDisponible,
    getClientesDirecto,
    bloquearTarimas,
    getOcupacionesLote,
    getCajasEnBloque,
    getProduccionesGranel,
    bloquearDirectas,
    agregarLineaDirecta,
    retirarTarimas,
    cerrarBloquesVacios
};

export default despachoTarimasModel;
