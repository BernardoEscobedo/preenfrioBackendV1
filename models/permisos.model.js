import { db } from "../database/connection.database.js";

// ============================================================================
// PERMISOS POR USUARIO
// ============================================================================
// Lo que cada usuario puede hacer ya no sale del rol: se asigna a mano.
//   usuarios.es_admin   acceso a todo
//   usuarios_permisos   módulos y acciones (catálogo permisos)
//   usuarios_zonas      zonas en las que trabaja (una o varias)
//   usuarios_camaras    cámaras en las que trabaja (vigentes: fecha_fin NULL)
// El candado del último admin lo pone la BD (trg_candado_admin).
// ============================================================================

// ----------------------------------------------------------------------------
// Catálogos para la pantalla de permisos
// ----------------------------------------------------------------------------
const getCatalogo = async () => {
    const [permisos, zonas, camaras, usuarios] = await Promise.all([
        db.query(
            `SELECT id_permiso, clave, grupo, modulo, modulo_nombre, accion, nombre, orden
             FROM permisos WHERE estado = 1 ORDER BY orden`
        ),
        db.query(`SELECT id_zona, nombre FROM zonas WHERE estado = 1 ORDER BY id_zona`),
        db.query(
            `SELECT c.id_camara, c.nombre_camara, c.tipo_camara, c.id_zona, z.nombre AS zona
             FROM camaras c JOIN zonas z ON z.id_zona = c.id_zona
             WHERE c.estado = 1 AND NOT c.es_temporal
             ORDER BY c.id_zona, c.tipo_camara, c.nombre_camara`
        ),
        db.query(
            `SELECT u.id_usuario, u.usuario, u.es_admin,
                    trim(e.nombre || ' ' || e.apellidos) AS nombre, r.descripcion AS puesto
             FROM usuarios u
             JOIN empleados e ON e.id_empleado = u.id_empleado
             JOIN roles r     ON r.id_role = u.id_role
             WHERE u.estado = 1
             ORDER BY e.nombre, e.apellidos`
        )
    ]);
    return { permisos: permisos.rows, zonas: zonas.rows, camaras: camaras.rows, usuarios: usuarios.rows };
};

// Un usuario con sus asignaciones
const getUsuario = async (ejecutor, id_usuario, bloquear = false) =>
    (
        await ejecutor.query(
            `SELECT u.id_usuario, u.usuario, u.estado, u.es_admin,
                    trim(e.nombre || ' ' || e.apellidos) AS nombre, r.descripcion AS puesto,
                    COALESCE((SELECT array_agg(up.id_permiso ORDER BY up.id_permiso)
                              FROM usuarios_permisos up WHERE up.id_usuario = u.id_usuario), '{}') AS permisos,
                    COALESCE((SELECT array_agg(uz.id_zona ORDER BY uz.id_zona)
                              FROM usuarios_zonas uz WHERE uz.id_usuario = u.id_usuario), '{}') AS zonas,
                    COALESCE((SELECT array_agg(uc.id_camara ORDER BY uc.id_camara)
                              FROM usuarios_camaras uc
                              JOIN camaras c ON c.id_camara = uc.id_camara
                              WHERE uc.id_usuario = u.id_usuario AND uc.fecha_fin IS NULL
                                AND c.estado = 1 AND NOT c.es_temporal), '{}') AS camaras
             FROM usuarios u
             JOIN empleados e ON e.id_empleado = u.id_empleado
             JOIN roles r     ON r.id_role = u.id_role
             WHERE u.id_usuario = $1
             ${bloquear ? "FOR UPDATE OF u" : ""}`,
            [id_usuario]
        )
    ).rows[0];

// Lo que puede el usuario de la sesión (lo usan los middlewares y el front)
const getAcceso = async (id_usuario) =>
    (
        await db.query(
            `SELECT u.id_usuario, u.es_admin,
                    fn_permisos_usuario(u.id_usuario) AS permisos,
                    fn_zonas_usuario(u.id_usuario)    AS zonas,
                    fn_camaras_usuario(u.id_usuario)  AS camaras
             FROM usuarios u
             WHERE u.id_usuario = $1 AND u.estado = 1`,
            [id_usuario]
        )
    ).rows[0];

