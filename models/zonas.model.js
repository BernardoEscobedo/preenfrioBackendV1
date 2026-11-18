import { db } from "../database/connection.database.js";

// ============================================================================
// ZONAS · catálogo (CHIAPAS / COLIMA / TABASCO)
// ============================================================================
const getZonas = async () =>
    (await db.query(`SELECT id_zona, nombre, clave, estado FROM zonas WHERE estado = 1 ORDER BY id_zona`)).rows;

const existeZona = async (id_zona) =>
    (await db.query(`SELECT 1 FROM zonas WHERE id_zona = $1 AND estado = 1`, [id_zona])).rowCount > 0;

export default { getZonas, existeZona };
