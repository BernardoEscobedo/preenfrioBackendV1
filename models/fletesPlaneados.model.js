import { db } from "../database/connection.database.js";
import { zonaActual } from "../utils/contextoZona.js";

// ============================================================================
// FLETES PLANEADOS (BORRADOR) · COLIMA
// ============================================================================
// El id_flete es la OC. El borrador (fletes.estado = 5) junta una o varias
// líneas de producción del mismo CEDIS (produccion.id_flete). Se corrige
// mientras siga en borrador; al confirmar el despacho se liga a él.
//
// Presupuesto: lo pone la BD (trg_fletes_despacho, tarifa vigente).
// Desviación y motivos del BORRADOR: los decide el backend, porque cuentan
// viaje + gastos adicionales (el trigger no ve fletes_conceptos al insertar).
//
// ZONA: solo producción de Colima, y además la de la zona del usuario
// (zonaActual() = null → ve todas).
// ============================================================================

export const ZONA_COLIMA = 2;
export const ESTADO_BORRADOR = 5;

// ----------------------------------------------------------------------------
// Catálogos para el formulario
// ----------------------------------------------------------------------------
const getCatalogos = async () => {
    const [lineas, conceptos, motivos, relaciones, n1] = await Promise.all([
        db.query(
            `SELECT id_linea_fletera, razon_social
             FROM lineas_fleteras WHERE estado = 1
             ORDER BY razon_social`
        ),
        db.query(
            `SELECT id_concepto, nombre
             FROM tarifas_conceptos WHERE estado = 1 AND es_viaje = 0
             ORDER BY orden, nombre`
        ),
        db.query(
            `SELECT id_motivo, nivel, nombre
             FROM motivos_desviacion WHERE estado = 1 AND nivel IN (2, 3)
             ORDER BY nivel, nombre`
        ),
        db.query(`SELECT id_padre, id_hijo FROM motivos_relacion`),
        db.query(`SELECT id_motivo FROM motivos_desviacion WHERE clave = 'fuera_presupuesto'`)
    ]);
    return {
        lineas_fleteras: lineas.rows,
        conceptos: conceptos.rows,
        motivos: motivos.rows,
        relaciones: relaciones.rows,
        id_motivo_fuera_presupuesto: n1.rows[0]?.id_motivo ?? null
    };
};

// Tarifa vigente de Colima a un CEDIS en una fecha
const getTarifa = async (id_cc, fecha, ejecutor = db) =>
    (await ejecutor.query(
        `SELECT id_tarifa, monto
         FROM tarifas_rutas
         WHERE id_zona = $1 AND id_cc = $2
           AND vigente_desde <= $3
           AND (vigente_hasta IS NULL OR vigente_hasta >= $3)
         ORDER BY vigente_desde DESC
         LIMIT 1`,
        [ZONA_COLIMA, id_cc, fecha]
    )).rows[0] ?? null;

const getIdMotivoFueraPresupuesto = async (client) =>
    (await client.query(`SELECT id_motivo FROM motivos_desviacion WHERE clave = 'fuera_presupuesto'`)).rows[0]
        ?.id_motivo ?? null;

// Hijos de un motivo (vacío = el padre no tiene relaciones → se acepta cualquiera)
const getHijosMotivo = async (client, id_padre) =>
    (await client.query(`SELECT id_hijo FROM motivos_relacion WHERE id_padre = $1`, [id_padre])).rows.map((r) =>
        Number(r.id_hijo)
    );

// ----------------------------------------------------------------------------
// Líneas de producción
// ----------------------------------------------------------------------------
const SELECT_LINEA = `
    SELECT p.id_produccion, p.semana, p.codigo_lote, p.fecha_empaque, p.fecha_entrega,
           p.cajas_procesadas, p.estiba_pallets, p.estado, p.id_cc, p.id_flete,
           f.codigo_finca, f.nombre AS nombre_finca,
           pr.codigo_productor, pr.nombre AS nombre_productor,
           s.codigo_sku, s.calidad AS calidad_sku,
           cc.cliente, cc.cedis, cc.acronimo AS acronimo_cc,
           p.id_camara, cam.nombre_camara
    FROM produccion p
    JOIN fincas f          ON f.id_finca      = p.id_finca
    JOIN productores pr    ON pr.id_productor = p.id_productor
    JOIN sku_pt s          ON s.id_sku        = p.id_sku
    JOIN cedis_cliente cc  ON cc.id_cc        = p.id_cc
    LEFT JOIN camaras cam  ON cam.id_camara   = p.id_camara
`;