// Nombres de zonas (para el selector de zona de trabajo)
const getZonasDetalle = async (ids) =>
    (
        await db.query(`SELECT id_zona, nombre FROM zonas WHERE estado = 1 AND id_zona = ANY($1::INT[]) ORDER BY id_zona`, [ids])
    ).rows.map((r) => ({ id_zona: Number(r.id_zona), nombre: r.nombre }));

// ----------------------------------------------------------------------------
// Validaciones contra catálogo (dentro de la transacción)
// ----------------------------------------------------------------------------
const getPermisosValidos = async (c, ids) =>
    (await c.query(`SELECT id_permiso FROM permisos WHERE estado = 1 AND id_permiso = ANY($1::INT[])`, [ids])).rows.map((r) =>
        Number(r.id_permiso)
    );

const getZonasValidas = async (c, ids) =>
    (await c.query(`SELECT id_zona FROM zonas WHERE estado = 1 AND id_zona = ANY($1::INT[])`, [ids])).rows.map((r) => Number(r.id_zona));

const getCamarasValidas = async (c, ids) =>
    (
        await c.query(
            `SELECT id_camara, id_zona, nombre_camara FROM camaras
             WHERE estado = 1 AND NOT es_temporal AND id_camara = ANY($1::INT[])`,
            [ids]
        )
    ).rows;

// ----------------------------------------------------------------------------
// Escritura
// ----------------------------------------------------------------------------
const usuarioEnSesion = (c, id_usuario, motivo) =>
    c.query(`SELECT set_config('app.id_usuario', $1, true), set_config('app.motivo', $2, true)`, [
        id_usuario ? String(id_usuario) : "",
        motivo
    ]);

const setAdmin = (c, id_usuario, es_admin) => c.query(`UPDATE usuarios SET es_admin = $2 WHERE id_usuario = $1`, [id_usuario, es_admin]);

const reemplazarPermisos = async (c, id_usuario, ids, id_asigna) => {
    await c.query(`DELETE FROM usuarios_permisos WHERE id_usuario = $1 AND NOT (id_permiso = ANY($2::INT[]))`, [id_usuario, ids]);
    if (ids.length) {
        await c.query(
            `INSERT INTO usuarios_permisos (id_usuario, id_permiso, id_usuario_asigna)
             SELECT $1, unnest($2::INT[]), $3
             ON CONFLICT (id_usuario, id_permiso) DO NOTHING`,
            [id_usuario, ids, id_asigna ?? null]
        );
    }
};

const reemplazarZonas = async (c, id_usuario, ids, id_asigna) => {
    await c.query(`DELETE FROM usuarios_zonas WHERE id_usuario = $1 AND NOT (id_zona = ANY($2::INT[]))`, [id_usuario, ids]);
    if (ids.length) {
        await c.query(
            `INSERT INTO usuarios_zonas (id_usuario, id_zona, id_usuario_asigna)
             SELECT $1, unnest($2::INT[]), $3
             ON CONFLICT (id_usuario, id_zona) DO NOTHING`,
            [id_usuario, ids, id_asigna ?? null]
        );
    }
};

// Cámaras: se cierran las que se quitan (queda el historial) y se abren las nuevas
const reemplazarCamaras = async (c, id_usuario, ids) => {
    await c.query(
        `UPDATE usuarios_camaras SET fecha_fin = CURRENT_TIMESTAMP
         WHERE id_usuario = $1 AND fecha_fin IS NULL AND NOT (id_camara = ANY($2::INT[]))`,
        [id_usuario, ids]
    );
    if (ids.length) {
        await c.query(
            `INSERT INTO usuarios_camaras (id_usuario, id_camara)
             SELECT $1, x FROM unnest($2::INT[]) AS x
             WHERE NOT EXISTS (SELECT 1 FROM usuarios_camaras uc
                               WHERE uc.id_usuario = $1 AND uc.id_camara = x AND uc.fecha_fin IS NULL)`,
            [id_usuario, ids]
        );
    }
};

export default {
    getCatalogo,
    getUsuario,
    getAcceso,
    getZonasDetalle,
    getPermisosValidos,
    getZonasValidas,
    getCamarasValidas,
    usuarioEnSesion,
    setAdmin,
    reemplazarPermisos,
    reemplazarZonas,
    reemplazarCamaras
};
