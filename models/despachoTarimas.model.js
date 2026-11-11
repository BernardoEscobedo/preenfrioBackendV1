import { db } from "../database/connection.database.js";

// ============================================================================
// DESPACHO POR TARIMA DE BLOQUE Y DIRECTO DE FINCA
// ============================================================================
// Dos orígenes de fruta para el asistente de despacho:
//
//   · TARIMA de bloque (origen 1): la tarima física armada en una cámara,
//     completa, media o mixta. Nunca por bloque completo ni cajas sueltas.
//   · DIRECTO de finca (origen 2): producción sin preenfrío asignado (CEDA).
//     Nunca entra a cámara; se despacha por cajas contra lo planeado y se
//     puede repartir en varios camiones.
//
// Las consultas de escritura reciben el CLIENTE de la transacción del
// despacho completo.
// ============================================================================

const zona = () => process.env.ZONA_HORARIA || "America/Mexico_City";

// ----------------------------------------------------------------------------
// Tarimas disponibles para despachar
// ----------------------------------------------------------------------------
// Tarimas activas de bloques armados en las cámaras del alcance. Por defecto
// solo los bloques que tienen al menos una tarima con fruta del cliente.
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
            l.fecha_empaque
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
                    'fecha_empaque', p.fecha_empaque
                ) ORDER BY d.cantidad_cajas DESC, d.id_detalle) AS lotes,
                SUM(d.cantidad_cajas) AS cajas,
                MIN(p.fecha_empaque) AS fecha_empaque,
                BOOL_OR(p.id_cc = $1) AS del_cliente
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
          AND ($3::INT[] IS NULL OR t.id_camara = ANY($3))
          AND (
              $2::BOOLEAN
              OR EXISTS (
                  SELECT 1 FROM bloques_tarimas t2
                  JOIN bloques_tarimas_detalle d2 ON d2.id_tarima = t2.id_tarima
                  JOIN produccion p2 ON p2.id_produccion = d2.id_produccion
                  WHERE t2.id_bloque = b.id_bloque AND t2.estado = 1 AND p2.id_cc = $1
              )
          )
        ORDER BY l.fecha_empaque NULLS LAST, b.codigo_bloque, t.posicion
        `,
        [id_cc, todos, camaras, zona()]
    )).rows;

// Fruta del cliente en cámara que NO está armada en bloques (no debería
// existir: se avisa para que la armen).
const getSinBloque = async (id_cc, camaras = null) =>
    (await db.query(
        `
        WITH inv AS (
            SELECT id_camara, id_produccion, SUM(cajas_disponibles)::INT AS cajas
            FROM vw_inventario_disponible
            WHERE id_cc = $1 AND id_produccion IS NOT NULL
              AND ($2::INT[] IS NULL OR id_camara = ANY($2))
            GROUP BY id_camara, id_produccion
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
        [id_cc, camaras]
    )).rows[0];

// ----------------------------------------------------------------------------
// Directo de finca (sin preenfrío)
// ----------------------------------------------------------------------------
// Producción sin preenfrío con cajas pendientes de despachar. Por defecto
// solo la del cliente; con "todos", la de cualquier cliente.
const getDirectoDisponible = async (id_cc, todos) =>
    (await db.query(
        `
        SELECT *, (id_cc IS DISTINCT FROM $1) AS de_otro_cliente
        FROM vw_produccion_directa
        WHERE cajas_pendientes > 0
          AND ($2::BOOLEAN OR id_cc = $1)
        ORDER BY (id_cc IS DISTINCT FROM $1), fecha_empaque, codigo_lote
        `,
        [id_cc, todos]
    )).rows;

// Destinos que tienen fruta directa pendiente (para el paso 1 del asistente)
const getClientesDirecto = async () =>
    (await db.query(
        `
        SELECT id_cc, cliente, cedis, acronimo_cc,
               COUNT(*)::INT              AS procesos,
               SUM(tarimas_pendientes)::INT AS tarimas_disponibles,
               SUM(cajas_pendientes)::INT   AS cajas_disponibles,
               MIN(fecha_entrega)         AS fecha_entrega_proxima
        FROM vw_produccion_directa
        WHERE cajas_pendientes > 0 AND id_cc IS NOT NULL
        GROUP BY id_cc, cliente, cedis, acronimo_cc
        ORDER BY MIN(fecha_entrega) NULLS LAST, cliente, cedis
        `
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

// Producción directa elegida, bloqueada, con lo pendiente
const bloquearDirectas = async (c, ids) =>
    (await c.query(
        `
        SELECT p.id_produccion, p.codigo_lote, p.id_camara, p.estado, p.id_cc,
               cc.cliente, cc.cedis,
               p.cajas_procesadas::INT AS cajas_planeadas,
               COALESCE((SELECT SUM(dd.cantidad_cajas) FROM despachos_detalle dd
                          WHERE dd.id_produccion = p.id_produccion AND dd.origen = 2), 0)::INT AS cajas_despachadas
        FROM produccion p
        LEFT JOIN cedis_cliente cc ON cc.id_cc = p.id_cc
        WHERE p.id_produccion = ANY($1::INT[])
        ORDER BY p.id_produccion
        FOR UPDATE OF p
        `,
        [ids]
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
    getDirectoDisponible,
    getClientesDirecto,
    bloquearTarimas,
    getOcupacionesLote,
    bloquearDirectas,
    agregarLineaDirecta,
    retirarTarimas,
    cerrarBloquesVacios
};

export default despachoTarimasModel;
