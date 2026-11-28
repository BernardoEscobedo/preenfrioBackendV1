import { db } from "../database/connection.database.js";
import { zonasActuales } from "../utils/contextoZona.js";

// ============================================================================
// RUTAS Y TARIFAS
// ============================================================================
// Una RUTA es zona de origen (zonas) → CEDIS cliente (cedis_cliente) y se
// tarifa por TIPO DE UNIDAD (1 Sencillo · 2 Caja full, mismo código que
// transportes.tipo_unidad). Cada zona + CEDIS + unidad tiene su historial
// de tarifas por vigencia (tarifas_rutas):
//   · Nunca se pisa un monto: un cambio de precio cierra la tarifa anterior
//     (vigente_hasta = día anterior) y abre una nueva.
//   · Sin traslapes de fechas en la misma ruta y unidad.
//   · Solo una tarifa abierta (vigente_hasta NULL) por ruta y unidad
//     (uq_tarifa_vigente).
//   · Una tarifa que ya usa algún flete no cambia de monto ni de fecha de
//     inicio: el flete guardó ese presupuesto.
//
// Sugerencias (sin-tarifa): por RUTA. Se sugiere un CEDIS solo si no tiene
// NINGUNA tarifa vigente (ni sencillo ni full). Si ya tiene sencillo y le
// falta full, no se sugiere.
//
// Fechas: se regresan como texto 'AAAA-MM-DD' (to_char) para no arrastrar
// desfases de zona horaria. "Hoy" es el de la zona de operación.
//
// ZONA: zonasActuales() limita al usuario a su zona (null = ve todas).
// ============================================================================

export const zonaHoraria = () => process.env.ZONA_HORARIA || "America/Mexico_City";

const HOY = `(now() AT TIME ZONE $TZ)::date`;

const SELECT_TARIFA = `
    SELECT t.id_tarifa, t.id_zona, z.nombre AS zona,
           t.id_cc, cc.cliente, cc.cedis, cc.acronimo AS acronimo_cc,
           t.tipo_unidad,
           t.monto,
           to_char(t.vigente_desde, 'YYYY-MM-DD') AS vigente_desde,
           to_char(t.vigente_hasta, 'YYYY-MM-DD') AS vigente_hasta,
           t.observaciones, t.id_usuario, u.usuario,
           to_char(t.fecha_registro, 'YYYY-MM-DD HH24:MI') AS fecha_registro,
           (SELECT COUNT(*)::INT FROM fletes f WHERE f.id_tarifa = t.id_tarifa) AS usos,
           CASE
               WHEN t.vigente_desde > ${HOY} THEN 'programada'
               WHEN t.vigente_hasta IS NOT NULL AND t.vigente_hasta < ${HOY} THEN 'vencida'
               ELSE 'vigente'
           END AS situacion
    FROM tarifas_rutas t
    JOIN zonas z          ON z.id_zona = t.id_zona
    JOIN cedis_cliente cc ON cc.id_cc  = t.id_cc
    LEFT JOIN usuarios u  ON u.id_usuario = t.id_usuario
`;

const conTz = (sql, n) => sql.replaceAll("$TZ", `$${n}`);

// ----------------------------------------------------------------------------
// Catálogos
// ----------------------------------------------------------------------------
const getCatalogos = async () => {
    const [zonas, cedis] = await Promise.all([
        db.query(
            `SELECT id_zona, nombre FROM zonas
             WHERE estado = 1 AND ($1::INT[] IS NULL OR id_zona = ANY($1))
             ORDER BY id_zona`,
            [zonasActuales()]
        ),
        db.query(
            `SELECT id_cc, cliente, cedis, acronimo FROM cedis_cliente
             WHERE estado = 1
             ORDER BY acronimo, cliente, cedis`
        )
    ]);
    const z = zonasActuales();
    return { zonas: zonas.rows, cedis: cedis.rows, zona_fija: z && z.length === 1 ? z[0] : null };
};

const existeZona = async (ejecutor, id_zona) =>
    Boolean((await ejecutor.query(`SELECT 1 FROM zonas WHERE id_zona = $1 AND estado = 1`, [id_zona])).rowCount);

const existeCedis = async (ejecutor, id_cc) =>
    Boolean((await ejecutor.query(`SELECT 1 FROM cedis_cliente WHERE id_cc = $1 AND estado = 1`, [id_cc])).rowCount);

// ----------------------------------------------------------------------------
// Consultas
// ----------------------------------------------------------------------------
const listar = async ({ id_zona = null, buscar = null }) =>
    (await db.query(
        conTz(
            `${SELECT_TARIFA}
             WHERE ($1::INT IS NULL OR t.id_zona = $1)
               AND ($2::INT[] IS NULL OR t.id_zona = ANY($2))
               AND ($3::TEXT IS NULL
                    OR cc.acronimo ILIKE '%' || $3 || '%'
                    OR cc.cliente  ILIKE '%' || $3 || '%'
                    OR cc.cedis    ILIKE '%' || $3 || '%'
                    OR z.nombre    ILIKE '%' || $3 || '%')
             ORDER BY t.id_zona, cc.acronimo, t.tipo_unidad, t.vigente_desde DESC`,
            4
        ),
        [id_zona, zonasActuales(), buscar, zonaHoraria()]
    )).rows;

