import { db } from "../database/connection.database.js";
import { zonasActuales, veSinCamara } from "../utils/contextoZona.js";

// ============================================================================
// PRODUCCIÓN
// ============================================================================
// Cada renglón es una línea del plan diario de logística: qué finca empacó,
// cuánto, para qué cliente y a qué cámara va.
//
// ALCANCE POR CÁMARA
//   getProduccion recibe el arreglo desde cargarAlcance:
//       null   -> sin restricción (Admin / Coordinador)
//       [1,2]  -> solo esas cámaras (Supervisor / Operativo)
//
//   SOBRE LAS PRODUCCIONES SIN CÁMARA (id_camara NULL = directo de finca)
//   Para supervisores y operativos se EXCLUYEN: esa fruta no pasa por su
//   cámara. Los coordinadores de transporte SÍ las ven (las asignan ellos),
//   pero solo las de su zona.
//
// ZONA (v3)
//   produccion.id_zona → zonas. NO se captura: la pone el trigger
//   trg_produccion_zona desde la finca. "region" ya no es columna: se
//   devuelve como alias del nombre de la zona para no tocar el frontend.
//   Cada usuario ve solo la producción de su zona (contra empleados.id_zona).
//   Admin, gerente y analista ven todas. La zona sale de
//   utils/contextoZona.js (la pone cargarAlcance).
//
// EL CÓDIGO DE LOTE SE GENERA EN LA BD
//   Se llama a fn_generar_lote() dentro del mismo INSERT, tomando zona,
//   códigos y turno directo de los catálogos.
//
//       Zona(1) Productor(2) Finca(3) - Semana(2) FechaDDMM(4) - Turno(1)
//       Ej: B12015-251806-1
//
// EL ESTADO NO SE TOCA DESDE AQUÍ
//   produccion.estado lo mantiene el trigger trg_actualizar_estado_produccion
//   (1 planeada → 2 en recepción → 3 recibida). La cancelación (estado 0)
//   sí es manual y tiene su propio método.
// ============================================================================

// 'calidad' se toma de sku_pt vía JOIN: produccion no la guarda a propósito,
// para que no pueda decir PRIMERA mientras su SKU dice otra cosa.
const SELECT_PRODUCCION = `
    SELECT
        p.*,
        f.codigo_finca,
        f.nombre            AS nombre_finca,
        f.org_inv_nombre,
        p.id_zona           AS zona,
        COALESCE(z.nombre, 'SIN ZONA') AS zona_nombre,
        z.nombre            AS region,
        pr.codigo_productor,
        pr.nombre           AS nombre_productor,
        s.codigo_sku,
        s.calidad           AS calidad_sku,
        s.turno             AS turno_sku,
        cc.cliente,
        cc.cedis,
        cc.acronimo         AS acronimo_cc,
        cam.nombre_camara,
        cam.tipo_camara,
        -- NULL en id_camara significa directo de finca: no pasa por cámara
        CASE WHEN p.id_camara IS NOT NULL THEN TRUE ELSE FALSE END AS se_preenfria,
        CASE p.estado
            WHEN 0 THEN 'Cancelada'
            WHEN 1 THEN 'Planeada'
            WHEN 2 THEN 'En recepción'
            WHEN 3 THEN 'Recibida'
            ELSE 'Otro'
        END                 AS estado_texto,
        -- Lo que ya llegó: permite mostrar el avance sin consultar aparte
        COALESCE(r.cajas_recibidas, 0)   AS cajas_recibidas,
        COALESCE(r.tarimas_recibidas, 0) AS tarimas_recibidas,
        COALESCE(r.num_recepciones, 0)   AS num_recepciones
    FROM produccion p
    JOIN fincas        f   ON f.id_finca      = p.id_finca
    JOIN productores   pr  ON pr.id_productor = p.id_productor
    JOIN sku_pt        s   ON s.id_sku        = p.id_sku
    JOIN cedis_cliente cc  ON cc.id_cc        = p.id_cc
    LEFT JOIN zonas    z   ON z.id_zona       = p.id_zona
    LEFT JOIN camaras  cam ON cam.id_camara   = p.id_camara
    LEFT JOIN (
        SELECT id_produccion,
               SUM(cajas_recibidas)   AS cajas_recibidas,
               SUM(tarimas_recibidas) AS tarimas_recibidas,
               COUNT(*)               AS num_recepciones
        FROM recepciones
        WHERE estado = 1
        GROUP BY id_produccion
    ) r ON r.id_produccion = p.id_produccion
`;

