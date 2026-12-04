import { db } from "../database/connection.database.js";

// ============================================================================
// MOVIMIENTOS DE INVENTARIO
// ============================================================================
// Bitácora del flujo físico de la fruta entre cámaras.
//
//   tipo 1 = ingreso a preenfrío        lo generan las recepciones
//   tipo 2 = preenfrío → conservación   ← el caso real de ESTE módulo
//   tipo 3 = salida por despacho        lo genera el detalle de despachos
//
// ⚠️ EL BACKEND NO TOCA ocupaciones_camaras
//   Un INSERT aquí dispara trg_sync_ocupacion_movimiento, que descuenta del
//   origen y suma al destino.
//
//   Desde la v2.5, un DELETE dispara trg_revertir_movimiento, que hace lo
//   contrario. Las dos vías viven en la BD.
//
// ────────────────────────────────────────────────────────────────────────
// v2.5 · LA CORRECCIÓN ES POR MOVIMIENTO INVERSO, NO POR BORRADO
// ────────────────────────────────────────────────────────────────────────
//   Técnicamente el DELETE ya es seguro: el trigger nuevo devuelve la
//   fruta. Pero se mantuvo como vía EXCEPCIONAL a propósito.
//
//   Borrar hace desaparecer el error. El movimiento inverso deja las dos
//   filas en la bitácora —el traslado y su corrección— y eso es lo que
//   sirve cuando alguien pregunta seis meses después por qué el inventario
//   de una cámara se movió dos veces el mismo día.
//
//   Es el mismo criterio que rige los pulpeos (una lectura no se edita, se
//   cancela y se toma otra) y la auditoría de despachos.
//
//   Por eso este modelo expone crearInverso(), y deleteMovimiento() queda
//   restringido a admin para los casos donde la fila nunca debió existir.
// ============================================================================

// ----------------------------------------------------------------------------
// Listado — lee vw_movimientos
// ----------------------------------------------------------------------------
// EL ALCANCE MIRA LAS DOS CÁMARAS
//   Un movimiento sale de una y entra a otra. Si el supervisor solo tiene
//   la de conservación, el traslado que llegó ahí SÍ es asunto suyo aunque
//   el origen no lo sea. Por eso la condición es OR y no AND.
const getMovimientos = async (
    {
        tipo_movimiento = null,
        id_produccion = null,
        id_camara = null,
        id_despacho = null,
        fecha_desde = null,
        fecha_hasta = null,
        buscar = null
    } = {},
    camaras = null
) => {
    const result = await db.query(
        `
        SELECT * FROM vw_movimientos
        WHERE ($1::INT IS NULL OR tipo_movimiento = $1)
          AND ($2::INT IS NULL OR id_produccion = $2)
          AND ($3::INT IS NULL
               OR id_camara_origen = $3
               OR id_camara_destino = $3)
          AND ($4::INT IS NULL OR id_despacho = $4)
          AND ($5::DATE IS NULL OR fecha_movimiento >= $5)
          AND ($6::DATE IS NULL OR fecha_movimiento <= $6)
          AND ($7::INT[] IS NULL
               OR id_camara_origen = ANY($7)
               OR id_camara_destino = ANY($7))
          AND ($8::TEXT IS NULL
               OR codigo_lote ILIKE '%' || $8 || '%'
               OR nombre_finca ILIKE '%' || $8 || '%'
               OR cliente ILIKE '%' || $8 || '%'
               OR folio_despacho ILIKE '%' || $8 || '%')
        ORDER BY fecha_movimiento DESC, hora_movimiento DESC, id_movimiento DESC
        LIMIT 500
        `,
        [
            tipo_movimiento,
            id_produccion,
            id_camara,
            id_despacho,
            fecha_desde,
            fecha_hasta,
            camaras,
            buscar
        ]
    );
    return result.rows;
};

