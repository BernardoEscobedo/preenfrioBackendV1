import { db } from "../database/connection.database.js";

// ============================================================================
// EVIDENCIA DE RECEPCIÓN · recepciones_evidencia
// ============================================================================
// crear() recibe el CLIENTE de la transacción de la recepción: la evidencia
// se guarda junto con la recepción o no se guarda nada.
// ============================================================================

const crear = async (c, e) =>
    (await c.query(
        `INSERT INTO recepciones_evidencia (
            id_lote, grupo, ids_produccion, ids_recepcion, id_camara, tipo_archivo,
            nombre_archivo, nombre_original, mime_type, tamano_bytes,
            sharepoint_drive_id, sharepoint_item_id, token_carga_id, id_usuario
         ) VALUES ($1, $2, $3::INT[], $4::INT[], $5, 1, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id_evidencia`,
        [e.id_lote, e.grupo, e.ids_produccion, e.ids_recepcion, e.id_camara,
         e.nombre_archivo, e.nombre_original, e.mime_type, e.tamano_bytes,
         e.sharepoint_drive_id, e.sharepoint_item_id, e.token_carga_id, e.id_usuario]
    )).rows[0];

/** ¿Alguno de estos archivos ya está registrado? (evita reusar fotos) */
const yaRegistrados = async (c, itemIds) =>
    (await c.query(
        `SELECT sharepoint_item_id FROM recepciones_evidencia WHERE sharepoint_item_id = ANY($1::TEXT[])`,
        [itemIds]
    )).rows.map((r) => r.sharepoint_item_id);

const listarPorProduccion = async (id_produccion) =>
    (await db.query(
        `SELECT e.id_evidencia, e.id_lote, e.grupo, e.tipo_archivo, e.nombre_archivo,
                e.mime_type, e.id_camara, e.ids_recepcion, e.ids_produccion, e.fecha_hora,
                u.usuario
         FROM recepciones_evidencia e
         LEFT JOIN usuarios u ON u.id_usuario = e.id_usuario
         WHERE $1 = ANY(e.ids_produccion)
         ORDER BY e.fecha_hora, e.grupo, e.id_evidencia`,
        [id_produccion]
    )).rows;

const getById = async (id_evidencia) =>
    (await db.query(`SELECT * FROM recepciones_evidencia WHERE id_evidencia = $1`, [id_evidencia])).rows[0];

const recepcionEvidenciasModel = { crear, yaRegistrados, listarPorProduccion, getById };
export default recepcionEvidenciasModel;