const getById = async (ejecutor, id) =>
    (await ejecutor.query(
        conTz(`${SELECT_TARIFA} WHERE t.id_tarifa = $1 AND ($2::INT[] IS NULL OR t.id_zona = ANY($2))`, 3),
        [id, zonasActuales(), zonaHoraria()]
    )).rows[0];

// Rutas (zona → CEDIS) con producción de los últimos 60 días y SIN ninguna
// tarifa vigente hoy (de ninguna unidad)
const getSinTarifa = async ({ id_zona = null }) =>
    (await db.query(
        conTz(
            `SELECT p.id_zona, z.nombre AS zona, p.id_cc, cc.cliente, cc.cedis, cc.acronimo AS acronimo_cc,
                    COUNT(*)::INT AS lineas,
                    to_char(MAX(p.fecha_empaque), 'YYYY-MM-DD') AS ultimo_empaque
             FROM produccion p
             JOIN zonas z          ON z.id_zona = p.id_zona
             JOIN cedis_cliente cc ON cc.id_cc  = p.id_cc
             WHERE p.estado <> 0
               AND p.fecha_empaque >= ${HOY} - 60
               AND ($1::INT IS NULL OR p.id_zona = $1)
               AND ($2::INT[] IS NULL OR p.id_zona = ANY($2))
               AND NOT EXISTS (
                   SELECT 1 FROM tarifas_rutas t
                   WHERE t.id_zona = p.id_zona AND t.id_cc = p.id_cc
                     AND t.vigente_desde <= ${HOY}
                     AND (t.vigente_hasta IS NULL OR t.vigente_hasta >= ${HOY}))
             GROUP BY p.id_zona, z.nombre, p.id_cc, cc.cliente, cc.cedis, cc.acronimo
             ORDER BY p.id_zona, cc.acronimo`,
            3
        ),
        [id_zona, zonasActuales(), zonaHoraria()]
    )).rows;

// ----------------------------------------------------------------------------
// Escritura (siempre dentro de transacción)
// ----------------------------------------------------------------------------

// Serializa los cambios de una misma ruta y unidad (aunque no tenga tarifas)
const bloquearRuta = (client, id_zona, id_cc, tipo_unidad) =>
    client.query(`SELECT pg_advisory_xact_lock(hashtext('tarifa_ruta'), hashtext($1::TEXT || '-' || $2::TEXT || '-' || $3::TEXT))`, [
        id_zona,
        id_cc,
        tipo_unidad
    ]);

const getTarifasRuta = async (client, id_zona, id_cc, tipo_unidad) =>
    (await client.query(
        `SELECT id_tarifa, monto,
                to_char(vigente_desde, 'YYYY-MM-DD') AS vigente_desde,
                to_char(vigente_hasta, 'YYYY-MM-DD') AS vigente_hasta,
                (SELECT COUNT(*)::INT FROM fletes f WHERE f.id_tarifa = t.id_tarifa) AS usos
         FROM tarifas_rutas t
         WHERE id_zona = $1 AND id_cc = $2 AND tipo_unidad = $3
         ORDER BY vigente_desde`,
        [id_zona, id_cc, tipo_unidad]
    )).rows;

// Cierra una tarifa el día anterior a 'desde'
const cerrarAntesDe = async (client, id_tarifa, desde) =>
    (await client.query(
        `UPDATE tarifas_rutas SET vigente_hasta = $2::DATE - 1
         WHERE id_tarifa = $1
         RETURNING to_char(vigente_hasta, 'YYYY-MM-DD') AS vigente_hasta`,
        [id_tarifa, desde]
    )).rows[0];

const insertar = async (client, d, id_usuario) =>
    (await client.query(
        `INSERT INTO tarifas_rutas (id_zona, id_cc, tipo_unidad, monto, vigente_desde, vigente_hasta, observaciones, id_usuario)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id_tarifa`,
        [d.id_zona, d.id_cc, d.tipo_unidad, d.monto, d.vigente_desde, d.vigente_hasta, d.observaciones, id_usuario ?? null]
    )).rows[0];

const actualizar = async (client, id, d, id_usuario) =>
    client.query(
        `UPDATE tarifas_rutas
         SET monto = $2, vigente_desde = $3, vigente_hasta = $4, observaciones = $5, id_usuario = $6
         WHERE id_tarifa = $1`,
        [id, d.monto, d.vigente_desde, d.vigente_hasta, d.observaciones, id_usuario ?? null]
    );

const terminar = async (client, id, vigente_hasta) =>
    client.query(`UPDATE tarifas_rutas SET vigente_hasta = $2 WHERE id_tarifa = $1`, [id, vigente_hasta]);

const eliminar = async (client, id) => client.query(`DELETE FROM tarifas_rutas WHERE id_tarifa = $1`, [id]);

const tarifasModel = {
    getCatalogos,
    existeZona,
    existeCedis,
    listar,
    getById,
    getSinTarifa,
    bloquearRuta,
    getTarifasRuta,
    cerrarAntesDe,
    insertar,
    actualizar,
    terminar,
    eliminar
};

export default tarifasModel;
