import { db } from "../database/connection.database.js";
import { conContextoAuditoria } from "../utils/auditoriaContexto.js";

// ============================================================================
// USUARIOS
// ============================================================================
// Cuentas de acceso. Cada una pertenece a un empleado (de ahí sale el
// nombre real) y tiene un rol que hoy es SOLO EL PUESTO que se muestra.
//
// v4 · ACCESOS POR USUARIO
//   Lo que ve y hace cada cuenta lo asigna el admin en el modal de Permisos
//   (/api/preenfrio/permisos/usuarios/:id):
//     usuarios.es_admin    acceso a todo
//     usuarios_zonas       zonas donde trabaja
//     usuarios_camaras     cámaras (histórico con fecha_fin)
//     usuarios_permisos    módulos y acciones
//   Se retira la "zona de trabajo" de este módulo: ahí solo se asignaban
//   cámaras, sin zonas, y el usuario podía quedar sin ver nada.
//
//   alcance_total se conserva por compatibilidad y ahora es = es_admin.
//
// ZONA DEL EMPLEADO (empleados.id_zona): solo informativa, dónde trabaja la
// persona. NO decide qué ve.
//
// SOBRE EL HASH
//   password_hash NUNCA se devuelve en las consultas de lectura. Solo el
//   login lo trae (auth.model.js).
//
// ESTADO DE LA CUENTA
//   1 habilitada · 0 deshabilitada. verifyToken consulta esta columna en
//   cada petición: el corte surte efecto al instante.
//
// ÚLTIMO ADMINISTRADOR
//   Lo protege la BD (trg_candado_admin, sobre es_admin y estado). El
//   controller revisa antes con contarAdminsActivos para dar un mensaje
//   claro; el trigger cubre la carrera entre dos admins.
//
// v3.0 · HISTORIAL
//   Cada habilitación o deshabilitación queda en historial_estados por
//   trigger. setEstado fija el usuario y el motivo con
//   conContextoAuditoria para que el trigger los registre.
//
//   Si el empleado se da de baja (módulo de bajas), su cuenta se
//   deshabilita sola por trigger y también queda en el historial.
// ============================================================================

const SELECT_USUARIO = `
    SELECT
        u.id_usuario,
        u.usuario,
        u.id_role,
        r.tipo              AS rol,
        u.estado,
        CASE u.estado
            WHEN 1 THEN 'Habilitada'
            WHEN 0 THEN 'Deshabilitada'
            ELSE 'Otro'
        END                 AS estado_texto,
        u.es_admin,
        u.es_admin          AS alcance_total,
        u.id_empleado,
        e.nombre            AS nombre_empleado,
        e.apellidos         AS apellidos_empleado,
        e.estado            AS empleado_estado,
        e.turno,
        e.id_zona,
        z.nombre            AS zona,
        r.descripcion       AS rol_descripcion,
        (SELECT COUNT(*)::INT
           FROM usuarios_zonas uz
           JOIN zonas zz ON zz.id_zona = uz.id_zona AND zz.estado = 1
          WHERE uz.id_usuario = u.id_usuario
        ) AS zonas_asignadas,
        (SELECT COUNT(*)::INT
           FROM usuarios_camaras uc
           JOIN camaras c ON c.id_camara = uc.id_camara AND c.estado = 1
          WHERE uc.id_usuario = u.id_usuario AND uc.fecha_fin IS NULL
        ) AS camaras_asignadas
    FROM usuarios u
    JOIN roles     r ON r.id_role     = u.id_role
    JOIN empleados e ON e.id_empleado = u.id_empleado
    LEFT JOIN zonas z ON z.id_zona    = e.id_zona
`;

// ---------------------------------------------------------
// CONSULTAS
// ---------------------------------------------------------

// Las deshabilitadas salen al final; los admins primero.
const getUsuarios = async () => {
    const result = await db.query(
        `${SELECT_USUARIO} ORDER BY u.estado DESC, u.es_admin DESC, u.usuario`
    );
    return result.rows;
};

const getUsuarioById = async (id_usuario) => {
    const result = await db.query(
        `${SELECT_USUARIO} WHERE u.id_usuario = $1`,
        [id_usuario]
    );
    return result.rows[0];
};

// Una cuenta deshabilitada sigue ocupando su nombre.
const existeUsuario = async (usuario, id_excluir = null) => {
    const result = await db.query(
        `
        SELECT id_usuario FROM usuarios
        WHERE LOWER(usuario) = LOWER($1)
          AND ($2::INT IS NULL OR id_usuario <> $2)
        `,
        [usuario, id_excluir]
    );
    return result.rows.length > 0;
};

