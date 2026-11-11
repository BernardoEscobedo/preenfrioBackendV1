import { db } from "../database/connection.database.js";

// ============================================================================
// DESPACHOS
// ============================================================================
// El despacho es un DOCUMENTO: folio, transporte, cita y cliente. El picking
// (qué fruta se sube) vive en despachos_detalle, y puede venir de VARIAS
// cámaras o directo de finca.
//
// ⚠️ UNA SOLA VÍA DE DESCUENTO
//   Agregar una línea de picking dispara trg_despacho_detalle_movimiento
//   (BEFORE INSERT), que genera el movimiento tipo 3. Es ESE movimiento el
//   que descuenta la cámara. Este modelo NUNCA escribe en ocupaciones_camaras.
//
// ⚠️ LOS TOTALES NO SE CAPTURAN
//   despachos.cantidad_tarimas y cantidad_cajas los mantiene
//   trg_recalcular_totales_despacho sumando el detalle.
//
// ⚠️ AUDITORÍA OBLIGATORIA (fn_auditar_inocuidad_cierre_despacho)
//   Todo cambio de ESTADO, INOCUIDAD o TRANSPORTE del despacho lo registra
//   el trigger en despachos_auditoria, y EXIGE que la transacción traiga
//   app.id_usuario (si no, rechaza la operación). El motivo sale de
//   app.motivo.
//
//   Por eso esas operaciones van con enTransaccion(), que fija los dos
//   valores con set_config(..., true): solo viven dentro de la transacción.
//
// ⚠️ COLUMNAS DE INSPECCIÓN SEGÚN TU ESQUEMA
//   La inspección escribe solo las columnas que existen en la tabla
//   despachos (inocuidad siempre; usuario y observaciones si existen). Se
//   consulta information_schema una vez.
//
// ESTADOS
//   1 = borrador  se puede editar, agregar líneas, inspeccionar y eliminar
//   2 = cerrado   ya salió; solo admite corrección auditada
// ============================================================================

