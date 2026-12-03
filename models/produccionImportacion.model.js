import { db } from "../database/connection.database.js";
import { zonasActuales } from "../utils/contextoZona.js";

// ============================================================================
// PRODUCCIÓN · IMPORTACIÓN DESDE EXCEL Y ASIGNACIÓN DE CÁMARA
// ============================================================================
// Las funciones que escriben reciben el EJECUTOR (db o un cliente de
// transacción): la confirmación evalúa, cuenta duplicados e inserta dentro
// de la misma transacción.
//
// La producción se importa con id_camara NULL. El coordinador la asigna a un
// preenfrío o a una conservación; lo que no se asigna sale directo de finca.
//
// ZONA: la producción sin cámara se filtra por la zona de la finca y las
// cámaras por camaras.id_zona, contra la zona del usuario. Admin, gerente y
// analista ven todas.
// ============================================================================

// ----------------------------------------------------------------------------
// Catálogos para evaluar filas
// ----------------------------------------------------------------------------
// Se cargan completos una vez por petición: así evaluar 2,000 renglones no
// dispara 2,000 consultas.
const getCatalogos = async (ejecutor = db) => {
    // Diferir las consultas: el pool admite paralelismo, un cliente de
    // transacción debe ejecutar una consulta a la vez.
    const consultas = [
        () => ejecutor.query(
            `SELECT id_productor, UPPER(TRIM(codigo_productor)) AS codigo_productor, nombre, estado
             FROM productores`
        ),
        () => ejecutor.query(
            `SELECT id_finca, UPPER(TRIM(codigo_finca)) AS codigo_finca, nombre, zona, id_productor, estado
             FROM fincas`
        ),
        () => ejecutor.query(
            `SELECT id_sku, UPPER(TRIM(codigo_sku)) AS codigo_sku, calidad, turno, estado
             FROM sku_pt`
        ),
        () => ejecutor.query(`SELECT id_cc, cliente, cedis, acronimo, estado FROM cedis_cliente`),
        () => ejecutor.query(`SELECT clave, id_cc FROM cedis_equivalencias`)
    ];

    const resultados = [];
    if (ejecutor === db) {
        resultados.push(...await Promise.all(consultas.map((consultar) => consultar())));
    } else {
        for (const consultar of consultas) {
            resultados.push(await consultar());
        }
    }
    const [productores, fincas, skus, cedis, equivalencias] = resultados;

    // Activas por productor + código. Las dadas de baja aparte: sirven para
    // ofrecer reactivarlas en lugar de duplicarlas.
    const fincasPorClave = new Map();
    const fincasBaja = new Map();
    for (const f of fincas.rows) {
        const k = `${f.id_productor}|${f.codigo_finca}`;
        if (Number(f.estado) === 1) fincasPorClave.set(k, [...(fincasPorClave.get(k) ?? []), f]);
        else if (!fincasBaja.has(k)) fincasBaja.set(k, f);
    }

    // Si un SKU estuviera repetido, gana el activo
    const skusPorCodigo = new Map();
    for (const s of skus.rows) {
        const actual = skusPorCodigo.get(s.codigo_sku);
        if (!actual || (Number(actual.estado) !== 1 && Number(s.estado) === 1)) skusPorCodigo.set(s.codigo_sku, s);
    }

    return {
        productores: new Map(productores.rows.map((p) => [p.codigo_productor, p])),
        fincas: fincasPorClave,
        fincasBaja,
        skus: skusPorCodigo,
        cedis: new Map(cedis.rows.map((c) => [Number(c.id_cc), c])),
        equivalencias: new Map(equivalencias.rows.map((e) => [e.clave, Number(e.id_cc)]))
    };
};

// Listas compactas para los combos del modal de corrección
const getListasCorreccion = async () => {
    const [fincas, skus, cedis] = await Promise.all([
        db.query(
            `SELECT f.id_finca, TRIM(f.codigo_finca) AS codigo_finca, f.nombre, f.zona,
                    p.id_productor, TRIM(p.codigo_productor) AS codigo_productor,
                    p.nombre AS nombre_productor
             FROM fincas f
             JOIN productores p ON p.id_productor = f.id_productor
             WHERE f.estado = 1 AND p.estado = 1
             ORDER BY p.codigo_productor, f.codigo_finca`
        ),
        db.query(
            `SELECT id_sku, TRIM(codigo_sku) AS codigo_sku, calidad, turno
             FROM sku_pt WHERE estado = 1 ORDER BY codigo_sku`
        ),
        db.query(
            `SELECT id_cc, cliente, cedis, acronimo
             FROM cedis_cliente WHERE estado = 1 ORDER BY cliente, cedis`
        )
    ]);
    return { fincas: fincas.rows, skus: skus.rows, cedis: cedis.rows };
};

