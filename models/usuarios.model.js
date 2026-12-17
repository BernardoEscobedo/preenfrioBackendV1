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
// v4.1 · ALERTA DE ACCESOS INCOMPLETOS
//   Una cuenta habilitada y no admin está incompleta si:
//     · no tiene zonas, o
//     · no tiene permisos, o
//     · tiene permisos de un módulo que trabaja POR CÁMARA y no tiene cámaras.
//   Módulos por cámara (MODULOS_CON_CAMARA): producción, recepciones,
//   procesos en cámara (cola), bloques y pulpeos, movimientos, despachos y
//   mantenimientos. Excepción: produccion.planear_flete solo usa la zona.
//   Inicio, costos y catálogos no necesitan cámaras.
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
export const MODULOS_CON_CAMARA = [
    "produccion",
    "recepciones",
    "cola",
    "pulpeos",
    "movimientos",
    "despachos",
    "mantenimientos"
];
// Acciones de esos módulos que NO necesitan cámara
export const ACCIONES_SIN_CAMARA = ["produccion.planear_flete"];

const lista = (arr) => arr.map((v) => `'${v}'`).join(", ");

// Subconsultas reutilizables (u = usuarios)
const SQL_ZONAS = `
    SELECT COUNT(*)::INT
      FROM usuarios_zonas uz
      JOIN zonas zz ON zz.id_zona = uz.id_zona AND zz.estado = 1
     WHERE uz.id_usuario = u.id_usuario`;
const SQL_CAMARAS = `
    SELECT COUNT(*)::INT
      FROM usuarios_camaras uc
      JOIN camaras c ON c.id_camara = uc.id_camara AND c.estado = 1
     WHERE uc.id_usuario = u.id_usuario AND uc.fecha_fin IS NULL`;
const SQL_PERMISOS = `
    SELECT COUNT(*)::INT
      FROM usuarios_permisos up
      JOIN permisos p ON p.id_permiso = up.id_permiso AND p.estado = 1
     WHERE up.id_usuario = u.id_usuario`;
const SQL_PERMISOS_CON_CAMARA = `${SQL_PERMISOS}
       AND p.modulo IN (${lista(MODULOS_CON_CAMARA)})
       AND p.clave NOT IN (${lista(ACCIONES_SIN_CAMARA)})`;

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
        (${SQL_ZONAS})               AS zonas_asignadas,
        (${SQL_CAMARAS})             AS camaras_asignadas,
        (${SQL_PERMISOS})            AS permisos_asignados,
        (${SQL_PERMISOS_CON_CAMARA}) AS permisos_con_camara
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
// Cuentas HABILITADAS, no admin, con accesos incompletos (ver v4.1):
// sin zonas, sin permisos, o con permisos por cámara y sin cámaras.
// (GET /usuarios/sincamaras)
const getSinCamaras = async () => {
    const result = await db.query(
        `
        SELECT *,
               CASE
                   WHEN zonas_asignadas = 0 THEN 'Sin zonas'
                   WHEN permisos_asignados = 0 THEN 'Sin permisos'
                   ELSE 'Sin cámaras'
               END AS problema
        FROM (
            SELECT
                u.id_usuario, u.usuario, u.id_role, r.tipo AS rol,
                e.nombre AS nombre_empleado, e.apellidos AS apellidos_empleado,
                (${SQL_ZONAS})               AS zonas_asignadas,
                (${SQL_CAMARAS})             AS camaras_asignadas,
                (${SQL_PERMISOS})            AS permisos_asignados,
                (${SQL_PERMISOS_CON_CAMARA}) AS permisos_con_camara
            FROM usuarios u
            JOIN roles     r ON r.id_role     = u.id_role
            JOIN empleados e ON e.id_empleado = u.id_empleado
            WHERE u.estado = 1
              AND NOT u.es_admin
        ) x
        WHERE zonas_asignadas = 0
           OR permisos_asignados = 0
           OR (permisos_con_camara > 0 AND camaras_asignadas = 0)
        ORDER BY usuario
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
