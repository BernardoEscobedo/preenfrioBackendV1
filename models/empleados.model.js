import { db } from "../database/connection.database.js";

// ============================================================================
// EMPLEADOS
// ============================================================================
// Catálogo de personal. Es la base de 'usuarios': una cuenta siempre
// pertenece a un empleado, y de ahí sale el nombre real que se muestra en
// el dashboard (no el nombre de la cuenta).
//
// ZONA (v3): empleados.id_zona → zonas. SÍ afecta lo que ve el usuario:
// solo la producción, recepciones, despachos y cámaras de su zona (ver
// alcance.middleware.js). 'turno' sigue siendo descriptivo.
//
// El listado general trae a todos (también los dados de baja, al final):
// es la pantalla donde se administra el catálogo. getSinUsuario solo trae
// activos: no se le crea cuenta a alguien que ya no trabaja aquí.
// ============================================================================

const SELECT_EMPLEADO = `
    SELECT
        e.id_empleado, e.nombre, e.apellidos, e.turno, e.id_zona, e.estado,
        z.nombre AS nombre_zona
    FROM empleados e
    LEFT JOIN zonas z ON z.id_zona = e.id_zona
`;

// Lista con indicador de si ya tiene cuenta.
const getEmpleados = async () => {
    const result = await db.query(
        `
        SELECT
            e.id_empleado, e.nombre, e.apellidos, e.turno, e.id_zona, e.estado,
            z.nombre AS nombre_zona,
            CASE WHEN u.id_usuario IS NOT NULL THEN TRUE ELSE FALSE END AS tiene_usuario,
            u.id_usuario,
            u.usuario
        FROM empleados e
        LEFT JOIN zonas z    ON z.id_zona     = e.id_zona
        LEFT JOIN usuarios u ON u.id_empleado = e.id_empleado
        ORDER BY e.estado DESC, e.nombre, e.apellidos
        `
    );
    return result.rows;
};

const getEmpleadoById = async (id_empleado) => {
    const result = await db.query(`${SELECT_EMPLEADO} WHERE e.id_empleado = $1`, [id_empleado]);
    return result.rows[0];
};

// Empleados ACTIVOS que aún no tienen cuenta. Alimenta el dropdown del alta
// de usuarios.
const getSinUsuario = async () => {
    const result = await db.query(
        `
        ${SELECT_EMPLEADO}
        LEFT JOIN usuarios u ON u.id_empleado = e.id_empleado
        WHERE u.id_usuario IS NULL
          AND e.estado = 1
        ORDER BY e.nombre, e.apellidos
        `
    );
    return result.rows;
};

const createEmpleado = async ({ nombre, apellidos, turno, id_zona }) => {
    const result = await db.query(
        `
        INSERT INTO empleados (nombre, apellidos, turno, id_zona)
        VALUES ($1, $2, $3, $4)
        RETURNING *
        `,
        [nombre, apellidos, turno, id_zona]
    );
    return result.rows[0];
};

const updateEmpleado = async (id_empleado, { nombre, apellidos, turno, id_zona }) => {
    const result = await db.query(
        `
        UPDATE empleados
        SET nombre = $1, apellidos = $2, turno = $3, id_zona = $4
        WHERE id_empleado = $5
        RETURNING *
        `,
        [nombre, apellidos, turno, id_zona, id_empleado]
    );
    return result.rows[0];
};

// Si el empleado tiene cuenta, la FK lo impide (error 23503) y el
// controller lo traduce a un mensaje entendible.
const deleteEmpleado = async (id_empleado) => {
    const result = await db.query(`DELETE FROM empleados WHERE id_empleado = $1 RETURNING *`, [id_empleado]);
    return result.rows[0];
};

const empleadosModel = {
    getEmpleados,
    getEmpleadoById,
    getSinUsuario,
    createEmpleado,
    updateEmpleado,
    deleteEmpleado
};

export default empleadosModel;