// Cuántas filas ya existen con cada huella. Incluye canceladas: una línea
// cancelada a propósito no debe regresar al volver a subir el archivo.
const contarHuellas = async (ejecutor, huellas) => {
    if (huellas.length === 0) return new Map();
    const result = await ejecutor.query(
        `SELECT huella_importacion AS huella, COUNT(*)::INT AS total
         FROM produccion
         WHERE huella_importacion = ANY($1::VARCHAR[])
         GROUP BY huella_importacion`,
        [huellas]
    );
    return new Map(result.rows.map((r) => [r.huella, r.total]));
};

const crearImportacion = async (ejecutor, datos) => {
    const result = await ejecutor.query(
        `INSERT INTO produccion_importaciones (
            nombre_archivo, filas_archivo, filas_insertadas,
            filas_omitidas, filas_con_error, id_usuario
         ) VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id_importacion`,
        [
            datos.nombre_archivo,
            datos.filas_archivo,
            datos.filas_insertadas,
            datos.filas_omitidas,
            datos.filas_con_error,
            datos.id_usuario
        ]
    );
    return result.rows[0].id_importacion;
};

// Guarda (o corrige) la equivalencia de cada destino elegido a mano
const guardarEquivalencias = async (ejecutor, lista, id_usuario) => {
    for (const e of lista) {
        await ejecutor.query(
            `INSERT INTO cedis_equivalencias (cedis_excel, cliente_excel, id_cc, id_usuario)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (clave) DO UPDATE
                SET id_cc = EXCLUDED.id_cc, id_usuario = EXCLUDED.id_usuario`,
            [e.cedis_excel.slice(0, 60), e.cliente_excel.slice(0, 60), e.id_cc, id_usuario]
        );
    }
};

// Inserta todas las filas en una sola sentencia. id_camara queda NULL.
// La región del Excel solo se valida contra la finca: id_zona lo pone
// trg_produccion_zona.
const insertarFilas = async (ejecutor, filas, id_importacion) => {
    const result = await ejecutor.query(
        `INSERT INTO produccion (
            semana, id_finca, id_productor, fecha_empaque, transito,
            fecha_entrega, id_cc, id_sku, cajas_procesadas, estiba_pallets,
            comentarios, codigo_lote, huella_importacion, id_importacion
         )
         SELECT x.semana, x.id_finca, x.id_productor, x.fecha_empaque,
                x.transito, x.fecha_entrega, x.id_cc, x.id_sku, x.cajas,
                x.tarimas, x.comentarios, x.codigo_lote, x.huella, $2
         FROM jsonb_to_recordset($1::jsonb) AS x(
            semana INT, id_finca INT, id_productor INT,
            fecha_empaque DATE, transito INT, fecha_entrega DATE, id_cc INT,
            id_sku INT, cajas INT, tarimas INT, comentarios VARCHAR,
            codigo_lote VARCHAR, huella VARCHAR
         )
         RETURNING id_produccion`,
        [JSON.stringify(filas), id_importacion]
    );
    return result.rows.map((r) => r.id_produccion);
};

// ----------------------------------------------------------------------------
// Producción sin cámara asignada
// ----------------------------------------------------------------------------
// Filtros opcionales: semana y fecha de empaque (el coordinador trabaja
// por día). Se excluye lo que ya tiene recepciones: esa fruta ya llegó.
// Solo la de la zona del usuario.
const getSinCamara = async ({ semana = null, fecha_empaque = null } = {}) => {
    const result = await db.query(
        `SELECT p.id_produccion, p.semana, p.codigo_lote, p.fecha_empaque,
                p.fecha_entrega, p.transito, p.cajas_procesadas, p.estiba_pallets,
                p.comentarios, p.id_importacion,
                f.codigo_finca, f.nombre AS nombre_finca, f.zona,
                pr.codigo_productor, pr.nombre AS nombre_productor,
                s.codigo_sku, s.calidad AS calidad_sku,
                cc.cliente, cc.cedis, cc.acronimo AS acronimo_cc
         FROM produccion p
         JOIN fincas        f  ON f.id_finca      = p.id_finca
         JOIN productores   pr ON pr.id_productor = p.id_productor
         JOIN sku_pt        s  ON s.id_sku        = p.id_sku
         JOIN cedis_cliente cc ON cc.id_cc        = p.id_cc
         WHERE p.id_camara IS NULL AND p.estado <> 0
           AND ($1::INT  IS NULL OR p.semana = $1)
           AND ($2::DATE IS NULL OR p.fecha_empaque = $2)
           AND ($3::INT[] IS NULL OR f.zona = ANY($3))
           AND NOT EXISTS (
               SELECT 1 FROM recepciones r
               WHERE r.id_produccion = p.id_produccion AND r.estado = 1
           )
         ORDER BY p.fecha_empaque, p.fecha_entrega NULLS LAST, p.id_produccion`,
        [semana, fecha_empaque, zonasActuales()]
    );
    return result.rows;
};

