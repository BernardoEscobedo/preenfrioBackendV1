import { db } from "../database/connection.database.js";

// ============================================================================
// AUTENTICACIÓN
// ============================================================================
// El login necesita más que las credenciales: trae los datos de la cuenta,
// el nombre del empleado (para el saludo del dashboard), si es
// administrador, y las zonas y cámaras asignadas (para que el frontend sepa
// qué mostrar).
//
// Todo en una sola consulta: si el login hiciera tres viajes a la BD, el
// arranque de sesión se sentiría lento sin necesidad.
//
// v2.2 · CUENTAS DESHABILITADAS
//   buscarPorUsuario exige estado = 1: una cuenta deshabilitada no puede
//   iniciar sesión.
//
//   Se filtra en el SQL y no en el controller a propósito. Así el
//   controller devuelve el mismo "usuario o contraseña incorrectos" que
//   para una cuenta inexistente, sin revelar que la cuenta existe pero está
//   bloqueada — que es justo lo que un atacante querría confirmar.
//
// v4 · ACCESOS POR USUARIO
//   El acceso ya no sale del rol: lo asigna el admin a cada usuario.
//     es_admin   usuarios.es_admin            acceso a todo
//     zonas      fn_zonas_usuario(id)         admin: todas las activas
//     camaras    fn_camaras_usuario(id)       admin: todas las activas
//   Los módulos y acciones los entrega GET /permisos/mios.
//   El rol (r.tipo) se sigue devolviendo solo como el PUESTO que se muestra.
//
//   id_zona / zona del EMPLEADO se conservan para mostrar dónde trabaja la
//   persona; NO deciden qué ve. Lo que ve lo deciden "zonas" y "camaras".
//
//   La restricción real vive en el backend (verifyToken + cargarAlcance);
//   estos datos son para que el frontend muestre avisos y filtros.
// ============================================================================

const COLUMNAS_CUENTA = `
            u.id_usuario,
            u.usuario,
            u.id_role,
            u.estado,
            u.es_admin,
            r.tipo              AS rol,
            u.id_empleado,
            e.nombre            AS nombre_empleado,
            e.apellidos         AS apellidos_empleado,
            e.turno,
            e.id_zona,
            z.nombre            AS zona,
            fn_zonas_usuario(u.id_usuario)   AS zonas,
            fn_camaras_usuario(u.id_usuario) AS camaras`;

/**
 * Busca un usuario HABILITADO por su nombre de cuenta.
 * Devuelve el hash para que el controller lo compare con bcrypt —
 * la comparación NUNCA se hace en SQL.
 */
const buscarPorUsuario = async (usuario) => {
    const result = await db.query(
        `
        SELECT
            u.password_hash,${COLUMNAS_CUENTA}
        FROM usuarios u
        JOIN roles     r ON r.id_role     = u.id_role
        JOIN empleados e ON e.id_empleado = u.id_empleado
        LEFT JOIN zonas z ON z.id_zona    = e.id_zona
        WHERE u.usuario = $1
          AND u.estado = 1
        `,
        [usuario]
    );
    return result.rows[0];
};

/**
 * Perfil del usuario de la sesión, sin el hash.
 * Se usa para refrescar los datos sin obligar a volver a iniciar sesión.
 *
 * v2.2: también exige estado = 1. Si a alguien se le deshabilita la cuenta
 * mientras tiene la sesión abierta, la siguiente llamada a /perfil devuelve
 * 404 y el frontend lo manda al login.
 */
const getPerfil = async (id_usuario) => {
    const result = await db.query(
        `
        SELECT${COLUMNAS_CUENTA}
        FROM usuarios u
        JOIN roles     r ON r.id_role     = u.id_role
        JOIN empleados e ON e.id_empleado = u.id_empleado
        LEFT JOIN zonas z ON z.id_zona    = e.id_zona
        WHERE u.id_usuario = $1
          AND u.estado = 1
        `,
        [id_usuario]
    );
    return result.rows[0];
};

/**
 * Nombres de las cámaras asignadas, para mostrarlas en el dashboard.
 * Va aparte del login porque no siempre hacen falta.
 *
 * v2.2: se añade el filtro de cámaras operativas. fn_camaras_usuario ya las
 * excluye, pero dejarlo explícito evita depender de ese detalle si algún
 * día cambia la función.
 */
const getCamarasAsignadas = async (id_usuario) => {
    const result = await db.query(
        `
        SELECT c.id_camara, c.nombre_camara, c.tipo_camara, c.ubicacion
        FROM camaras c
        WHERE c.id_camara = ANY(fn_camaras_usuario($1))
          AND c.estado = 1
        ORDER BY c.tipo_camara, c.nombre_camara
        `,
        [id_usuario]
    );
    return result.rows;
};

/**
 * Solo el hash, para verificar la contraseña actual al cambiarla.
 * Exige cuenta habilitada: quien ya no tiene acceso tampoco debe poder
 * cambiar su contraseña.
 */
const getHash = async (id_usuario) => {
    const result = await db.query(
        `SELECT password_hash FROM usuarios WHERE id_usuario = $1 AND estado = 1`,
        [id_usuario]
    );
    return result.rows[0]?.password_hash ?? null;
};

const actualizarPassword = async (id_usuario, password_hash) => {
    const result = await db.query(
        `
        UPDATE usuarios SET password_hash = $1
        WHERE id_usuario = $2
        RETURNING id_usuario, usuario
        `,
        [password_hash, id_usuario]
    );
    return result.rows[0];
};

const authModel = {
    buscarPorUsuario,
    getPerfil,
    getCamarasAsignadas,
    getHash,
    actualizarPassword
};

export default authModel;
