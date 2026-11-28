import { db } from "../database/connection.database.js";
import { zonasActuales } from "../utils/contextoZona.js";

// ============================================================================
// CÁMARAS
// ============================================================================
// Catálogo de las cámaras físicas. La capacidad que se define aquí es el
// tope que respetan los triggers de recepción y de cola: si se captura mal,
// el sistema mandará fruta a la cola de más o de menos.
//
// ALCANCE POR CÁMARA
//   getCamaras recibe `camaras` desde el middleware cargarAlcance:
//       null   -> sin restricción (Admin / Coordinador)
//       [1,2]  -> solo esas cámaras (Supervisor / Operativo)
//
//   Filtrar este catálogo tiene un efecto colateral valioso: TODOS los
//   dropdowns del sistema se acotan solos. Un supervisor de Doña Nelly ya
//   no podrá siquiera elegir Fortaleza al mover inventario, porque su lista
//   no la trae. Previene errores de captura, no solo fugas de información.
//
// ZONA (v3)
//   Cada cámara pertenece a una zona (camaras.id_zona → zonas). Además del
//   alcance por cámara, las listas solo traen las de la zona del usuario
//   (utils/contextoZona.js). Admin, gerente y analista ven todas.
//
// getCamaras NO filtra por estado a propósito: es también la pantalla del
// catálogo, y el admin tiene que poder ver las cámaras fuera de servicio.
// ============================================================================

const SELECT_CAMARA = `
    SELECT c.*, z.nombre AS nombre_zona
    FROM camaras c
    LEFT JOIN zonas z ON z.id_zona = c.id_zona
`;

// Lista filtrada por alcance y zona. Las fuera de servicio salen al final.
const getCamaras = async (camaras = null) => {
    const result = await db.query(
        `
        ${SELECT_CAMARA}
        WHERE ($1::INT[] IS NULL OR c.id_camara = ANY($1))
          AND ($2::INT[] IS NULL OR c.id_zona = ANY($2))
        ORDER BY c.estado DESC, c.id_zona, c.tipo_camara, c.nombre_camara
        `,
        [camaras, zonasActuales()]
    );
    return result.rows;
};

// Una cámara por ID.
// No filtra por alcance: el controller compara el resultado para poder
// distinguir entre "no existe" (404) y "no es tuya" (403).
const getCamaraById = async (id_camara) => {
    const result = await db.query(`${SELECT_CAMARA} WHERE c.id_camara = $1`, [id_camara]);
    return result.rows[0];
};

// Cámaras OPERATIVAS por tipo: 1=preenfrío · 2=conservación, de la zona.
const getCamarasByTipo = async (tipo_camara, camaras = null) => {
    const result = await db.query(
        `
        ${SELECT_CAMARA}
        WHERE c.tipo_camara = $1
          AND c.estado = 1
          AND ($2::INT[] IS NULL OR c.id_camara = ANY($2))
          AND ($3::INT[] IS NULL OR c.id_zona = ANY($3))
        ORDER BY c.nombre_camara
        `,
        [tipo_camara, camaras, zonasActuales()]
    );
    return result.rows;
};

const createCamara = async ({
    nombre_camara,
    tipo_camara,
    ubicacion,
    id_zona,
    capacidad_max_tarimas,
    capacidad_max_cajas,
    capacidad_max_bloques
}) => {
    const result = await db.query(
        `
        INSERT INTO camaras (
            nombre_camara, tipo_camara, ubicacion, id_zona,
            capacidad_max_tarimas, capacidad_max_cajas, capacidad_max_bloques
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING *
        `,
        [nombre_camara, tipo_camara, ubicacion, id_zona, capacidad_max_tarimas, capacidad_max_cajas, capacidad_max_bloques]
    );
    return result.rows[0];
};

const updateCamara = async (
    id_camara,
    { nombre_camara, tipo_camara, ubicacion, id_zona, capacidad_max_tarimas, capacidad_max_cajas, capacidad_max_bloques }
) => {
    const result = await db.query(
        `
        UPDATE camaras
        SET
            nombre_camara = $1,
            tipo_camara = $2,
            ubicacion = $3,
            id_zona = $4,
            capacidad_max_tarimas = $5,
            capacidad_max_cajas = $6,
            capacidad_max_bloques = $7
        WHERE id_camara = $8
        RETURNING *
        `,
        [nombre_camara, tipo_camara, ubicacion, id_zona, capacidad_max_tarimas, capacidad_max_cajas, capacidad_max_bloques, id_camara]
    );
    return result.rows[0];
};

const deleteCamara = async (id_camara) => {
    const result = await db.query(`DELETE FROM camaras WHERE id_camara = $1 RETURNING *`, [id_camara]);
    return result.rows[0];
};

// Cuánto se está usando la cámara ahora mismo.
// Se consulta antes de reducir su capacidad: bajarla por debajo de lo que
// ya tiene dentro dejaría el inventario sobreocupado.
const getOcupacionActual = async (id_camara) => {
    const result = await db.query(
        `
        SELECT
            COALESCE(SUM(cantidad_tarimas), 0) AS tarimas_ocupadas,
            COALESCE(SUM(cantidad_cajas), 0)   AS cajas_ocupadas
        FROM ocupaciones_camaras
        WHERE id_camara = $1 AND tipo_ocupacion = 1 AND estado = 1
        `,
        [id_camara]
    );
    return result.rows[0];
};

const camarasModel = {
    getCamaras,
    getCamaraById,
    getCamarasByTipo,
    createCamara,
    updateCamara,
    deleteCamara,
    getOcupacionActual
};

export default camarasModel;
