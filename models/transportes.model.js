import { db } from "../database/connection.database.js";

// ============================================================================
// TRANSPORTES
// ============================================================================
// Cada fila es un SERVICIO: la combinación LÍNEA + OPERADOR + TRACTO + CAJA
// tal como se presenta en el andén. Cada pieza vive en su propia tabla y aquí
// solo se guardan sus IDs:
//
//     id_linea_fletera       → lineas_fleteras
//     id_operador            → operadores
//     id_tractocamion        → tractocamiones
//     id_caja_refrigerada    → cajas_refrigeradas
//     id_caja_refrigerada_2  → cajas_refrigeradas (solo unidades full)
//     tipo_unidad            1 sencillo · 2 full
//
// LAS COLUMNAS ANTIGUAS YA NO EXISTEN
//   razon_social, nombre_operador, celular, placas_tracto, placas_caja,
//   no_economico_caja e inocuidad se retiraron de la tabla. Todo dato legible
//   sale de los catálogos por JOIN; este model ya no las lee ni las escribe.
//
// LA INOCUIDAD NO VIVE AQUÍ
//   Se registra en CADA DESPACHO (despachos.inocuidad e inocuidad_caja_2).
//
// UN SERVICIO USADO NO CAMBIA DE COMBINACIÓN
//   trg_proteger_transporte_asignado rechaza cambiar cualquiera de los
//   cuatro IDs si el transporte ya tiene despachos (y
//   trg_proteger_transporte_full, el tipo de unidad y la segunda caja).
//
// LA BAJA ES LÓGICA
//   despachos.id_transporte apunta aquí: borrar una fila dejaría despachos
//   históricos sin poder decir quién se llevó la fruta.
// ============================================================================

const SELECT_TRANSPORTE = `
    SELECT
        t.id_transporte,
        t.estado,
        t.id_linea_fletera,
        t.id_operador,
        t.id_tractocamion,
        t.id_caja_refrigerada,
        t.tipo_unidad,
        CASE t.tipo_unidad WHEN 2 THEN 'Full' ELSE 'Sencillo' END AS tipo_unidad_texto,
        t.id_caja_refrigerada_2,
        lf.razon_social,
        lf.rfc                  AS rfc_linea_fletera,
        lf.telefono_contacto,
        op.nombre               AS nombre_operador,
        op.celular,
        tr.placas               AS placas_tracto,
        tr.numero_economico     AS no_economico_tracto,
        cr.placas               AS placas_caja,
        cr.numero_economico     AS no_economico_caja,
        cr.largo_pies           AS largo_caja_pies,
        cr2.placas              AS placas_caja_2,
        cr2.numero_economico    AS no_economico_caja_2,
        -- Los cuatro IDs capturados: requisito para usarlo en un despacho
        (t.id_linea_fletera IS NOT NULL AND t.id_operador IS NOT NULL
         AND t.id_tractocamion IS NOT NULL AND t.id_caja_refrigerada IS NOT NULL
        ) AS catalogos_completos,
        -- Las piezas siguen activas en su catálogo (incluida la 2ª caja si es full)
        COALESCE(lf.estado = 1 AND op.estado = 1
                 AND tr.estado = 1 AND cr.estado = 1
                 AND (t.id_caja_refrigerada_2 IS NULL OR cr2.estado = 1), FALSE) AS catalogos_activos,
        (SELECT COUNT(*) FROM despachos d
          WHERE d.id_transporte = t.id_transporte
        ) AS total_despachos,
        -- Último viaje: sirve para detectar servicios que ya no vienen
        (SELECT MAX(d.fecha_despacho) FROM despachos d
          WHERE d.id_transporte = t.id_transporte
        ) AS ultimo_despacho
    FROM transportes t
    LEFT JOIN lineas_fleteras    lf  ON lf.id_linea_fletera     = t.id_linea_fletera
    LEFT JOIN operadores         op  ON op.id_operador          = t.id_operador
    LEFT JOIN tractocamiones     tr  ON tr.id_tractocamion      = t.id_tractocamion
    LEFT JOIN cajas_refrigeradas cr  ON cr.id_caja_refrigerada  = t.id_caja_refrigerada
    LEFT JOIN cajas_refrigeradas cr2 ON cr2.id_caja_refrigerada = t.id_caja_refrigerada_2
`;