// Cuentas HABILITADAS que no son admin y no tienen zona o no tienen cámara
// activa asignada: no ven datos. (GET /usuarios/sincamaras)
const getSinCamaras = async () => {
    const result = await db.query(
        `
        SELECT
            u.id_usuario, u.usuario, u.id_role, r.tipo AS rol,
            e.nombre AS nombre_empleado, e.apellidos AS apellidos_empleado
        FROM usuarios u
        JOIN roles     r ON r.id_role     = u.id_role
        JOIN empleados e ON e.id_empleado = u.id_empleado
        WHERE u.estado = 1
          AND NOT u.es_admin
          AND (
                NOT EXISTS (
                    SELECT 1 FROM usuarios_zonas uz
                    JOIN zonas z ON z.id_zona = uz.id_zona AND z.estado = 1
                    WHERE uz.id_usuario = u.id_usuario
                )
             OR NOT EXISTS (
                    SELECT 1 FROM usuarios_camaras uc
                    JOIN camaras c ON c.id_camara = uc.id_camara AND c.estado = 1
                    WHERE uc.id_usuario = u.id_usuario AND uc.fecha_fin IS NULL
                )
          )
        ORDER BY u.usuario
        `
    );
    return result.rows;
};

// Admins habilitados (es_admin) sin contar al indicado.
const contarAdminsActivos = async (id_excluir = null) => {
    const result = await db.query(
        `
        SELECT COUNT(*)::INT AS total
        FROM usuarios
        WHERE es_admin
          AND estado = 1
          AND ($1::INT IS NULL OR id_usuario <> $1)
        `,
        [id_excluir]
    );
    return result.rows[0].total;
};

// Estado del empleado al que se le va a ligar una cuenta. Una cuenta nueva
// para alguien dado de baja sería un acceso abierto para quien ya no
// trabaja aquí.
const getEstadoEmpleado = async (id_empleado) => {
    const result = await db.query(
        `SELECT estado, nombre, apellidos FROM empleados WHERE id_empleado = $1`,
        [id_empleado]
    );
    return result.rows[0];
};

// ---------------------------------------------------------
// ALTA Y EDICIÓN
// ---------------------------------------------------------
// es_admin NO se toca aquí: lo asigna el modal de Permisos.

const createUsuario = async ({ usuario, password_hash, id_empleado, id_role }) => {
    const result = await db.query(
        `
        INSERT INTO usuarios (usuario, password_hash, id_empleado, id_role)
        VALUES ($1, $2, $3, $4)
        RETURNING id_usuario, usuario, id_empleado, id_role, estado
        `,
        [usuario, password_hash, id_empleado, id_role]
    );
    return result.rows[0];
};

// La contraseña y el estado tienen sus propios métodos.
const updateUsuario = async (id_usuario, { usuario, id_empleado, id_role }) => {
    const result = await db.query(
        `
        UPDATE usuarios
        SET usuario = $1, id_empleado = $2, id_role = $3
        WHERE id_usuario = $4
        RETURNING id_usuario, usuario, id_empleado, id_role, estado
        `,
        [usuario, id_empleado, id_role, id_usuario]
    );
    return result.rows[0];
};

// Habilitar (1) o deshabilitar (0). Queda en el historial con quién lo
// hizo y por qué.
const setEstado = async (id_usuario, estado, { id_usuario_accion, motivo }) => {
    return conContextoAuditoria(
        { id_usuario: id_usuario_accion, motivo },
        async (client) => {
            const result = await client.query(
                `
                UPDATE usuarios SET estado = $1
                WHERE id_usuario = $2
                RETURNING id_usuario, usuario, id_role, estado
                `,
                [estado, id_usuario]
            );
            return result.rows[0];
        }
    );
};

const resetPassword = async (id_usuario, password_hash) => {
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

// Solo prospera con cuentas sin registros (altas por error). La FK de
// recepciones, movimientos, evidencias e historial lo impide si ya operó.
const deleteUsuario = async (id_usuario) => {
    const result = await db.query(
        `DELETE FROM usuarios WHERE id_usuario = $1 RETURNING id_usuario, usuario`,
        [id_usuario]
    );
    return result.rows[0];
};

// ---------------------------------------------------------
// ROLES (catálogo de solo lectura: el puesto)
// ---------------------------------------------------------
const getRoles = async () => {
    const result = await db.query(`SELECT * FROM roles ORDER BY id_role`);
    return result.rows;
};

const usuariosModel = {
    getUsuarios,
    getUsuarioById,
    existeUsuario,
    getSinCamaras,
    contarAdminsActivos,
    getEstadoEmpleado,
    createUsuario,
    updateUsuario,
    setEstado,
    resetPassword,
    deleteUsuario,
    getRoles
};

export default usuariosModel;
