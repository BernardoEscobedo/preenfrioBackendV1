import { db } from "../database/connection.database.js";

// ============================================================================
// MOTIVOS DE DESVIACIÓN
// ============================================================================
// Árbol de 3 niveles:
//   Nivel 1  los fija el sistema (clave 'fuera_presupuesto', 'no_planeado').
//            Los usan los triggers de fletes: aquí solo se renombran.
//   Nivel 2  hijos de un nivel 1 (motivos_relacion).
//   Nivel 3  hijos de un nivel 2.
// Un motivo puede colgar de varios padres. Si un padre no tiene hijos
// capturados, al capturar un flete se acepta cualquier motivo del nivel
// siguiente (así lo valida fn_fletes_desviacion).
//
// Los enlaces se manejan desde los dos lados:
//   · desde el hijo   → reemplazarPadres (al editar un motivo)
//   · desde el padre  → reemplazarHijos  (enlazar motivos que ya existen)
//
// "usos" = fletes que ya lo tienen en id_motivo_n1/n2/n3: esos no se borran,
// se dan de baja (estado 0) y dejan de salir en los combos.
// ============================================================================

const SELECT_MOTIVO = `
    SELECT m.id_motivo, m.nivel, m.nombre, m.clave, m.estado,
           (SELECT COUNT(*)::INT FROM fletes f
             WHERE f.id_motivo_n1 = m.id_motivo
                OR f.id_motivo_n2 = m.id_motivo
                OR f.id_motivo_n3 = m.id_motivo) AS usos,
           COALESCE((SELECT array_agg(r.id_padre ORDER BY r.id_padre)
                     FROM motivos_relacion r WHERE r.id_hijo = m.id_motivo), '{}') AS padres,
           (SELECT COUNT(*)::INT FROM motivos_relacion r WHERE r.id_padre = m.id_motivo) AS hijos
    FROM motivos_desviacion m
`;

const listar = async () => (await db.query(`${SELECT_MOTIVO} ORDER BY m.nivel, m.nombre`)).rows;

const getById = async (ejecutor, id, bloquear = false) =>
    (await ejecutor.query(`${SELECT_MOTIVO} WHERE m.id_motivo = $1 ${bloquear ? "FOR UPDATE OF m" : ""}`, [id])).rows[0];

// Nombre repetido en el mismo nivel (sin distinguir mayúsculas ni espacios)
const nombreOcupado = async (ejecutor, nivel, nombre, excluir = null) =>
    Boolean(
        (
            await ejecutor.query(
                `SELECT 1 FROM motivos_desviacion
                 WHERE nivel = $1 AND upper(btrim(nombre)) = upper(btrim($2))
                   AND ($3::INT IS NULL OR id_motivo <> $3)`,
                [nivel, nombre, excluir]
            )
        ).rowCount
    );

// Motivos activos de un nivel dentro de una lista de ids
const getActivosDeNivel = async (ejecutor, ids, nivel) =>
    (
        await ejecutor.query(
            `SELECT id_motivo FROM motivos_desviacion
             WHERE id_motivo = ANY($1::INT[]) AND nivel = $2 AND estado = 1`,
            [ids, nivel]
        )
    ).rows.map((r) => Number(r.id_motivo));

// Hijos actuales de un padre
const getIdsHijos = async (ejecutor, id_padre) =>
    (await ejecutor.query(`SELECT id_hijo FROM motivos_relacion WHERE id_padre = $1`, [id_padre])).rows.map((r) =>
        Number(r.id_hijo)
    );

const usuarioEnSesion = (client, id_usuario) =>
    client.query(`SELECT set_config('app.id_usuario', $1, true)`, [id_usuario ? String(id_usuario) : ""]);

const crear = async (client, { nivel, nombre }) =>
    (
        await client.query(`INSERT INTO motivos_desviacion (nivel, nombre, estado) VALUES ($1, $2, 1) RETURNING id_motivo`, [
            nivel,
            nombre
        ])
    ).rows[0];

const renombrar = (client, id, nombre) =>
    client.query(`UPDATE motivos_desviacion SET nombre = $2 WHERE id_motivo = $1`, [id, nombre]);

// Desde el hijo: deja exactamente estos padres
const reemplazarPadres = async (client, id_hijo, padres) => {
    await client.query(`DELETE FROM motivos_relacion WHERE id_hijo = $1`, [id_hijo]);
    if (padres.length) {
        await client.query(`INSERT INTO motivos_relacion (id_padre, id_hijo) SELECT unnest($2::INT[]), $1`, [id_hijo, padres]);
    }
};

// Desde el padre: deja exactamente estos hijos (los demás padres de cada
// hijo no se tocan)
const reemplazarHijos = async (client, id_padre, hijos) => {
    await client.query(`DELETE FROM motivos_relacion WHERE id_padre = $1 AND NOT (id_hijo = ANY($2::INT[]))`, [id_padre, hijos]);
    if (hijos.length) {
        await client.query(
            `INSERT INTO motivos_relacion (id_padre, id_hijo)
             SELECT $1, unnest($2::INT[])
             ON CONFLICT (id_padre, id_hijo) DO NOTHING`,
            [id_padre, hijos]
        );
    }
};

// Hijos que se quedarían sin ningún padre al quitarles éste
const getQuedanSinPadre = async (ejecutor, id_padre, quitados) =>
    (
        await ejecutor.query(
            `SELECT m.nombre FROM motivos_desviacion m
             WHERE m.id_motivo = ANY($2::INT[])
               AND NOT EXISTS (SELECT 1 FROM motivos_relacion r
                               WHERE r.id_hijo = m.id_motivo AND r.id_padre <> $1)
             ORDER BY m.nombre`,
            [id_padre, quitados]
        )
    ).rows.map((r) => r.nombre);

const cambiarEstado = (client, id, estado) =>
    client.query(`UPDATE motivos_desviacion SET estado = $2 WHERE id_motivo = $1`, [id, estado]);

// Las relaciones se borran solas (ON DELETE CASCADE)
const eliminar = (client, id) => client.query(`DELETE FROM motivos_desviacion WHERE id_motivo = $1`, [id]);

export default {
    listar,
    getById,
    nombreOcupado,
    getActivosDeNivel,
    getIdsHijos,
    usuarioEnSesion,
    crear,
    renombrar,
    reemplazarPadres,
    reemplazarHijos,
    getQuedanSinPadre,
    cambiarEstado,
    eliminar
};