// FILTROS
//   estado            1 activos · 0 de baja
//   id_linea_fletera  servicios de una línea
//   completos         true → solo los que tienen sus catálogos activos
//   buscar            línea, RFC, operador, placas o número económico
const getTransportes = async ({
    estado = null,
    id_linea_fletera = null,
    completos = false,
    buscar = null
} = {}) => {
    const result = await db.query(
        `
        SELECT * FROM (${SELECT_TRANSPORTE}) v
        WHERE ($1::INT IS NULL OR v.estado = $1)
          AND ($2::INT IS NULL OR v.id_linea_fletera = $2)
          AND ($3::BOOLEAN IS FALSE OR (v.catalogos_completos AND v.catalogos_activos))
          AND ($4::TEXT IS NULL
               OR v.razon_social ILIKE '%' || $4 || '%'
               OR v.rfc_linea_fletera ILIKE '%' || $4 || '%'
               OR v.nombre_operador ILIKE '%' || $4 || '%'
               OR v.placas_tracto ILIKE '%' || $4 || '%'
               OR v.placas_caja ILIKE '%' || $4 || '%'
               OR v.placas_caja_2 ILIKE '%' || $4 || '%'
               OR v.no_economico_tracto ILIKE '%' || $4 || '%'
               OR v.no_economico_caja ILIKE '%' || $4 || '%')
        ORDER BY v.razon_social NULLS LAST, v.nombre_operador NULLS LAST
        `,
        [estado, id_linea_fletera, completos, buscar]
    );
    return result.rows;
};

const getTransporteById = async (id_transporte) => {
    const result = await db.query(
        `${SELECT_TRANSPORTE} WHERE t.id_transporte = $1`,
        [id_transporte]
    );
    return result.rows[0];
};

// Las cuatro piezas que se quieren combinar, con su estado y su línea.
// El controller decide con esto si la combinación es válida.
const getPiezas = async ({
    id_linea_fletera,
    id_operador,
    id_tractocamion,
    id_caja_refrigerada
}) => {
    const result = await db.query(
        `
        SELECT
            lf.id_linea_fletera,
            lf.razon_social,
            lf.estado              AS estado_linea,
            op.id_operador,
            op.nombre              AS nombre_operador,
            op.estado              AS estado_operador,
            op.id_linea_fletera    AS linea_operador,
            tr.id_tractocamion,
            tr.placas              AS placas_tracto,
            tr.estado              AS estado_tracto,
            tr.id_linea_fletera    AS linea_tracto,
            cr.id_caja_refrigerada,
            cr.placas              AS placas_caja,
            cr.estado              AS estado_caja,
            cr.id_linea_fletera    AS linea_caja
        FROM (SELECT 1) base
        LEFT JOIN lineas_fleteras    lf ON lf.id_linea_fletera    = $1
        LEFT JOIN operadores         op ON op.id_operador         = $2
        LEFT JOIN tractocamiones     tr ON tr.id_tractocamion     = $3
        LEFT JOIN cajas_refrigeradas cr ON cr.id_caja_refrigerada = $4
        `,
        [id_linea_fletera, id_operador, id_tractocamion, id_caja_refrigerada]
    );
    return result.rows[0];
};

// Duplicado por la COMBINACIÓN. Los servicios sencillos de este catálogo
// se comparan contra otros sencillos: un full con la misma primera caja
// (creado desde el asistente de despacho) es otro servicio.
const existeCombinacion = async (
    { id_linea_fletera, id_operador, id_tractocamion, id_caja_refrigerada },
    id_excluir = null
) => {
    const result = await db.query(
        `
        SELECT t.id_transporte, t.estado
        FROM transportes t
        WHERE t.id_linea_fletera    = $1
          AND t.id_operador         = $2
          AND t.id_tractocamion     = $3
          AND t.id_caja_refrigerada = $4
          AND t.tipo_unidad         = 1
          AND ($5::INT IS NULL OR t.id_transporte <> $5)
        `,
        [id_linea_fletera, id_operador, id_tractocamion, id_caja_refrigerada, id_excluir]
    );
    return result.rows[0];
};