// ----------------------------------------------------------------------------
// Listado con filtros y alcance
// ----------------------------------------------------------------------------
// Alcance por cámara ($8): con = ANY, las filas sin cámara quedan fuera,
// salvo que el usuario vea las sin cámara de su zona ($11, coordinadores de
// transporte). Zona ($10): produccion.id_zona.
const getProduccion = async (
    {
        semana = null,
        estado = null,
        id_camara = null,
        id_finca = null,
        id_cc = null,
        fecha_desde = null,
        fecha_hasta = null,
        buscar = null
    } = {},
    camaras = null
) => {
    const result = await db.query(
        `
        ${SELECT_PRODUCCION}
        WHERE ($1::INT IS NULL OR p.semana = $1)
          AND ($2::INT IS NULL OR p.estado = $2)
          AND ($3::INT IS NULL OR p.id_camara = $3)
          AND ($4::INT IS NULL OR p.id_finca = $4)
          AND ($5::INT IS NULL OR p.id_cc = $5)
          AND ($6::DATE IS NULL OR p.fecha_empaque >= $6)
          AND ($7::DATE IS NULL OR p.fecha_empaque <= $7)
          AND ($8::INT[] IS NULL OR p.id_camara = ANY($8)
               OR (p.id_camara IS NULL AND $11::BOOLEAN))
          AND ($9::TEXT IS NULL
               OR p.codigo_lote ILIKE '%' || $9 || '%'
               OR f.nombre ILIKE '%' || $9 || '%'
               OR cc.cliente ILIKE '%' || $9 || '%'
               OR cc.acronimo ILIKE '%' || $9 || '%')
          AND ($10::INT[] IS NULL OR p.id_zona = ANY($10))
        ORDER BY p.fecha_empaque DESC, p.id_produccion DESC
        `,
        [
            semana,
            estado,
            id_camara,
            id_finca,
            id_cc,
            fecha_desde,
            fecha_hasta,
            camaras,
            buscar,
            zonasActuales(),
            veSinCamara()
        ]
    );
    return result.rows;
};

