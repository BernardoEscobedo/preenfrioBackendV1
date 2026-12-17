import { db } from "../database/connection.database.js";
import m from "../models/tarifas.model.js";
import { zonasActuales } from "../utils/contextoZona.js";
// ============================================================================
// RUTAS Y TARIFAS
// ============================================================================
//   GET    /tarifas/catalogos                 zonas, CEDIS y permisos
//   GET    /tarifas?id_zona&buscar             todas las tarifas (historial)
//   GET    /tarifas/sin-tarifa?id_zona         CEDIS con producción y sin tarifa vigente
//   POST   /tarifas                            nueva tarifa (cierra la anterior)
//   PUT    /tarifas/:id                        corregir
//   PATCH  /tarifas/:id/terminar               { vigente_hasta } termina la vigencia
//   DELETE /tarifas/:id                        borrar (solo si ningún flete la usa)
//
// Ruta = zona + CEDIS + TIPO DE UNIDAD (1 Sencillo · 2 Caja full).
// Reglas (ver tarifas.model.js):
//   · Nueva tarifa con fecha posterior a la última de la ruta: la anterior se
//     cierra el día previo. Si ya hay una tarifa que empieza en esa fecha o
//     después, se corrige esa en lugar de crear otra.
//   · Sin traslapes de vigencia en la misma ruta y unidad.
//   · Si algún flete ya la usa: no cambia monto ni fecha de inicio, ni se borra.
//   · El tipo de unidad no se corrige: si se capturó mal, se borra (si nadie
//     la usa) o se termina y se captura la correcta.
//
// Permisos para el front (/catalogos):
//   puede_editar  cat_tarifas.editar   Nueva, Corregir, Nuevo monto
//   puede_baja    cat_tarifas.baja     Terminar, Borrar
// ============================================================================
class ErrorNegocio extends Error {
    constructor(mensaje, status = 409) {
        super(mensaje);
        this.status = status;
    }
}
const falla = (mensaje, status) => {
    throw new ErrorNegocio(mensaje, status);
};
const UNIDAD = { 1: "sencillo", 2: "full" };
const pesos = (v) => Number(v).toLocaleString("es-MX", { style: "currency", currency: "MXN" });
const fecha = (f) => (f ? `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}` : "sin fin");
const FIN = "9999-12-31";
// ¿Se cruzan dos vigencias? (hasta null = sin fin)
const traslapa = (a, b) => a.vigente_desde <= (b.vigente_hasta ?? FIN) && b.vigente_desde <= (a.vigente_hasta ?? FIN);
const responder = (res, error, contexto) => {
    if (error instanceof ErrorNegocio) return res.status(error.status).json({ error: error.message });
    console.error(`Error al ${contexto}:`, error);
    if (error.code === "23505") {
        return res.status(409).json({ error: "Esa ruta ya tiene una tarifa abierta (sin fecha fin) para ese tipo de unidad" });
    }
    if (error.code === "23503") return res.status(409).json({ error: "Algún flete usa esa tarifa: no se puede borrar" });
    if (["23514", "P0001"].includes(error.code)) return res.status(409).json({ error: `La BD rechazó el dato: ${error.message}` });
    res.status(500).json({ error: `Error al ${contexto}` });
};
const enTransaccion = async (fn) => {
    const client = await db.connect();
    try {
        await client.query("BEGIN");
        const r = await fn(client);
        await client.query("COMMIT");
        return r;
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
};
const validarZona = (id_zona) => {
    const z = zonasActuales();
    if (z !== null && !z.includes(Number(id_zona))) falla("Solo puedes capturar tarifas de tu zona", 403);
};
const tomarTarifa = async (client, id) => {
    const t = await m.getById(client, id);
    if (!t) falla("Tarifa no encontrada", 404);
    await m.bloquearRuta(client, t.id_zona, t.id_cc, t.tipo_unidad);
    return t;
};
// ----------------------------------------------------------------------------
const getCatalogos = async (req, res) => {
    try {
        res.status(200).json({
            ...(await m.getCatalogos()),
            puede_editar: Boolean(req.puedeEditarTarifas),
            puede_baja: Boolean(req.puedeBajaTarifas)
        });
    } catch (error) {
        responder(res, error, "obtener los catálogos de tarifas");
    }
};
const listar = async (req, res) => {
    try {
        res.status(200).json(await m.listar(req.filtros));
    } catch (error) {
        responder(res, error, "obtener las tarifas");
    }
};
const getSinTarifa = async (req, res) => {
    try {
        res.status(200).json(await m.getSinTarifa(req.filtros));
    } catch (error) {
        responder(res, error, "obtener las rutas sin tarifa");
    }
};
const crear = async (req, res) => {
    try {
        const d = req.body;
        validarZona(d.id_zona);
        const r = await enTransaccion(async (client) => {
            if (!(await m.existeZona(client, d.id_zona))) falla("La zona no existe o está dada de baja");
            if (!(await m.existeCedis(client, d.id_cc))) falla("El CEDIS no existe o está dado de baja");
            await m.bloquearRuta(client, d.id_zona, d.id_cc, d.tipo_unidad);
            const ruta = await m.getTarifasRuta(client, d.id_zona, d.id_cc, d.tipo_unidad);
            const posterior = ruta.find((t) => t.vigente_desde >= d.vigente_desde);
            if (posterior) {
                falla(
                    `Ya hay una tarifa de ${UNIDAD[d.tipo_unidad]} de ${pesos(posterior.monto)} desde el ${fecha(posterior.vigente_desde)}: corrígela en lugar de crear otra`
                );
            }
            const avisos = [];
            const anterior = ruta[ruta.length - 1];
            if (anterior && traslapa(anterior, d)) {
                const cerrada = await m.cerrarAntesDe(client, anterior.id_tarifa, d.vigente_desde);
                avisos.push(
                    `La tarifa anterior de ${UNIDAD[d.tipo_unidad]} de ${pesos(anterior.monto)} quedó vigente hasta el ${fecha(cerrada.vigente_hasta)}.`
                );
            }
            const nueva = await m.insertar(client, d, req.id_usuario);
            return { nueva, avisos };
        });
        res.status(201).json({ mensaje: `Tarifa de ${UNIDAD[d.tipo_unidad]} guardada`, id_tarifa: r.nueva.id_tarifa, avisos: r.avisos });
    } catch (error) {
        responder(res, error, "guardar la tarifa");
    }
};
const corregir = async (req, res) => {
    try {
        const d = req.body;
        const avisos = await enTransaccion(async (client) => {
            const t = await tomarTarifa(client, req.params.id);
            validarZona(t.id_zona);
            if (t.usos > 0) {
                if (Number(d.monto) !== Number(t.monto) || d.vigente_desde !== t.vigente_desde) {
                    falla(
                        `${t.usos} flete(s) ya usan esta tarifa: no cambia el monto ni la fecha de inicio. Si el precio cambió, captura una tarifa nueva desde la fecha del cambio`
                    );
                }
            }
            const otras = (await m.getTarifasRuta(client, t.id_zona, t.id_cc, t.tipo_unidad)).filter(
                (o) => o.id_tarifa !== t.id_tarifa
            );
            const choca = otras.find((o) => traslapa(o, d));
            if (choca) {
                falla(`Se cruza con la tarifa de ${pesos(choca.monto)} (${fecha(choca.vigente_desde)} a ${fecha(choca.vigente_hasta)})`);
            }
            await m.actualizar(client, t.id_tarifa, d, req.id_usuario);
            return t.usos > 0 ? [] : ["Los fletes en borrador toman el monto nuevo cuando se vuelven a guardar."];
        });
        res.status(200).json({ mensaje: "Tarifa corregida", avisos });
    } catch (error) {
        responder(res, error, "corregir la tarifa");
    }
};
const terminar = async (req, res) => {
    try {
        const { vigente_hasta } = req.body;
        await enTransaccion(async (client) => {
            const t = await tomarTarifa(client, req.params.id);
            validarZona(t.id_zona);
            if (vigente_hasta < t.vigente_desde) {
                falla(`La fecha fin no puede ser antes del inicio (${fecha(t.vigente_desde)})`);
            }
            await m.terminar(client, t.id_tarifa, vigente_hasta);
        });
        res.status(200).json({ mensaje: `Tarifa vigente hasta el ${fecha(vigente_hasta)}` });
    } catch (error) {
        responder(res, error, "terminar la tarifa");
    }
};
const eliminar = async (req, res) => {
    try {
        await enTransaccion(async (client) => {
            const t = await tomarTarifa(client, req.params.id);
            validarZona(t.id_zona);
            if (t.usos > 0) falla(`${t.usos} flete(s) usan esta tarifa: termínala en lugar de borrarla`);
            await m.eliminar(client, t.id_tarifa);
        });
        res.status(200).json({ mensaje: "Tarifa borrada" });
    } catch (error) {
        responder(res, error, "borrar la tarifa");
    }
};
export const tarifasController = { getCatalogos, listar, getSinTarifa, crear, corregir, terminar, eliminar };
