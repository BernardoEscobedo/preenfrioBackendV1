import { db } from "../database/connection.database.js";
import m from "../models/despachoCompleto.model.js";
import t from "../models/despachoTarimas.model.js";
import { idBiblioteca } from "../utils/sharepoint.js";
import { verificarEvidencias, ErrorEvidencia, CATEGORIAS } from "./despachoEvidencias.controller.js";
// ============================================================================
// DESPACHO EN UN PASO (asistente) · operativo+
// ============================================================================
// El camión se revisa en el andén: si la caja está bien, se carga y sale.
// El despacho se registra y se CIERRA en una sola transacción:
//
//   1. altas rápidas (operador, tracto, cajas) si no existían
//   2. el servicio de transporte (se reutiliza si ya existe la combinación)
//   3. el documento en borrador (folio de la secuencia)
//   4. la inspección de cada caja (todas aprobadas o no se carga)
//   5. la fruta:
//        · TARIMAS de bloque → líneas por lote desde sus montones; los
//          triggers descuentan las cámaras
//        · A GRANEL / SIN BLOQUE → fruta recibida en cámara que no está en
//          bloques; líneas por cajas desde sus montones (más antiguos
//          primero), nunca más de lo que no está armado en bloques
//        · DIRECTO de finca → líneas sin cámara (origen 2); no hay
//          inventario que descontar, el trigger valida lo pendiente
//   6. las tarimas salen de su bloque (y el bloque vacío se desarma)
//   7. las EVIDENCIAS: 4 fotos de inocuidad por caja y las de la carga
//      (máx. 12 fotos y 1 video). Se suben ANTES desde el asistente
//      (despacho-evidencias/sesion) y se verifican antes de la transacción;
//      los archivos se conservan ante errores hasta una limpieza segura.
//   8. el cierre (trg_validar_cierre y trg_validar_cierre_full)
//
// Un mismo camión puede llevar de los tres orígenes.
//
// SALE POR TARIMA FÍSICA DE BLOQUE
//   Completa, media o mixta: sube la tarima entera con lo que lleva. Cada
//   tarima cuenta como 1 y se le carga al lote que más cajas lleva en ella.
//   Si un montón se queda en 0 cajas, trg_cerrar_tarimas_sin_cajas cierra
//   sus tarimas sobrantes.
//
// A GRANEL
//   Se procesa DESPUÉS de retirar las tarimas del camión: así lo que sigue
//   armado en bloques ya no incluye esas tarimas y no se cuenta doble.
//
// DIRECTO DE FINCA
//   Producción sin preenfrío asignado. Se despacha por cajas contra lo
//   planeado y se puede repartir en varios camiones; nunca más de lo
//   pendiente. Granel puede ir con 0 tarimas.
//
// ⚠️ CONTEXTO DE AUDITORÍA
//   fn_auditar_inocuidad_cierre_despacho EXIGE app.id_usuario en la
//   transacción. Se fija al inicio junto con app.motivo.
//
// ERRORES DE LA BD (23503 / 23514)
//   El detalle técnico (tabla, constraint, columna) solo va al log del
//   servidor. Al cliente se le responde un mensaje claro sin nombres
//   internos. Los mensajes de los triggers (P0001) sí se muestran: los
//   escribimos nosotros y están pensados para el usuario.
// ============================================================================
const MOTIVO_AUDITORIA = "Despacho confirmado desde el asistente (inspección y salida)";
class ErrorNegocio extends Error {
    constructor(mensaje, status = 409) {
        super(mensaje);
        this.status = status;
    }
}
const falla = (mensaje, status) => {
    throw new ErrorNegocio(mensaje, status);
};
const compatible = (lineaPieza, linea) => lineaPieza === null || Number(lineaPieza) === Number(linea);

/**
 * Mensaje para el usuario de un error de integridad de PostgreSQL, sin
 * exponer nombres de tablas, constraints ni columnas.
 */