// Una producción por id, SIN filtrar por cámara (el controller distingue
// 404 de 403). La de otra ZONA se trata como inexistente.
const getProduccionById = async (id_produccion) => {
    const result = await db.query(
        `${SELECT_PRODUCCION} WHERE p.id_produccion = $1 AND ($2::INT[] IS NULL OR p.id_zona = ANY($2))`,
        [id_produccion, zonasActuales()]
    );
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// Alta
// ----------------------------------------------------------------------------
// El codigo_lote se calcula dentro del propio INSERT. id_zona lo pone
// trg_produccion_zona desde la finca (la columna "region" ya no existe).
const createProduccion = async ({
    semana,
    id_finca,
    id_productor,
    fecha_empaque,
    transito,
    fecha_entrega,
    id_cc,
    id_sku,
    cajas_procesadas,
    estiba_pallets,
    comentarios,
    id_camara
}) => {
    const result = await db.query(
        `
        INSERT INTO produccion (
            semana, id_finca, id_productor, fecha_empaque,
            transito, fecha_entrega, id_cc, id_sku,
            cajas_procesadas, estiba_pallets, comentarios,
            id_camara, codigo_lote
        )
        SELECT
            $1, $2, $3, $4,
            $5, $6, $7, $8,
            $9, $10, $11,
            $12,
            fn_generar_lote(f.zona, pr.codigo_productor, f.codigo_finca,
                            $1, $4, s.turno)
        FROM fincas f
        CROSS JOIN productores pr
        CROSS JOIN sku_pt s
        WHERE f.id_finca = $2
          AND pr.id_productor = $3
          AND s.id_sku = $8
        RETURNING *
        `,
        [
            semana,
            id_finca,
            id_productor,
            fecha_empaque,
            transito,
            fecha_entrega,
            id_cc,
            id_sku,
            cajas_procesadas,
            estiba_pallets,
            comentarios,
            id_camara
        ]
    );
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// Edición
// ----------------------------------------------------------------------------
// NO escribe 'estado' (lo mantiene el trigger). El codigo_lote se recalcula
// porque finca, productor, SKU, semana y fecha son editables. Si cambia la
// finca, trg_produccion_zona recalcula id_zona.
const updateProduccion = async (
    id_produccion,
    {
        semana,
        id_finca,
        id_productor,
        fecha_empaque,
        transito,
        fecha_entrega,
        id_cc,
        id_sku,
        cajas_procesadas,
        estiba_pallets,
        comentarios,
        id_camara
    }
) => {
    const result = await db.query(
        `
        UPDATE produccion p
        SET
            semana = $2,
            id_finca = $3,
            id_productor = $4,
            fecha_empaque = $5,
            transito = $6,
            fecha_entrega = $7,
            id_cc = $8,
            id_sku = $9,
            cajas_procesadas = $10,
            estiba_pallets = $11,
            comentarios = $12,
            id_camara = $13,
            codigo_lote = fn_generar_lote(f.zona, pr.codigo_productor,
                                          f.codigo_finca, $2, $5, s.turno)
        FROM fincas f, productores pr, sku_pt s
        WHERE p.id_produccion = $1
          AND f.id_finca = $3
          AND pr.id_productor = $4
          AND s.id_sku = $9
        RETURNING p.*
        `,
        [
            id_produccion,
            semana,
            id_finca,
            id_productor,
            fecha_empaque,
            transito,
            fecha_entrega,
            id_cc,
            id_sku,
            cajas_procesadas,
            estiba_pallets,
            comentarios,
            id_camara
        ]
    );
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// Reasignación de cámara
// ----------------------------------------------------------------------------
// Admite NULL para marcar "directo de finca, sin cámara".
const reasignarCamara = async (id_produccion, id_camara) => {
    const result = await db.query(
        `
        UPDATE produccion SET id_camara = $2
        WHERE id_produccion = $1
        RETURNING *
        `,
        [id_produccion, id_camara]
    );
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// Cancelación
// ----------------------------------------------------------------------------
// estado = 0. No se borra la fila: si ya hubo recepciones, sus ocupaciones
// y movimientos siguen apuntando aquí.
const cancelarProduccion = async (id_produccion) => {
    const result = await db.query(
        `
        UPDATE produccion SET estado = 0
        WHERE id_produccion = $1
        RETURNING *
        `,
        [id_produccion]
    );
    return result.rows[0];
};

// Reactivar una cancelada: se recalcula el estado con el mismo criterio del
// trigger, en vez de asumir "planeada".
const reactivarProduccion = async (id_produccion) => {
    const result = await db.query(
        `
        UPDATE produccion p
        SET estado = CASE
            WHEN COALESCE(r.cajas, 0) <= 0                 THEN 1
            WHEN COALESCE(r.cajas, 0) < p.cajas_procesadas THEN 2
            ELSE 3
        END
        FROM (
            SELECT COALESCE(SUM(cajas_recibidas), 0) AS cajas
            FROM recepciones
            WHERE id_produccion = $1 AND estado = 1
        ) r
        WHERE p.id_produccion = $1
        RETURNING p.*
        `,
        [id_produccion]
    );
    return result.rows[0];
};

// Recepciones ligadas: el controller las consulta antes de permitir editar
// o cancelar.
const getDependencias = async (id_produccion) => {
    const result = await db.query(
        `
        SELECT
            (SELECT COUNT(*) FROM recepciones
              WHERE id_produccion = $1 AND estado = 1) AS recepciones,
            (SELECT COUNT(*) FROM bloques_produccion_detalle
              WHERE id_produccion = $1) AS bloques,
            (SELECT COUNT(*) FROM despachos_detalle
              WHERE id_produccion = $1) AS lineas_despacho
        `,
        [id_produccion]
    );
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// Resumen por semana — encabezado del dashboard de planeación
// ----------------------------------------------------------------------------
// Respeta el alcance y la zona.
const getResumenSemana = async (semana, camaras = null) => {
    const result = await db.query(
        `
        SELECT
            p.semana,
            COUNT(*)                             AS total_lineas,
            SUM(p.cajas_procesadas)              AS cajas_planeadas,
            SUM(p.estiba_pallets)                AS tarimas_planeadas,
            COUNT(*) FILTER (WHERE p.estado = 1) AS planeadas,
            COUNT(*) FILTER (WHERE p.estado = 2) AS en_recepcion,
            COUNT(*) FILTER (WHERE p.estado = 3) AS recibidas,
            COUNT(*) FILTER (WHERE p.estado = 0) AS canceladas,
            COUNT(*) FILTER (WHERE p.id_camara IS NULL AND p.estado <> 0)
                                                 AS sin_preenfrio
        FROM produccion p
        WHERE ($1::INT IS NULL OR p.semana = $1)
          AND ($2::INT[] IS NULL OR p.id_camara = ANY($2)
               OR (p.id_camara IS NULL AND $4::BOOLEAN))
          AND ($3::INT[] IS NULL OR p.id_zona = ANY($3))
        GROUP BY p.semana
        ORDER BY p.semana DESC
        `,
        [semana, camaras, zonasActuales(), veSinCamara()]
    );
    return result.rows;
};

const produccionModel = {
    getProduccion,
    getProduccionById,
    createProduccion,
    updateProduccion,
    reasignarCamara,
    cancelarProduccion,
    reactivarProduccion,
    getDependencias,
    getResumenSemana
};

export default produccionModel;