// Cámaras de preenfrío (1) y conservación (2) operativas con su ocupación,
// solo las de la zona del usuario. Preenfríos primero. Las cajas temporales
// (3) no se planean.
const getCamarasPreenfrio = async () => {
    const result = await db.query(
        `SELECT v.id_camara, v.nombre_camara, v.tipo_camara, v.ubicacion, v.capacidad_max_tarimas,
                v.tarimas_ocupadas, v.tarimas_en_espera, v.en_mantenimiento,
                v.tarimas_disponibles_operativas, c.id_zona
         FROM vw_disponibilidad_camaras v
         JOIN camaras c ON c.id_camara = v.id_camara
         WHERE v.tipo_camara IN (1, 2) AND v.estado = 1
           AND ($1::INT[] IS NULL OR c.id_zona = ANY($1))
         ORDER BY v.tipo_camara, v.nombre_camara`,
        [zonasActuales()]
    );
    return result.rows;
};

// La cámara con su zona: el controller rechaza asignar a otra zona.
const getCamaraById = async (ejecutor, id_camara) => {
    const result = await ejecutor.query(
        `SELECT id_camara, nombre_camara, tipo_camara, estado, capacidad_max_tarimas, id_zona
         FROM camaras
         WHERE id_camara = $1 AND ($2::INT[] IS NULL OR id_zona = ANY($2))`,
        [id_camara, zonasActuales()]
    );
    return result.rows[0];
};

// Filas a asignar, bloqueadas para que nadie las cambie a la vez.
// Las de otra zona no se regresan: el controller las trata como inexistentes.
const getParaAsignar = async (ejecutor, ids) => {
    const result = await ejecutor.query(
        `SELECT p.id_produccion, p.codigo_lote, p.estado, p.id_camara, p.estiba_pallets,
                (SELECT COUNT(*) FROM recepciones r
                  WHERE r.id_produccion = p.id_produccion AND r.estado = 1)::INT AS recepciones
         FROM produccion p
         WHERE p.id_produccion = ANY($1::INT[])
           AND ($2::INT[] IS NULL OR EXISTS (
               SELECT 1 FROM fincas f WHERE f.id_finca = p.id_finca AND f.zona = ANY($2)
           ))
         FOR UPDATE`,
        [ids, zonasActuales()]
    );
    return result.rows;
};

const asignarCamara = async (ejecutor, ids, id_camara) => {
    const result = await ejecutor.query(
        `UPDATE produccion SET id_camara = $2
         WHERE id_produccion = ANY($1::INT[])`,
        [ids, id_camara]
    );
    return result.rowCount;
};

// ----------------------------------------------------------------------------
// Alta de fincas desde la importación
// ----------------------------------------------------------------------------
// Todas las fincas con su productor: el controller arma las sugerencias
// (mismo código en otro productor, nombre parecido, dada de baja).
const getFincasParaSugerir = async () =>
    (
        await db.query(
            `SELECT f.id_finca, TRIM(f.codigo_finca) AS codigo_finca, f.nombre, f.zona, f.estado,
                    f.org_inv_nombre, p.id_productor, TRIM(p.codigo_productor) AS codigo_productor,
                    p.nombre AS nombre_productor, p.estado AS productor_estado
             FROM fincas f
             JOIN productores p ON p.id_productor = f.id_productor`
        )
    ).rows;

const getProductor = async (ejecutor, id_productor) =>
    (
        await ejecutor.query(
            `SELECT id_productor, TRIM(codigo_productor) AS codigo_productor, nombre, estado
             FROM productores WHERE id_productor = $1`,
            [id_productor]
        )
    ).rows[0];

// La misma finca (productor + código), activa o no, bloqueada
const getFincaPorCodigo = async (ejecutor, id_productor, codigo_finca) =>
    (
        await ejecutor.query(
            `SELECT id_finca, codigo_finca, nombre, zona, estado
             FROM fincas
             WHERE id_productor = $1 AND UPPER(TRIM(codigo_finca)) = $2
             ORDER BY estado DESC, id_finca
             FOR UPDATE`,
            [id_productor, codigo_finca]
        )
    ).rows;

const crearFinca = async (ejecutor, d) =>
    (
        await ejecutor.query(
            `INSERT INTO fincas (codigo_finca, nombre, org_inv_nombre, zona, id_productor, estado)
             VALUES ($1, $2, $3, $4, $5, 1)
             RETURNING id_finca`,
            [d.codigo_finca, d.nombre, d.org_inv_nombre, d.zona, d.id_productor]
        )
    ).rows[0];

// Reactiva. La organización solo se escribe si la finca no tenía.
const reactivarFinca = (ejecutor, id_finca, org_inv_nombre) =>
    ejecutor.query(
        `UPDATE fincas
         SET estado = 1,
             org_inv_nombre = COALESCE(NULLIF(btrim(org_inv_nombre), ''), $2)
         WHERE id_finca = $1`,
        [id_finca, org_inv_nombre]
    );

const produccionImportacionModel = {
    getFincasParaSugerir,
    getProductor,
    getFincaPorCodigo,
    crearFinca,
    reactivarFinca,
    getCatalogos,
    getListasCorreccion,
    contarHuellas,
    crearImportacion,
    guardarEquivalencias,
    insertarFilas,
    getSinCamara,
    getCamarasPreenfrio,
    getCamaraById,
    getParaAsignar,
    asignarCamara
};

export default produccionImportacionModel;