const mensajeErrorIntegridad = (error) => {
    if (error.code === "23503") {
        return "Algún dato del despacho ya no existe o fue dado de baja (cámara, lote, montón o pieza del transporte). Actualiza la lista e inténtalo de nuevo. No se guardó nada.";
    }
    // 23514 · CHECK
    return "Algún dato del despacho no cumple las reglas de la base de datos (cantidades, tarimas o inspección). Revisa la captura e inténtalo de nuevo. No se guardó nada.";
};

// ---- Resolver piezas (existente o alta rápida) ----
const resolverOperador = async (c, op, idLinea) => {
    if (op.id) {
        const o = await m.getOperador(c, op.id);
        if (!o) falla("El operador indicado no existe");
        if (Number(o.estado) !== 1) falla(`El operador ${o.nombre} está dado de baja`);
        if (!compatible(o.id_linea_fletera, idLinea)) falla(`El operador ${o.nombre} pertenece a otra línea fletera`);
        return { pieza: o, nuevo: false };
    }
    const dup = await m.operadorPorCelular(c, op.nuevo.celular);
    if (dup) falla(`El celular ${op.nuevo.celular} ya pertenece al operador ${dup.nombre}: elígelo de la lista`);
    return { pieza: await m.crearOperador(c, { id_linea_fletera: idLinea, ...op.nuevo }), nuevo: true };
};
const resolverTracto = async (c, tr, idLinea) => {
    if (tr.id) {
        const x = await m.getTracto(c, tr.id);
        if (!x) falla("El tractocamión indicado no existe");
        if (Number(x.estado) !== 1) falla(`El tractocamión ${x.placas} está dado de baja`);
        if (!compatible(x.id_linea_fletera, idLinea)) falla(`El tractocamión ${x.placas} pertenece a otra línea fletera`);
        return { pieza: x, nuevo: false };
    }
    const dup = await m.tractoPorPlacas(c, tr.nuevo.placas);
    if (dup) falla(`Las placas ${dup.placas} ya están registradas como tractocamión: elígelo de la lista`);
    return { pieza: await m.crearTracto(c, { id_linea_fletera: idLinea, ...tr.nuevo }), nuevo: true };
};
const resolverCaja = async (c, cj, idLinea, n) => {
    if (cj.id) {
        const k = await m.getCaja(c, cj.id);
        if (!k) falla(`La caja ${n} no existe`);
        if (Number(k.estado) !== 1) falla(`La caja ${k.placas} está dada de baja`);
        if (!compatible(k.id_linea_fletera, idLinea)) falla(`La caja ${k.placas} pertenece a otra línea fletera`);
        return { pieza: k, nuevo: false };
    }
    const dup = await m.cajaPorPlacas(c, cj.nuevo.placas);
    if (dup) falla(`Las placas ${dup.placas} ya están registradas como caja: elígela de la lista`);
    return { pieza: await m.crearCaja(c, { id_linea_fletera: idLinea, ...cj.nuevo }), nuevo: true };
};
// ----------------------------------------------------------------------------
// GET /api/preenfrio/despachos/tarimas?id_cc=3&todos=1
// ----------------------------------------------------------------------------
// Bloques con sus tarimas, la fruta a granel (recibida y sin bloque) y la
// fruta directa pendiente del destino.
const getTarimas = async (req, res) => {
    try {
        const idCc = Number(req.query.id_cc);
        if (!Number.isInteger(idCc) || idCc <= 0) {
            return res.status(400).json({ error: "Indica el cliente/CEDIS (id_cc)" });
        }
        const todos = req.query.todos === "1" || req.query.todos === "true";
        const [filas, sinBloque, granel, directo] = await Promise.all([
            t.getTarimasDisponibles(idCc, todos, req.camaras),
            t.getSinBloque(idCc, req.camaras),
            t.getGranelDisponible(idCc, todos, req.camaras),
            t.getDirectoDisponible(idCc, todos)
        ]);
        const bloques = new Map();
        for (const f of filas) {
            const lotes = f.lotes ?? [];
            const b = bloques.get(f.id_bloque) ?? {
                id_bloque: f.id_bloque,
                codigo_bloque: f.codigo_bloque,
                posiciones: f.posiciones,
                tarimas: []
            };
            b.tarimas.push({
                id_tarima: f.id_tarima,
                posicion: f.posicion,
                id_camara: f.id_camara,
                nombre_camara: f.nombre_camara,
                horas: f.horas,
                ultima_temperatura: f.ultima_temperatura,
                cajas: f.cajas,
                fecha_empaque: f.fecha_empaque,
                lotes,
                mixta: lotes.length > 1,
                de_otro_cliente: lotes.some((l) => Number(l.id_cc) !== idCc),
                ocultas_bloque: f.ocultas_bloque
            });
            bloques.set(f.id_bloque, b);
        }
        res.status(200).json({ bloques: [...bloques.values()], sin_bloque: sinBloque, granel, directo });
    } catch (error) {
        console.error("Error al obtener las tarimas:", error);
        res.status(500).json({ error: "Error al obtener la fruta disponible" });
    }
};
// GET /api/preenfrio/despachos/clientes-directo
// Destinos con fruta directa pendiente: se suman a los de cámara en el paso 1.
const getClientesDirecto = async (req, res) => {
    try {
        res.status(200).json(await t.getClientesDirecto());
    } catch (error) {
        console.error("Error al obtener los destinos directos:", error);
        res.status(500).json({ error: "Error al obtener los destinos con fruta directa" });
    }
};
// ----------------------------------------------------------------------------
// Reparte cajas y tarimas sobre los montones, los más antiguos primero
// ----------------------------------------------------------------------------
const repartir = (montones, cajas, tarimas) => {
    const propias = [];
    let resta = cajas;
    for (const o of montones) {
        if (resta <= 0) break;
        const c = Math.min(resta, Number(o.cantidad_cajas));
        propias.push({ o, cajas: c, tarimas: 0 });
        resta -= c;
    }
    let restaTar = tarimas;
    for (const p of propias) {
        if (restaTar <= 0) break;
        const tar = Math.min(restaTar, Number(p.o.cantidad_tarimas), p.cajas);
        p.tarimas = tar;
        restaTar -= tar;
    }
    return { propias, faltanTarimas: restaTar };
};
// ----------------------------------------------------------------------------
// Tarimas → líneas de picking por montón
// ----------------------------------------------------------------------------
// Devuelve [{ id_ocupacion, id_produccion, id_camara, tarimas, cajas }].
const armarLineas = async (client, tarimas) => {
    // Por cámara y lote: cajas exactas y tarimas físicas (al lote mayor)
    const porLote = new Map();
    for (const ta of tarimas) {
        ta.lotes.forEach((l, i) => {
            const k = `${ta.id_camara}|${l.id_produccion}`;
            const a = porLote.get(k) ?? {
                id_camara: Number(ta.id_camara),
                nombre_camara: ta.nombre_camara,
                id_produccion: Number(l.id_produccion),
                codigo_lote: l.codigo_lote,
                cajas: 0,
                tarimas: 0
            };
            a.cajas += Number(l.cantidad_cajas);
            if (i === 0) a.tarimas += 1;
            porLote.set(k, a);
        });
    }
    const lineas = [];
    for (const l of porLote.values()) {
        const montones = await t.getOcupacionesLote(client, l.id_camara, l.id_produccion);
        const hay = montones.reduce((s, o) => s + Number(o.cantidad_cajas), 0);
        if (hay < l.cajas) {
            falla(`Del lote ${l.codigo_lote} las tarimas dicen ${l.cajas} cajas, pero en "${l.nombre_camara}" hay ${hay}. Revisa el bloque: ¿ya salió fruta de ese lote?`);
        }
        const { propias } = repartir(montones, l.cajas, l.tarimas);
        for (const p of propias) {
            lineas.push({
                id_ocupacion: p.o.id_ocupacion,
                id_produccion: l.id_produccion,
                id_camara: l.id_camara,
                tarimas: p.tarimas,
                cajas: p.cajas
            });
        }
    }
    return lineas;
};
// ----------------------------------------------------------------------------
// POST /api/preenfrio/despachos/completo
// ----------------------------------------------------------------------------
const crearDespachoCompleto = async (req, res) => {
    const d = req.body;
    if (!req.id_usuario) {
        return res.status(401).json({ error: "No se pudo identificar al usuario de la sesión" });
    }
    // ---- Evidencias: se revisan antes de tocar la BD ----
    let evidencias;
    try {
        evidencias = await verificarEvidencias(d.evidencias, { id_usuario: req.id_usuario, tipo_unidad: d.transporte.tipo_unidad });
    } catch (error) {
        if (error instanceof ErrorEvidencia) return res.status(error.status).json({ error: `${error.message} No se guardó nada.` });
        console.error("Error al verificar evidencias:", error);
        return res.status(500).json({ error: "Error al verificar las evidencias. No se guardó nada." });
    }
    let client;
    let transaccionAbierta = false;
    let commitSolicitado = false;
    let confirmado = false;
    let errorCliente;
    let referencia = null;
    let respuesta;
    try {
        client = await db.connect();
        await client.query("BEGIN");
        transaccionAbierta = true;
        await client.query(
            `SELECT set_config('app.id_usuario', $1, true), set_config('app.motivo', $2, true)`,
            [String(req.id_usuario), MOTIVO_AUDITORIA]
        );
        // ---- Destino ----
        const cedis = await m.getCedis(client, d.id_cc);
        if (!cedis) falla("El cliente/CEDIS indicado no existe");
        if (Number(cedis.estado) !== 1) falla(`El destino ${cedis.acronimo} está dado de baja`);
        const deOtroCliente = [];
        // ---- Tarimas de cámara (antes que nada: si no están, no se da de alta nada) ----
        const tarimas = d.id_tarimas.length ? await t.bloquearTarimas(client, d.id_tarimas) : [];
        if (tarimas.length !== d.id_tarimas.length) falla("Alguna tarima ya no existe: actualiza la lista");
        for (const ta of tarimas) {
            const nombre = `tarima ${ta.posicion} del bloque ${ta.codigo_bloque}`;
            if (Number(ta.estado) !== 1 || Number(ta.estado_bloque) !== 1) falla(`La ${nombre} ya salió o su bloque está desarmado: actualiza la lista`);
            if (Array.isArray(req.camaras) && !req.camaras.includes(Number(ta.id_camara)))
                falla(`No tienes acceso a "${ta.nombre_camara}"`, 403);
            if (!ta.lotes.length) falla(`La ${nombre} no tiene lotes registrados`);
            for (const l of ta.lotes) {
                if (l.id_cc && Number(l.id_cc) !== d.id_cc) deOtroCliente.push({ ...l, tarima: nombre });
            }
        }
        const lineasPicking = await armarLineas(client, tarimas);
        // ---- Fruta a granel (recibida, sin bloque): validación de cliente y estado ----
        const granel = d.lineas_granel;
        const infoGranel = granel.length
            ? await t.getProduccionesGranel(client, [...new Set(granel.map((l) => l.id_produccion))])
            : [];
        const granelPorId = new Map(infoGranel.map((p) => [Number(p.id_produccion), p]));
        for (const l of granel) {
            const p = granelPorId.get(l.id_produccion);
            if (!p) falla(`La producción #${l.id_produccion} ya no existe: actualiza la lista`);
            if (Number(p.estado) === 0) falla(`El lote ${p.codigo_lote} está cancelado`);
            if (Array.isArray(req.camaras) && !req.camaras.includes(Number(l.id_camara)))
                falla(`No tienes acceso a la cámara del lote ${p.codigo_lote}`, 403);
            if (p.id_cc && Number(p.id_cc) !== d.id_cc) {
                deOtroCliente.push({ codigo_lote: p.codigo_lote, cliente: p.cliente, cedis: p.cedis, tarima: "a granel" });
            }
        }
        // ---- Fruta directa de finca ----
        const directas = d.lineas_directas.length
            ? await t.bloquearDirectas(client, d.lineas_directas.map((l) => l.id_produccion))
            : [];
        const directaPorId = new Map(directas.map((p) => [Number(p.id_produccion), p]));
        for (const l of d.lineas_directas) {
            const p = directaPorId.get(l.id_produccion);
            if (!p) falla(`La producción #${l.id_produccion} ya no existe: actualiza la lista`);
            if (Number(p.estado) === 0) falla(`El lote ${p.codigo_lote} está cancelado`);
            if (p.id_camara !== null)
                falla(`El lote ${p.codigo_lote} tiene preenfrío asignado: sale por sus tarimas. Si va directo, cámbialo a "Sin preenfrío" en Producción.`);
            const pendiente = Number(p.cajas_planeadas) - Number(p.cajas_despachadas);
            if (l.cantidad_cajas > pendiente)
                falla(`Del lote ${p.codigo_lote} solo quedan ${Math.max(pendiente, 0)} cajas por despachar`);
            if (p.id_cc && Number(p.id_cc) !== d.id_cc) {
                deOtroCliente.push({ codigo_lote: p.codigo_lote, cliente: p.cliente, cedis: p.cedis, tarima: "directo de finca" });
            }
        }
        if (deOtroCliente.length && !d.confirmar_reasignacion) {
            falla(`Llevas fruta planeada para otro cliente (${deOtroCliente.length} lote(s)). Confirma la reasignación para despacharla.`);
        }
        // ---- Línea y piezas ----
        const tr = d.transporte;
        const linea = await m.getLinea(client, tr.id_linea_fletera);
        if (!linea) falla("La línea fletera indicada no existe");
        if (Number(linea.estado) !== 1) falla(`La línea fletera ${linea.razon_social} está dada de baja`);
        const altas = [];
        const operador = await resolverOperador(client, tr.operador, linea.id_linea_fletera);
        if (operador.nuevo) altas.push(`operador ${operador.pieza.nombre}`);
        const tracto = await resolverTracto(client, tr.tractocamion, linea.id_linea_fletera);
        if (tracto.nuevo) altas.push(`tracto ${tracto.pieza.placas}`);
        const cajas = [];
        for (const [i, cj] of tr.cajas.entries()) {
            const r = await resolverCaja(client, cj, linea.id_linea_fletera, i + 1);
            if (r.nuevo) altas.push(`caja ${r.pieza.placas}`);
            cajas.push(r.pieza);
        }
        if (cajas.length === 2 && cajas[0].id_caja_refrigerada === cajas[1].id_caja_refrigerada) {
            falla("En una unidad full las dos cajas deben ser distintas");
        }
        // ---- Servicio de transporte ----
        const combinacion = {
            id_linea_fletera: linea.id_linea_fletera,
            id_operador: operador.pieza.id_operador,
            id_tractocamion: tracto.pieza.id_tractocamion,
            id_caja_1: cajas[0].id_caja_refrigerada,
            id_caja_2: cajas[1]?.id_caja_refrigerada ?? null,
            tipo_unidad: tr.tipo_unidad
        };
        let transporte = await m.buscarTransporte(client, combinacion);
        if (transporte && Number(transporte.estado) !== 1) await m.reactivarTransporte(client, transporte.id_transporte);
        if (!transporte) transporte = await m.crearTransporte(client, combinacion);
        // ---- Documento ----
        const despacho = await m.crearDespacho(client, { ...d, id_transporte: transporte.id_transporte });
        referencia = despacho;
        // ---- Inspección de las cajas (aplica a toda la fruta) ----
        await m.registrarInspeccion(client, despacho.id_despacho, {
            caja1: d.inspeccion[0],
            caja2: tr.tipo_unidad === 2 ? d.inspeccion[1] : null,
            id_usuario: req.id_usuario
        });
        // ---- Picking de tarimas (los triggers descuentan las cámaras) ----
        for (const l of lineasPicking) {
            await m.agregarLinea(client, {
                id_despacho: despacho.id_despacho,
                id_produccion: l.id_produccion,
                id_ocupacion_origen: l.id_ocupacion,
                id_camara_origen: l.id_camara,
                cantidad_tarimas: l.tarimas,
                cantidad_cajas: l.cajas
            });
        }
        // ---- Las tarimas salen de su bloque (antes del granel: no contar doble) ----
        await t.retirarTarimas(client, d.id_tarimas, despacho.id_despacho);
        const desarmados = await t.cerrarBloquesVacios(client, [...new Set(tarimas.map((x) => x.id_bloque))]);
        // ---- A granel: lo que NO está armado en bloques, montones más antiguos primero ----
        for (const l of granel) {
            const p = granelPorId.get(l.id_produccion);
            const montones = await t.getOcupacionesLote(client, l.id_camara, l.id_produccion);
            const hay = montones.reduce((s, o) => s + Number(o.cantidad_cajas), 0);
            const enBloque = await t.getCajasEnBloque(client, l.id_camara, l.id_produccion);
            const libre = hay - enBloque;
            if (l.cantidad_cajas > libre) {
                falla(
                    `Del lote ${p.codigo_lote} solo hay ${Math.max(libre, 0)} cajas sin armar en bloques en esa cámara` +
                        (enBloque > 0 ? ` (otras ${enBloque} están en tarimas de bloque: súbelas por tarima)` : "")
                );
            }
            const { propias, faltanTarimas } = repartir(montones, l.cantidad_cajas, l.cantidad_tarimas);
            if (faltanTarimas > 0) {
                falla(`Del lote ${p.codigo_lote} pediste ${l.cantidad_tarimas} tarimas pero esas cajas solo tienen ${l.cantidad_tarimas - faltanTarimas} en cámara`);
            }
            for (const q of propias) {
                await m.agregarLinea(client, {
                    id_despacho: despacho.id_despacho,
                    id_produccion: l.id_produccion,
                    id_ocupacion_origen: q.o.id_ocupacion,
                    id_camara_origen: l.id_camara,
                    cantidad_tarimas: q.tarimas,
                    cantidad_cajas: q.cajas
                });
            }
        }
        // ---- Líneas directas (sin cámara) ----
        for (const l of d.lineas_directas) {
            await t.agregarLineaDirecta(client, {
                id_despacho: despacho.id_despacho,
                id_produccion: l.id_produccion,
                cantidad_tarimas: l.cantidad_tarimas,
                cantidad_cajas: l.cantidad_cajas
            });
        }
        // ---- Evidencias (inocuidad por caja y carga) ----
        const drive = idBiblioteca();
        for (const ev of evidencias) {
            const inocuidad = ev.categoria === CATEGORIAS.INOCUIDAD;
            await m.crearEvidencia(client, {
                id_despacho: despacho.id_despacho,
                tipo_archivo: ev.tipo_archivo,
                categoria: ev.categoria,
                num_caja: inocuidad ? ev.num_caja : null,
                nombre_archivo: ev.archivo.name,
                nombre_original: ev.nombre_original,
                mime_type: ev.mime_real || ev.mime_type,
                tamano_bytes: Number(ev.archivo.size),
                sharepoint_drive_id: drive,
                sharepoint_item_id: ev.archivo.id,
                token_carga_id: ev.id_carga,
                web_url: ev.archivo.webUrl ?? null,
                descripcion: `Despacho ${despacho.folio_despacho} · ${inocuidad ? `inocuidad caja ${ev.num_caja}` : ev.tipo_archivo === 2 ? "video de la carga" : "carga"}`,
                id_usuario: req.id_usuario
            });
        }
        // ---- Auditoría de reasignación y cierre ----
        if (deOtroCliente.length) {
            await m.insertarAuditoria(client, {
                id_despacho: despacho.id_despacho,
                motivo: "Despacho confirmado con fruta reasignada de otro cliente",
                cambios: deOtroCliente
                    .map((l) => `Lote ${l.codigo_lote} (${l.tarima}): planeado para ${l.cliente} ${l.cedis} → ${cedis.cliente} ${cedis.cedis}`)
                    .join("; ")
                    .slice(0, 1000),
                id_usuario: req.id_usuario
            });
        }
        await m.cerrar(client, despacho.id_despacho, deOtroCliente.length > 0);
        // Leer desde el mismo cliente, antes de confirmar. Si falla, aún
        // podemos revertir toda la operación; no depende de otra conexión.
        const completo = await m.getDespacho(despacho.id_despacho, client);
        if (!completo || Number(completo.estado) !== 2) {
            throw new Error("No se pudo recuperar el despacho cerrado dentro de la transacción");
        }
        const avisos = [];
        if (altas.length) avisos.push(`Se dieron de alta: ${altas.join(", ")}.`);
        if (desarmados.length) avisos.push(`Bloque(s) ${desarmados.join(", ")} quedaron vacíos y se desarmaron.`);
        if (granel.length) {
            const cj = granel.reduce((s, l) => s + l.cantidad_cajas, 0);
            avisos.push(`${granel.length} lote(s) a granel / sin bloque: ${cj} cajas.`);
        }
        if (d.lineas_directas.length) {
            const cj = d.lineas_directas.reduce((s, l) => s + l.cantidad_cajas, 0);
            avisos.push(`${d.lineas_directas.length} lote(s) directo de finca: ${cj} cajas.`);
        }
        avisos.push(`${evidencias.length} evidencia(s) guardada(s): inocuidad y carga.`);
        respuesta = {
            mensaje: `Despacho ${completo.folio_despacho} confirmado: ${completo.cantidad_tarimas} tarimas y ${completo.cantidad_cajas} cajas salieron a ${completo.cliente} · ${completo.cedis}`,
            despacho: completo,
            avisos
        };
        commitSolicitado = true;
        const resultadoCommit = await client.query("COMMIT");
        if (resultadoCommit.command !== "COMMIT") {
            throw new Error("PostgreSQL no confirmó COMMIT");
        }
        confirmado = true;
        transaccionAbierta = false;
    } catch (error) {
        // Un error de red durante COMMIT no permite saber si se confirmó.
        // No borrar archivos ni invitar a repetir el despacho a ciegas.
        if (commitSolicitado && !confirmado) {
            errorCliente = error;
            console.error("Resultado de COMMIT no confirmado:", error);
            return res.status(503).json({
                error: "No se pudo verificar el resultado del despacho. Consulta el folio antes de repetir la operación.",
                codigo: "DESPACHO_RESULTADO_INCIERTO",
                id_despacho: referencia?.id_despacho ?? null,
                folio_despacho: referencia?.folio_despacho ?? null
            });
        }
        if (transaccionAbierta) {
            try {
                await client.query("ROLLBACK");
            } catch (errorRollback) {
                errorCliente = errorRollback;
                console.error("Error al revertir la transacción:", errorRollback);
                return res.status(503).json({
                    error: "No se pudo verificar la cancelación de la transacción. Consulta el historial antes de repetir la operación.",
                    codigo: "DESPACHO_RESULTADO_INCIERTO",
                    id_despacho: referencia?.id_despacho ?? null,
                    folio_despacho: referencia?.folio_despacho ?? null
                });
            }
        } else if (client) {
            errorCliente = error;
        }
        // Conservar evidencias: otro intento puede haberlas registrado.
        // La depuración de huérfanos requiere una política separada.
        if (error instanceof ErrorNegocio) {
            return res.status(error.status).json({ error: `${error.message}. No se guardó nada.` });
        }
        // El detalle completo (constraint, tabla, columna) queda solo en el log.
        console.error("Error al confirmar el despacho:", {
            codigo: error.code,
            constraint: error.constraint,
            tabla: error.table,
            columna: error.column,
            detalle: error.detail,
            mensaje: error.message
        });
        if (error.code === "P0001") return res.status(409).json({ error: `${error.message}. No se guardó nada.` });
        if (error.code === "23505" && ["evidencias_archivos_pkey", "evidencias_archivos_token_carga_id_key"].includes(error.constraint)) {
            return res.status(409).json({ error: "Una evidencia ya está registrada. Consulta el historial del despacho antes de repetirlo. No se guardó este intento." });
        }
        if (error.code === "23505")
            return res.status(409).json({ error: "Alguno de los datos nuevos ya existe (celular o placas). Actualiza y elígelo de la lista. No se guardó nada." });
        if (error.code === "23503" || error.code === "23514")
            return res.status(409).json({ error: mensajeErrorIntegridad(error) });
        return res.status(500).json({ error: "Error al confirmar el despacho. No se guardó nada." });
    } finally {
        if (client) client.release(errorCliente);
    }
    // La respuesta HTTP queda fuera del bloque que gestiona el rollback.
    return res.status(201).json(respuesta);
};
export const despachoCompletoController = { getTarimas, getClientesDirecto, crearDespachoCompleto };