// Ya salió en un despacho cerrado: no se planea
const YA_DESPACHADA = `
    EXISTS (SELECT 1 FROM despachos_detalle dd
            JOIN despachos d ON d.id_despacho = dd.id_despacho
            WHERE dd.id_produccion = p.id_produccion AND d.estado = 2)
`;

// Sin flete planeado activo (sin id_flete o el suyo está cancelado)
const SIN_FLETE = `
    (p.id_flete IS NULL OR EXISTS (SELECT 1 FROM fletes fx WHERE fx.id_flete = p.id_flete AND fx.estado = 0))
`;

const getLineasSinFlete = async ({ semana = null, fecha_empaque = null }) =>
    (await db.query(
        `${SELECT_LINEA}
         WHERE p.id_zona = $1
           AND ($2::INT IS NULL OR p.id_zona = $2)
           AND p.estado <> 0
           AND ${SIN_FLETE}
           AND NOT ${YA_DESPACHADA}
           AND ($3::INT  IS NULL OR p.semana = $3)
           AND ($4::DATE IS NULL OR p.fecha_empaque = $4)
         ORDER BY cc.acronimo, p.fecha_empaque, f.nombre, p.id_produccion`,
        [ZONA_COLIMA, zonaActual(), semana, fecha_empaque]
    )).rows;

// Bloquea y trae las líneas para validar (solo de la zona del usuario)
const getLineasParaFlete = async (client, ids) =>
    (await client.query(
        `SELECT p.id_produccion, p.codigo_lote, p.estado, p.id_cc, p.id_zona, p.id_flete,
                fx.estado AS estado_flete,
                ${YA_DESPACHADA} AS despachada
         FROM produccion p
         LEFT JOIN fletes fx ON fx.id_flete = p.id_flete
         WHERE p.id_produccion = ANY($1::INT[])
           AND ($2::INT IS NULL OR p.id_zona = $2)
         FOR UPDATE OF p`,
        [ids, zonaActual()]
    )).rows;

// ----------------------------------------------------------------------------
// Borradores
// ----------------------------------------------------------------------------
const getBorradores = async () =>
    (await db.query(
        `
        SELECT f.id_flete, f.fecha, f.id_cc, cc.cliente, cc.cedis, cc.acronimo AS acronimo_cc,
               f.id_linea_fletera, lf.razon_social,
               f.id_tarifa, f.presupuesto, f.monto_viaje, f.desviacion,
               f.id_motivo_n1, f.id_motivo_n2, f.id_motivo_n3, f.justificacion,
               m2.nombre AS motivo_n2, m3.nombre AS motivo_n3,
               f.fecha_registro, f.id_usuario,
               COALESCE((SELECT json_agg(json_build_object(
                            'id_concepto', fc.id_concepto, 'nombre', tc.nombre,
                            'monto', fc.monto, 'comentario', fc.comentario)
                          ORDER BY fc.id_flete_concepto)
                         FROM fletes_conceptos fc
                         JOIN tarifas_conceptos tc ON tc.id_concepto = fc.id_concepto
                         WHERE fc.id_flete = f.id_flete), '[]'::json) AS conceptos,
               COALESCE((SELECT json_agg(json_build_object(
                            'id_produccion', p.id_produccion, 'codigo_lote', p.codigo_lote,
                            'fecha_empaque', p.fecha_empaque, 'nombre_finca', fi.nombre,
                            'codigo_finca', fi.codigo_finca, 'codigo_sku', s.codigo_sku,
                            'calidad_sku', s.calidad, 'cajas_procesadas', p.cajas_procesadas,
                            'estiba_pallets', p.estiba_pallets, 'nombre_camara', cam.nombre_camara)
                          ORDER BY p.fecha_empaque, p.id_produccion)
                         FROM produccion p
                         JOIN fincas fi ON fi.id_finca = p.id_finca
                         JOIN sku_pt s  ON s.id_sku = p.id_sku
                         LEFT JOIN camaras cam ON cam.id_camara = p.id_camara
                         WHERE p.id_flete = f.id_flete), '[]'::json) AS lineas
        FROM fletes f
        JOIN cedis_cliente cc   ON cc.id_cc = f.id_cc
        JOIN lineas_fleteras lf ON lf.id_linea_fletera = f.id_linea_fletera
        LEFT JOIN motivos_desviacion m2 ON m2.id_motivo = f.id_motivo_n2
        LEFT JOIN motivos_desviacion m3 ON m3.id_motivo = f.id_motivo_n3
        WHERE f.tipo = 1 AND f.estado = $1 AND f.id_zona = $2
          AND ($3::INT IS NULL OR f.id_zona = $3)
        ORDER BY f.fecha, f.id_flete
        `,
        [ESTADO_BORRADOR, ZONA_COLIMA, zonaActual()]
    )).rows;