// Alta de un servicio SENCILLO (el full se arma en el asistente de
// despacho). Se valida en el mismo INSERT que las cuatro piezas existan.
const createTransporte = async ({
    id_linea_fletera,
    id_operador,
    id_tractocamion,
    id_caja_refrigerada,
    estado
}) => {
    const result = await db.query(
        `
        INSERT INTO transportes (
            id_linea_fletera, id_operador, id_tractocamion, id_caja_refrigerada,
            tipo_unidad, id_caja_refrigerada_2, estado
        )
        SELECT
            lf.id_linea_fletera, op.id_operador, tr.id_tractocamion, cr.id_caja_refrigerada,
            1, NULL, COALESCE($5::INT, 1)
        FROM lineas_fleteras lf
        JOIN operadores         op ON op.id_operador         = $2
        JOIN tractocamiones     tr ON tr.id_tractocamion     = $3
        JOIN cajas_refrigeradas cr ON cr.id_caja_refrigerada = $4
        WHERE lf.id_linea_fletera = $1
        RETURNING id_transporte
        `,
        [id_linea_fletera, id_operador, id_tractocamion, id_caja_refrigerada, estado]
    );

    if (!result.rows[0]) return undefined;
    return getTransporteById(result.rows[0].id_transporte);
};

// Edición. Solo cambia las piezas y el estado; no toca tipo_unidad ni la
// segunda caja. Si el servicio ya tiene despachos y cambian los IDs, la BD
// lo rechaza (el controller lo valida antes con un mensaje claro).
const updateTransporte = async (
    id_transporte,
    {
        id_linea_fletera,
        id_operador,
        id_tractocamion,
        id_caja_refrigerada,
        estado
    }
) => {
    const result = await db.query(
        `
        UPDATE transportes t
        SET
            id_linea_fletera    = lf.id_linea_fletera,
            id_operador         = op.id_operador,
            id_tractocamion     = tr.id_tractocamion,
            id_caja_refrigerada = cr.id_caja_refrigerada,
            estado              = COALESCE($5::INT, t.estado)
        FROM lineas_fleteras lf
        JOIN operadores         op ON op.id_operador         = $2
        JOIN tractocamiones     tr ON tr.id_tractocamion     = $3
        JOIN cajas_refrigeradas cr ON cr.id_caja_refrigerada = $4
        WHERE lf.id_linea_fletera = $1
          AND t.id_transporte = $6
        RETURNING t.id_transporte
        `,
        [
            id_linea_fletera,
            id_operador,
            id_tractocamion,
            id_caja_refrigerada,
            estado,
            id_transporte
        ]
    );

    if (!result.rows[0]) return undefined;
    return getTransporteById(id_transporte);
};

const bajaTransporte = async (id_transporte) => {
    const result = await db.query(
        `UPDATE transportes SET estado = 0 WHERE id_transporte = $1 RETURNING id_transporte`,
        [id_transporte]
    );
    if (!result.rows[0]) return undefined;
    return getTransporteById(id_transporte);
};

const reactivarTransporte = async (id_transporte) => {
    const result = await db.query(
        `UPDATE transportes SET estado = 1 WHERE id_transporte = $1 RETURNING id_transporte`,
        [id_transporte]
    );
    if (!result.rows[0]) return undefined;
    return getTransporteById(id_transporte);
};

const getDependencias = async (id_transporte) => {
    const result = await db.query(
        `
        SELECT (SELECT COUNT(*) FROM despachos
                 WHERE id_transporte = $1) AS despachos
        `,
        [id_transporte]
    );
    return result.rows[0];
};

const transportesModel = {
    getTransportes,
    getTransporteById,
    getPiezas,
    existeCombinacion,
    createTransporte,
    updateTransporte,
    bajaTransporte,
    reactivarTransporte,
    getDependencias
};

export default transportesModel;