// ----------------------------------------------------------------------------
// Transacción con contexto de auditoría
// ----------------------------------------------------------------------------
const enTransaccion = async ({ id_usuario, motivo = null, confirmarReasignacion = false }, trabajo) => {
    const client = await db.connect();
    try {
        await client.query("BEGIN");
        await client.query(
            `SELECT set_config('app.id_usuario', $1, true),
                    set_config('app.motivo', $2, true),
                    set_config('app.confirmar_reasignacion', $3, true)`,
            [id_usuario ? String(id_usuario) : "", motivo ? String(motivo).slice(0, 250) : "", confirmarReasignacion ? "1" : ""]
        );
        const resultado = await trabajo(client);
        await client.query("COMMIT");
        return resultado;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};

let columnasDespachos = null;
const getColumnasDespachos = async (ejecutor) => {
    if (!columnasDespachos) {
        const r = await ejecutor.query(
            `SELECT column_name FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'despachos'`
        );
        columnasDespachos = new Set(r.rows.map((x) => x.column_name));
    }
    return columnasDespachos;
};

// ----------------------------------------------------------------------------
// Listado — lee vw_despachos
// ----------------------------------------------------------------------------
// Alcance por existencia de línea:
//   · EXISTS     → alguna de sus líneas sale de una cámara del alcance
//   · NOT EXISTS → borrador sin líneas, o despacho solo con fruta directa
//
// ?inocuidad: 1 aprobada · 0 rechazada · 'pendiente' sin inspección
const getDespachos = async (
    {
        estado = null,
        id_cc = null,
        id_transporte = null,
        fecha_desde = null,
        fecha_hasta = null,
        buscar = null,
        inocuidad = null,
        inocuidad_pendiente = false
    } = {},
    camaras = null
) => {
    const result = await db.query(
        `
        SELECT * FROM vw_despachos v
        WHERE ($1::INT IS NULL OR v.estado = $1)
          AND ($2::INT IS NULL OR v.id_cc = $2)
          AND ($3::INT IS NULL OR v.id_transporte = $3)
          AND ($4::DATE IS NULL OR v.fecha_despacho >= $4)
          AND ($5::DATE IS NULL OR v.fecha_despacho <= $5)
          AND ($6::TEXT IS NULL
               OR v.folio_despacho ILIKE '%' || $6 || '%'
               OR v.cliente ILIKE '%' || $6 || '%'
               OR v.orden_venta ILIKE '%' || $6 || '%'
               OR v.cita ILIKE '%' || $6 || '%'
               OR v.placas_caja ILIKE '%' || $6 || '%')
          AND (
              $7::INT[] IS NULL
              OR EXISTS (
                  SELECT 1 FROM despachos_detalle dd
                  WHERE dd.id_despacho = v.id_despacho
                    AND dd.id_camara_origen = ANY($7)
              )
              OR NOT EXISTS (
                  SELECT 1 FROM despachos_detalle dd
                  WHERE dd.id_despacho = v.id_despacho
                    AND dd.id_camara_origen IS NOT NULL
              )
          )
          AND ($8::INT IS NULL OR v.inocuidad = $8)
          AND ($9::BOOLEAN IS FALSE OR v.inocuidad IS NULL)
        ORDER BY v.fecha_despacho DESC, v.id_despacho DESC
        LIMIT 500
        `,
        [estado, id_cc, id_transporte, fecha_desde, fecha_hasta, buscar, camaras, inocuidad, inocuidad_pendiente]
    );
    return result.rows;
};

// Un despacho por id, sin filtrar alcance (el controller distingue 404/403).
const getDespachoById = async (id_despacho) => {
    const result = await db.query(`SELECT * FROM vw_despachos WHERE id_despacho = $1`, [id_despacho]);
    return result.rows[0];
};

// El picking completo, con la trazabilidad de cada línea.
const getDetalle = async (id_despacho) => {
    const result = await db.query(
        `SELECT * FROM vw_despachos_detalle WHERE id_despacho = $1 ORDER BY id_detalle`,
        [id_despacho]
    );
    return result.rows;
};

// ----------------------------------------------------------------------------
// Alta del documento
// ----------------------------------------------------------------------------
// El folio lo genera la BD (fn_generar_folio_despacho). Nace en borrador con
// la inspección pendiente. El INSERT también lo audita el trigger.
const createDespacho = async (
    { id_transporte, fecha_despacho, hora_salida, id_cc, orden_venta, cita, fecha_cita, temperatura_salida, observaciones },
    { id_usuario = null } = {}
) =>
    enTransaccion({ id_usuario, motivo: "Alta del despacho" }, async (c) => {
        const result = await c.query(
            `
            INSERT INTO despachos (
                folio_despacho, id_transporte, fecha_despacho, hora_salida,
                id_cc, orden_venta, cita, fecha_cita,
                temperatura_salida, observaciones, estado
            )
            VALUES (fn_generar_folio_despacho(), $1, $2, $3, $4, $5, $6, $7, $8, $9, 1)
            RETURNING *
            `,
            [id_transporte, fecha_despacho, hora_salida, id_cc, orden_venta, cita, fecha_cita, temperatura_salida, observaciones]
        );
        return result.rows[0];
    });

// ----------------------------------------------------------------------------
// Edición del encabezado
// ----------------------------------------------------------------------------
// NO toca totales, folio, estado ni inspección.
// ⚠️ Si cambia id_transporte en un borrador, trg_validar_cierre BORRA la
// inspección y el trigger de auditoría registra el cambio (exige usuario).
const updateDespacho = async (
    id_despacho,
    { id_transporte, fecha_despacho, hora_salida, id_cc, orden_venta, cita, fecha_cita, temperatura_salida, observaciones },
    { id_usuario = null, motivo = null } = {}
) =>
    enTransaccion({ id_usuario, motivo: motivo || "Edición del despacho" }, async (c) => {
        const result = await c.query(
            `
            UPDATE despachos
            SET id_transporte = $2,
                fecha_despacho = $3,
                hora_salida = $4,
                id_cc = $5,
                orden_venta = $6,
                cita = $7,
                fecha_cita = $8,
                temperatura_salida = $9,
                observaciones = $10
            WHERE id_despacho = $1
            RETURNING *
            `,
            [id_despacho, id_transporte, fecha_despacho, hora_salida, id_cc, orden_venta, cita, fecha_cita, temperatura_salida, observaciones]
        );
        return result.rows[0];
    });

// ----------------------------------------------------------------------------
// INSPECCIÓN DE INOCUIDAD (solo borradores)
// ----------------------------------------------------------------------------
// La fecha la asigna la BD. Solo se escriben las columnas que existen.
// Devuelve undefined si el despacho no existe o ya no está en borrador.
const registrarInocuidad = async (id_despacho, { inocuidad, id_usuario, observaciones }) =>
    enTransaccion(
        { id_usuario, motivo: inocuidad === 1 ? "Inspección de inocuidad: aprobada" : "Inspección de inocuidad: rechazada" },
        async (c) => {
            const existentes = await getColumnasDespachos(c);
            const posibles = [
                ["inocuidad", inocuidad],
                ["inocuidad_id_usuario", id_usuario],
                ["inocuidad_observaciones", observaciones]
            ].filter(([col]) => existentes.has(col));

            const sets = posibles.map(([col], i) => `${col} = $${i + 2}`).join(", ");
            const result = await c.query(
                `UPDATE despachos SET ${sets} WHERE id_despacho = $1 AND estado = 1 RETURNING *`,
                [id_despacho, ...posibles.map(([, v]) => v)]
            );
            return result.rows[0];
        }
    );

// ----------------------------------------------------------------------------
// Auditoría manual (uso interno)
// ----------------------------------------------------------------------------
// Para lo que el trigger no ve: correcciones de datos administrativos de un
// despacho cerrado y el detalle de una reasignación.
const insertarAuditoria = async (ejecutor, { id_despacho, estado_al_editar, motivo, cambios, id_usuario }) => {
    const result = await ejecutor.query(
        `
        INSERT INTO despachos_auditoria (id_despacho, estado_al_editar, motivo, cambios, id_usuario)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING *
        `,
        [id_despacho, estado_al_editar, String(motivo ?? "").slice(0, 250), String(cambios ?? "").slice(0, 1000), id_usuario]
    );
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// Cerrar: el camión salió.
// ----------------------------------------------------------------------------
// En la misma transacción viajan el usuario (auditoría), la confirmación de
// reasignación (trg_validar_cierre) y el detalle de la reasignación.
const cerrarDespacho = async (id_despacho, { confirmarReasignacion = false, auditoria = null, id_usuario = null } = {}) =>
    enTransaccion({ id_usuario, motivo: "Cierre del despacho", confirmarReasignacion }, async (c) => {
        const result = await c.query(`UPDATE despachos SET estado = 2 WHERE id_despacho = $1 RETURNING *`, [id_despacho]);
        if (result.rows[0] && auditoria) {
            await insertarAuditoria(c, { id_despacho, ...auditoria });
        }
        return result.rows[0];
    });

// ----------------------------------------------------------------------------
// Reabrir a borrador. Solo admin, siempre con motivo.
// ----------------------------------------------------------------------------
// El trigger registra "Estado: 2 -> 1" con el usuario y el motivo. La
// inspección se conserva: la unidad no cambió por reabrir el documento.
const reabrirDespacho = async (id_despacho, { id_usuario, motivo }) =>
    enTransaccion({ id_usuario, motivo }, async (c) => {
        const result = await c.query(
            `UPDATE despachos SET estado = 1 WHERE id_despacho = $1 AND estado = 2 RETURNING *`,
            [id_despacho]
        );
        return result.rows[0];
    });

// Eliminar el documento. Solo borradores sin líneas.
const deleteDespacho = async (id_despacho) => {
    const result = await db.query(`DELETE FROM despachos WHERE id_despacho = $1 RETURNING *`, [id_despacho]);
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// PICKING — agregar línea (desde cámara)
// ----------------------------------------------------------------------------
// ⚠️ Dispara trg_despacho_detalle_movimiento: crea el movimiento tipo 3, que
// descuenta la cámara.
const agregarLinea = async ({
    id_despacho,
    id_produccion,
    id_ocupacion_origen,
    id_camara_origen,
    id_bloque,
    cantidad_tarimas,
    cantidad_cajas,
    temperatura,
    observaciones
}) => {
    const result = await db.query(
        `
        INSERT INTO despachos_detalle (
            id_despacho, id_produccion, id_ocupacion_origen,
            id_camara_origen, id_bloque,
            cantidad_tarimas, cantidad_cajas, temperatura, observaciones
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING *
        `,
        [id_despacho, id_produccion, id_ocupacion_origen, id_camara_origen, id_bloque, cantidad_tarimas, cantidad_cajas, temperatura, observaciones]
    );
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// PICKING — quitar línea
// ----------------------------------------------------------------------------
// fn_quitar_linea_despacho: borra la línea y su movimiento; si es de cámara,
// trg_revertir_movimiento devuelve la fruta. Una línea directa de finca no
// tiene movimiento: solo se borra y vuelve a quedar pendiente.
// ⚠️ Devuelve TEXTO ('OK: ...' o el motivo del rechazo).
const quitarLinea = async (id_detalle) => {
    const result = await db.query(`SELECT fn_quitar_linea_despacho($1) AS resultado`, [id_detalle]);
    return result.rows[0].resultado;
};

const getLineaById = async (id_detalle) => {
    const result = await db.query(`SELECT * FROM vw_despachos_detalle WHERE id_detalle = $1`, [id_detalle]);
    return result.rows[0];
};

// ----------------------------------------------------------------------------
// Líneas cuyo cliente NO coincide con el del despacho
// ----------------------------------------------------------------------------
const getLineasDeOtroCliente = async (id_despacho) => {
    const result = await db.query(
        `
        SELECT
            dd.id_detalle,
            dd.cantidad_tarimas,
            p.codigo_lote,
            cc_linea.cliente AS cliente_fruta,
            cc_linea.cedis   AS cedis_fruta,
            cc_desp.cliente  AS cliente_despacho,
            cc_desp.cedis    AS cedis_despacho
        FROM despachos_detalle dd
        JOIN despachos d               ON d.id_despacho    = dd.id_despacho
        JOIN cedis_cliente cc_desp     ON cc_desp.id_cc    = d.id_cc
        LEFT JOIN produccion p         ON p.id_produccion  = dd.id_produccion
        LEFT JOIN cedis_cliente cc_linea ON cc_linea.id_cc = p.id_cc
        WHERE dd.id_despacho = $1
          AND p.id_cc IS NOT NULL
          AND p.id_cc <> d.id_cc
        `,
        [id_despacho]
    );
    return result.rows;
};

// Cámaras que aportaron fruta (las líneas directas no tienen cámara).
const getCamarasDelDespacho = async (id_despacho) => {
    const result = await db.query(
        `SELECT DISTINCT id_camara_origen FROM despachos_detalle
         WHERE id_despacho = $1 AND id_camara_origen IS NOT NULL`,
        [id_despacho]
    );
    return result.rows.map((r) => Number(r.id_camara_origen));
};

// ----------------------------------------------------------------------------
// AUDITORÍA
// ----------------------------------------------------------------------------
const registrarAuditoria = async (datos) => insertarAuditoria(db, datos);

const getAuditoria = async (id_despacho) => {
    const result = await db.query(
        `SELECT * FROM vw_despachos_auditoria WHERE id_despacho = $1 ORDER BY fecha_hora DESC`,
        [id_despacho]
    );
    return result.rows;
};

// ----------------------------------------------------------------------------
// Clientes con fruta en cámara (dropdown del picking y del asistente)
// ----------------------------------------------------------------------------
const getClientesConInventario = async (camaras = null) => {
    const result = await db.query(
        `
        SELECT
            id_cc, cliente, cedis, acronimo_cc,
            COUNT(*)                 AS procesos,
            SUM(tarimas_disponibles) AS tarimas_disponibles,
            SUM(cajas_disponibles)   AS cajas_disponibles,
            MIN(fecha_entrega)       AS fecha_entrega_proxima,
            MIN(fecha_empaque)       AS fecha_empaque_mas_antigua,
            MIN(nivel_criticidad)    AS nivel_criticidad,
            MIN(holgura_dias)        AS holgura_minima
        FROM vw_inventario_disponible
        WHERE id_cc IS NOT NULL
          AND ($1::INT[] IS NULL OR id_camara = ANY($1))
        GROUP BY id_cc, cliente, cedis, acronimo_cc
        ORDER BY MIN(nivel_criticidad), cliente, cedis
        `,
        [camaras]
    );
    return result.rows;
};

// Fruta disponible para el picking: criticidad y luego FEFO.
const getDisponibleParaPicking = async (id_cc, camaras = null) => {
    const result = await db.query(
        `
        SELECT * FROM vw_inventario_disponible
        WHERE ($1::INT IS NULL OR id_cc = $1)
          AND ($2::INT[] IS NULL OR id_camara = ANY($2))
        ORDER BY nivel_criticidad ASC, fecha_empaque ASC NULLS LAST, id_ocupacion ASC
        `,
        [id_cc, camaras]
    );
    return result.rows;
};

const despachosModel = {
    getDespachos,
    getDespachoById,
    getDetalle,
    createDespacho,
    updateDespacho,
    registrarInocuidad,
    cerrarDespacho,
    reabrirDespacho,
    deleteDespacho,
    agregarLinea,
    quitarLinea,
    getLineaById,
    getLineasDeOtroCliente,
    getCamarasDelDespacho,
    registrarAuditoria,
    getAuditoria,
    getClientesConInventario,
    getDisponibleParaPicking
};

export default despachosModel;