const bloquearBorrador = async (client, id_flete) =>
    (await client.query(
        `SELECT id_flete, tipo, estado, id_zona, id_cc
         FROM fletes
         WHERE id_flete = $1 AND ($2::INT IS NULL OR id_zona = $2)
         FOR UPDATE`,
        [id_flete, zonaActual()]
    )).rows[0];

// Motivos de nivel 2 y 3 (para validar que vengan del nivel correcto)
const getNivelesMotivos = async (client, ids) =>
    (await client.query(
        `SELECT id_motivo, nivel FROM motivos_desviacion WHERE estado = 1 AND id_motivo = ANY($1::INT[])`,
        [ids]
    )).rows;

const getConceptosActivos = async (client, ids) =>
    (await client.query(
        `SELECT id_concepto FROM tarifas_conceptos
         WHERE estado = 1 AND es_viaje = 0 AND id_concepto = ANY($1::INT[])`,
        [ids]
    )).rows.map((r) => Number(r.id_concepto));

const lineaFleteraActiva = async (client, id) =>
    Boolean((await client.query(
        `SELECT 1 FROM lineas_fleteras WHERE id_linea_fletera = $1 AND estado = 1`,
        [id]
    )).rowCount);

const crearBorrador = async (client, d, id_usuario) =>
    (await client.query(
        `INSERT INTO fletes
             (tipo, id_zona, id_cc, id_linea_fletera, fecha, monto_viaje,
              id_motivo_n1, id_motivo_n2, id_motivo_n3, justificacion, estado, id_usuario)
         VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING id_flete, presupuesto`,
        [ZONA_COLIMA, d.id_cc, d.id_linea_fletera, d.fecha, d.monto_viaje,
         d.id_motivo_n1, d.id_motivo_n2, d.id_motivo_n3, d.justificacion, ESTADO_BORRADOR, id_usuario ?? null]
    )).rows[0];

const actualizarBorrador = async (client, id_flete, d, id_usuario) =>
    (await client.query(
        `UPDATE fletes
         SET id_cc = $2, id_linea_fletera = $3, fecha = $4, monto_viaje = $5,
             id_motivo_n1 = $6, id_motivo_n2 = $7, id_motivo_n3 = $8,
             justificacion = $9, id_usuario = $10
         WHERE id_flete = $1 AND estado = $11
         RETURNING id_flete, presupuesto`,
        [id_flete, d.id_cc, d.id_linea_fletera, d.fecha, d.monto_viaje,
         d.id_motivo_n1, d.id_motivo_n2, d.id_motivo_n3, d.justificacion, id_usuario ?? null, ESTADO_BORRADOR]
    )).rows[0];

const reemplazarConceptos = async (client, id_flete, conceptos) => {
    await client.query(`DELETE FROM fletes_conceptos WHERE id_flete = $1`, [id_flete]);
    for (const c of conceptos) {
        await client.query(
            `INSERT INTO fletes_conceptos (id_flete, id_concepto, monto, comentario)
             VALUES ($1, $2, $3, $4)`,
            [id_flete, c.id_concepto, c.monto, c.comentario]
        );
    }
};

// Deja ligadas exactamente estas líneas al flete
const ligarLineas = async (client, id_flete, ids) => {
    await client.query(
        `UPDATE produccion SET id_flete = NULL
         WHERE id_flete = $1 AND NOT (id_produccion = ANY($2::INT[]))`,
        [id_flete, ids]
    );
    await client.query(
        `UPDATE produccion SET id_flete = $1 WHERE id_produccion = ANY($2::INT[])`,
        [id_flete, ids]
    );
};

const cancelarBorrador = async (client, id_flete, id_usuario) => {
    await client.query(`UPDATE produccion SET id_flete = NULL WHERE id_flete = $1`, [id_flete]);
    await client.query(
        `UPDATE fletes SET estado = 0, id_usuario = $2 WHERE id_flete = $1 AND estado = $3`,
        [id_flete, id_usuario ?? null, ESTADO_BORRADOR]
    );
};

const fletesPlaneadosModel = {
    getCatalogos,
    getTarifa,
    getIdMotivoFueraPresupuesto,
    getHijosMotivo,
    getLineasSinFlete,
    getLineasParaFlete,
    getBorradores,
    bloquearBorrador,
    getNivelesMotivos,
    getConceptosActivos,
    lineaFleteraActiva,
    crearBorrador,
    actualizarBorrador,
    reemplazarConceptos,
    ligarLineas,
    cancelarBorrador
};

export default fletesPlaneadosModel;