const getMovimientoById = async (id_movimiento, ejecutor = db) => {
    const result = await ejecutor.query(
        `SELECT v.*, m.id_ocupacion_destino, m.id_movimiento_reversa
         FROM vw_movimientos v
         JOIN movimientos_inventario m USING (id_movimiento)
         WHERE v.id_movimiento = $1`,
        [id_movimiento]
    );
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// Qué se puede trasladar
// ----------------------------------------------------------------------------
// Fruta dentro de cámaras de preenfrío y de CAJAS TEMPORALES abiertas,
// candidata a moverse a otra cámara operando.
// Viene ordenada por criticidad (v2.3): lo que está más cerca de incumplir
// su cita conviene sacarlo primero para liberar espacio.
const getTrasladables = async ({ id_camara = null } = {}, camaras = null) => {
    const result = await db.query(
        `
        SELECT
            v.*,
            -- Horas que lleva enfriándose: el dato que decide si ya puede
            -- salir. Moverla antes de tiempo la manda caliente a conserva.
            ROUND(
                EXTRACT(EPOCH FROM (
                    CURRENT_TIMESTAMP - (v.fecha_ingreso + v.hora_ingreso)
                )) / 3600,
                1
            ) AS horas_en_preenfrio,
            -- Cajas de este lote armadas en bloques dentro de esta cámara:
            -- esas se trasladan con su bloque, no sueltas.
            COALESCE((
                SELECT SUM(d.cantidad_cajas)
                FROM bloques_tarimas_detalle d
                JOIN bloques_tarimas t ON t.id_tarima = d.id_tarima
                JOIN bloques_fruta b   ON b.id_bloque = t.id_bloque
                WHERE d.id_produccion = v.id_produccion
                  AND t.id_camara = v.id_camara
                  AND t.estado = 1 AND b.estado = 1
            ), 0)::INT AS cajas_en_bloques
        FROM vw_inventario_disponible v
        WHERE v.tipo_camara IN (1, 3)
          AND ($1::INT IS NULL OR v.id_camara = $1)
          AND ($2::INT[] IS NULL OR v.id_camara = ANY($2))
        ORDER BY v.nivel_criticidad, v.fecha_empaque NULLS LAST
        `,
        [id_camara, camaras]
    );
    return result.rows;
};

// ----------------------------------------------------------------------------
// Alta
// ----------------------------------------------------------------------------
// Solo se escribe en movimientos_inventario. El descuento del origen y la
// suma al destino los hace trg_sync_ocupacion_movimiento.
const createMovimiento = async ({
    id_produccion,
    id_ocupacion_origen,
    tipo_movimiento,
    id_camara_origen,
    id_camara_destino,
    id_despacho,
    fecha_movimiento,
    hora_movimiento,
    cantidad_tarimas,
    cantidad_cajas,
    temperatura,
    id_usuario,
    observaciones
}) => {
    const result = await db.query(
        `
        INSERT INTO movimientos_inventario (
            id_produccion, id_ocupacion_origen, tipo_movimiento,
            id_camara_origen, id_camara_destino, id_despacho,
            fecha_movimiento, hora_movimiento,
            cantidad_tarimas, cantidad_cajas,
            temperatura, id_usuario, observaciones
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        RETURNING *
        `,
        [
            id_produccion,
            id_ocupacion_origen,
            tipo_movimiento,
            id_camara_origen,
            id_camara_destino,
            id_despacho,
            fecha_movimiento,
            hora_movimiento,
            cantidad_tarimas,
            cantidad_cajas,
            temperatura,
            id_usuario,
            observaciones
        ]
    );
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// ⭐ v2.5 · MOVIMIENTO INVERSO — la vía oficial de corrección
// ----------------------------------------------------------------------------
// Crea un movimiento que deshace otro: mismas cantidades, cámaras
// intercambiadas.
//
// POR QUÉ ESTO Y NO UN DELETE
//   El resultado sobre el inventario es idéntico, pero la bitácora queda
//   distinta:
//
//     DELETE            la fila desaparece. Nadie sabe que hubo un error.
//     INVERSO           quedan dos filas: el traslado y su corrección, con
//                       fecha, hora, usuario y motivo.
//
//   Lo segundo es lo que sirve cuando alguien revisa por qué el inventario
//   de una cámara se movió dos veces el mismo día, o cuando hay que
//   explicarle a un cliente qué pasó con su fruta.
//
// La ocupación de origen de la reversa es EXACTAMENTE la ocupación destino
// registrada por el trigger del traslado original. No se infiere por cámara.
const errorReversa = (status, message, codigo) =>
    Object.assign(new Error(message), { status, codigo });

const esReversa = (movimiento) => movimiento.id_movimiento_reversa != null ||
    /^Reversa del movimiento #/i.test(String(movimiento.observaciones ?? ""));

// Incluye reversas históricas que solo guardaban la referencia en texto.
const getReversaDe = async (id_movimiento, ejecutor = db) => {
    const result = await ejecutor.query(
        `SELECT id_movimiento, fecha_movimiento, hora_movimiento, observaciones,
                id_movimiento_reversa
         FROM movimientos_inventario
         WHERE id_movimiento_reversa = $1::INT
            OR (id_movimiento_reversa IS NULL AND
                observaciones LIKE ('Reversa del movimiento #' || $1::INT::TEXT || ' ·%'))
         ORDER BY (id_movimiento_reversa IS NOT NULL) DESC, id_movimiento
         LIMIT 1`,
        [id_movimiento]
    );
    return result.rows[0];
};

const crearInverso = async ({
    original, fecha_movimiento, hora_movimiento, temperatura, id_usuario, motivo
}) => {
    const client = await db.connect();
    let iniciada = false;
    let confirmando = false;
    let descartar = false;
    let idReversa = null;
    try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        iniciada = true;
        // Mismo bloqueo que trg_bloquear_inventario; antes de leer o bloquear filas.
        await client.query("SELECT pg_advisory_xact_lock(712026, 1)");
        const { rows: [actual] } = await client.query(
            `SELECT * FROM movimientos_inventario WHERE id_movimiento = $1 FOR UPDATE`,
            [original.id_movimiento]
        );
        if (!actual) throw errorReversa(404, "Movimiento no encontrado.", "MOVIMIENTO_NO_EXISTE");
        if (actual.id_camara_origen !== original.id_camara_origen ||
            actual.id_camara_destino !== original.id_camara_destino) {
            throw errorReversa(409, "El movimiento cambió; actualiza la pantalla.", "MOVIMIENTO_CAMBIO");
        }
        if (Number(actual.tipo_movimiento) !== 2 || esReversa(actual) || actual.id_despacho != null ||
            String(actual.observaciones ?? "").startsWith("Traslado bloque")) {
            throw errorReversa(409, "Solo se pueden revertir traslados sueltos originales.", "REVERSA_NO_PERMITIDA");
        }
        if (await getReversaDe(actual.id_movimiento, client)) {
            throw errorReversa(409, "Este movimiento ya fue revertido.", "MOVIMIENTO_YA_REVERTIDO");
        }
        if (actual.id_ocupacion_destino == null || actual.id_ocupacion_origen == null ||
            actual.id_camara_origen == null || actual.id_camara_destino == null || actual.id_produccion == null) {
            throw errorReversa(409, "Movimiento histórico sin trazabilidad exacta; requiere conciliación.", "REVERSA_SIN_TRAZABILIDAD");
        }
        const { rows: [ocupacion] } = await client.query(
            `SELECT o.*, r.id_produccion
             FROM ocupaciones_camaras o
             JOIN recepciones r ON r.id_recepcion = o.id_recepcion
             WHERE o.id_ocupacion = $1 FOR UPDATE OF o`,
            [actual.id_ocupacion_destino]
        );
        if (!ocupacion || ocupacion.estado !== 1 || ocupacion.tipo_ocupacion !== 1 ||
            ocupacion.trazabilidad_verificada !== true ||
            ocupacion.id_camara !== actual.id_camara_destino ||
            ocupacion.id_produccion !== actual.id_produccion ||
            Number(ocupacion.cantidad_tarimas) < Number(actual.cantidad_tarimas) ||
            Number(ocupacion.cantidad_cajas) < Number(actual.cantidad_cajas)) {
            throw errorReversa(409, "La ocupación destino exacta ya no tiene inventario suficiente o está pendiente de conciliación.", "REVERSA_SIN_INVENTARIO");
        }
        // No revertir fruta que actualmente pertenece a un bloque: el INSERT
        // de movimientos no cambia la ubicación física de sus tarimas.
        const bloques = await getBloquesConLote(actual.id_produccion, actual.id_camara_destino, client);
        if (bloques.length) {
            throw errorReversa(409, "El lote está armado en un bloque en la cámara destino; requiere corrección coordinada.", "REVERSA_LOTE_EN_BLOQUE");
        }
        const observaciones = `Reversa del movimiento #${actual.id_movimiento} · ${String(motivo ?? "").trim()}`;
        if (typeof motivo !== "string" || motivo.trim().length < 10 || [...observaciones].length > 250) {
            throw errorReversa(400, "El motivo debe tener al menos 10 caracteres y caber en las 250 posiciones de observaciones, incluida la referencia.", "REVERSA_MOTIVO_INVALIDO");
        }
        // Los triggers validan capacidad (cajas y tarimas), mantenimiento,
        // correspondencia con el original y disponibilidad nuevamente.
        const { rows: [insertado] } = await client.query(
            `INSERT INTO movimientos_inventario (
                id_produccion, id_ocupacion_origen, tipo_movimiento,
                id_camara_origen, id_camara_destino, fecha_movimiento, hora_movimiento,
                cantidad_tarimas, cantidad_cajas, temperatura, id_usuario,
                observaciones, id_movimiento_reversa
             ) VALUES ($1,$2,2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
             RETURNING id_movimiento`,
            [actual.id_produccion, actual.id_ocupacion_destino,
             actual.id_camara_destino, actual.id_camara_origen,
             fecha_movimiento, hora_movimiento, actual.cantidad_tarimas,
             actual.cantidad_cajas, temperatura, id_usuario, observaciones,
             actual.id_movimiento]
        );
        idReversa = insertado.id_movimiento;
        // La vista se consulta después de que el trigger AFTER INSERT completó
        // la ocupación destino, pero antes de confirmar la transacción.
        const completo = await getMovimientoById(idReversa, client);
        if (!completo) throw new Error("No se recuperó la reversa dentro de la transacción.");
        confirmando = true;
        const commit = await client.query("COMMIT");
        if (commit.command !== "COMMIT") throw new Error("COMMIT no confirmado.");
        iniciada = false;
        return completo;
    } catch (error) {
        if (confirmando) {
            // No afirmar que se deshizo: el servidor pudo confirmar y perderse
            // la respuesta. Descartar el cliente y consultar antes de reintentar.
            descartar = true;
            throw Object.assign(errorReversa(503, "No se pudo confirmar el resultado de la reversa. Consulta la bitácora antes de repetirla.", "REVERSA_RESULTADO_INCIERTO"), { idReversa, cause: error });
        }
        if (iniciada) {
            try { await client.query("ROLLBACK"); }
            catch (rollbackError) {
                descartar = true;
                console.error("Error al deshacer la reversa:", rollbackError);
                throw errorReversa(503, "No se pudo cerrar la transacción. Consulta la bitácora antes de reintentar.", "REVERSA_TRANSACCION_NO_CONFIRMADA");
            }
        } else { descartar = true; }
        if (error.code === "23505" && error.constraint === "uq_movimiento_reversa") {
            throw errorReversa(409, "Este movimiento ya fue revertido.", "MOVIMIENTO_YA_REVERTIDO");
        }
        if (error.code === "P0001") {
            throw errorReversa(409, error.message, "REVERSA_RECHAZADA_POR_BD");
        }
        throw error;
    } finally {
        client.release(descartar);
    }
};

// ----------------------------------------------------------------------------
// Borrado — vía EXCEPCIONAL
// ----------------------------------------------------------------------------
// v2.5: trg_revertir_movimiento ya devuelve la fruta al borrar, así que
// técnicamente es seguro. Pero se reserva a admin y para el caso donde la
// fila NUNCA debió existir: una captura duplicada, una prueba en
// producción.
//
// Para todo lo demás está crearInverso(), que deja rastro.
const deleteMovimiento = async (id_movimiento) => {
    const client = await db.connect();
    let descartar = false;
    let confirmando = false;
    try {
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await client.query("SELECT pg_advisory_xact_lock(712026, 1)");
        const { rows: [actual] } = await client.query(
            `SELECT * FROM movimientos_inventario WHERE id_movimiento = $1 FOR UPDATE`, [id_movimiento]
        );
        if (!actual) throw errorReversa(404, "Movimiento no encontrado.", "MOVIMIENTO_NO_EXISTE");
        if (actual.tipo_movimiento !== 2 || actual.id_despacho != null || esReversa(actual) ||
            String(actual.observaciones ?? "").startsWith("Traslado bloque") ||
            await getReversaDe(id_movimiento, client)) {
            throw errorReversa(409, "No se elimina un movimiento ligado a una reversa, bloque, recepción o despacho.", "BORRADO_NO_PERMITIDO");
        }
        if (actual.id_ocupacion_destino == null || actual.id_ocupacion_origen == null) {
            throw errorReversa(409, "Movimiento sin trazabilidad exacta; requiere conciliación.", "BORRADO_NO_PERMITIDO");
        }
        if ((await getBloquesConLote(actual.id_produccion, actual.id_camara_destino, client)).length) {
            throw errorReversa(409, "El lote pertenece a un bloque; requiere corrección coordinada.", "BORRADO_NO_PERMITIDO");
        }
        const { rows: [retorno] } = await client.query(
            `SELECT estado, public.fn_camara_bloqueada(id_camara) AS bloqueada FROM camaras WHERE id_camara = $1`,
            [actual.id_camara_origen]
        );
        if (!retorno || retorno.estado !== 1 || retorno.bloqueada) {
            throw errorReversa(409, "La cámara de retorno no está disponible.", "BORRADO_NO_PERMITIDO");
        }
        const result = await client.query(`DELETE FROM movimientos_inventario WHERE id_movimiento = $1 RETURNING *`, [id_movimiento]);
        confirmando = true;
        if ((await client.query("COMMIT")).command !== "COMMIT") throw new Error("COMMIT no confirmado.");
        return result.rows[0];
    } catch (error) {
        if (confirmando) {
            descartar = true;
            throw errorReversa(503, "Resultado del borrado incierto; consulta la bitácora antes de repetirlo.", "BORRADO_RESULTADO_INCIERTO");
        }
        try { await client.query("ROLLBACK"); } catch { descartar = true; }
        if (error.code === "P0001") throw errorReversa(409, error.message, "BORRADO_RECHAZADO_POR_BD");
        throw error;
    } finally { client.release(descartar); }
};

// Si el movimiento generó una línea de despacho, no se toca suelto: el
// detalle lo referencia y la reversa correcta es fn_quitar_linea_despacho.
const getLineaDespachoLigada = async (id_movimiento) => {
    const result = await db.query(
        `
        SELECT dd.id_detalle, dd.id_despacho, d.folio_despacho, d.estado
        FROM despachos_detalle dd
        JOIN despachos d ON d.id_despacho = dd.id_despacho
        WHERE dd.id_movimiento = $1
        `,
        [id_movimiento]
    );
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// Trazabilidad de un lote
// ----------------------------------------------------------------------------
// Todos los movimientos de una producción, en orden cronológico. Con la
// v2.5 aquí se ven también las correcciones, que es justo el punto.
const getTrazabilidad = async (id_produccion) => {
    const result = await db.query(
        `
        SELECT
            *,
            -- Marca las filas que son correcciones de otra
            CASE WHEN observaciones LIKE 'Reversa del movimiento #%'
                 THEN TRUE ELSE FALSE END AS es_reversa
        FROM vw_movimientos
        WHERE id_produccion = $1
        ORDER BY fecha_movimiento, hora_movimiento, id_movimiento
        `,
        [id_produccion]
    );
    return result.rows;
};

// Resumen por día y tipo. Alimenta el reporte operativo.
const getResumen = async (
    { fecha_desde = null, fecha_hasta = null } = {},
    camaras = null
) => {
    const result = await db.query(
        `
        SELECT
            fecha_movimiento,
            tipo_movimiento,
            tipo_texto,
            COUNT(*)              AS movimientos,
            COUNT(*) FILTER (
                WHERE observaciones LIKE 'Reversa del movimiento #%'
            )                     AS reversas,
            SUM(cantidad_tarimas) AS tarimas,
            SUM(cantidad_cajas)   AS cajas,
            ROUND(AVG(temperatura), 2) AS temperatura_promedio
        FROM vw_movimientos
        WHERE ($1::DATE IS NULL OR fecha_movimiento >= $1)
          AND ($2::DATE IS NULL OR fecha_movimiento <= $2)
          AND ($3::INT[] IS NULL
               OR id_camara_origen = ANY($3)
               OR id_camara_destino = ANY($3))
        GROUP BY fecha_movimiento, tipo_movimiento, tipo_texto
        ORDER BY fecha_movimiento DESC, tipo_movimiento
        `,
        [fecha_desde, fecha_hasta, camaras]
    );
    return result.rows;
};

// ----------------------------------------------------------------------------
// ¿El lote está armado en un bloque dentro de esa cámara?
// ----------------------------------------------------------------------------
// Si lo está, se traslada con el bloque (POST /movimientos/bloque): moverlo
// suelto dejaría las tarimas del bloque apuntando a una cámara donde ya no
// está la fruta.
const getBloquesConLote = async (id_produccion, id_camara, ejecutor = db) => {
    const result = await ejecutor.query(
        `
        SELECT DISTINCT b.codigo_bloque
        FROM bloques_tarimas_detalle d
        JOIN bloques_tarimas t ON t.id_tarima = d.id_tarima
        JOIN bloques_fruta b   ON b.id_bloque = t.id_bloque
        WHERE d.id_produccion = $1 AND t.id_camara = $2
          AND t.estado = 1 AND b.estado = 1
        ORDER BY b.codigo_bloque
        `,
        [id_produccion, id_camara]
    );
    return result.rows.map((r) => r.codigo_bloque);
};

// ¿La cámara está fuera de servicio (mantenimiento activo)?
const camaraBloqueada = async (id_camara) =>
    Boolean((await db.query(`SELECT public.fn_camara_bloqueada($1) AS b`, [id_camara])).rows[0]?.b);

const movimientosModel = {
    camaraBloqueada,
    getBloquesConLote,
    getMovimientos,
    getMovimientoById,
    getTrasladables,
    createMovimiento,
    crearInverso,
    getReversaDe,
    deleteMovimiento,
    getLineaDespachoLigada,
    getTrazabilidad,
    getResumen
};

export default movimientosModel;
