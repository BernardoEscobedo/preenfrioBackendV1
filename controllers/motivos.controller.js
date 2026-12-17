import { db } from "../database/connection.database.js";
import m from "../models/motivos.model.js";
// ============================================================================
// MOTIVOS DE DESVIACIÓN
// ============================================================================
//   GET    /motivos-desviacion             árbol completo (todos los estados)
//   POST   /motivos-desviacion             { nivel 2|3, nombre, padres[] }
//   PUT    /motivos-desviacion/:id         { nombre, padres[] } (nivel 1: solo nombre)
//   PUT    /motivos-desviacion/:id/hijos   { hijos[] } enlaza motivos que ya existen
//   PATCH  /motivos-desviacion/:id/estado  { estado 0|1 }
//   DELETE /motivos-desviacion/:id         solo si ningún flete lo usa y no tiene hijos
//
// Reglas:
//   · Nivel 1 lo fija el sistema: no se crea, no se da de baja, no se borra;
//     solo cambia su nombre.
//   · Nivel 2 cuelga de uno o varios nivel 1; nivel 3 de uno o varios nivel 2.
//   · Al crear o editar un motivo: al menos un padre activo.
//   · Al enlazar desde el padre: los hijos deben ser del nivel siguiente y
//     estar activos (los dados de baja que ya estaban enlazados se respetan).
//     Si al quitar un enlace un hijo se queda sin padre, se avisa (sale en
//     "Sin motivo del que dependan").
//   · Nombre único dentro del mismo nivel.
//   · Usado en fletes o con hijos: no se borra, se da de baja.
//
// Permisos para el front (listado):
//   puede_editar  cat_motivos.editar   Nuevo, Editar, Enlazar
//   puede_baja    cat_motivos.baja     Baja/Reactivar, Borrar
// ============================================================================
class ErrorNegocio extends Error {
    constructor(mensaje, status = 409) {
        super(mensaje);
        this.status = status;
    }
}
const falla = (mensaje, status = 409) => {
    throw new ErrorNegocio(mensaje, status);
};
const NIVEL = { 1: "nivel 1", 2: "nivel 2", 3: "nivel 3" };
const responder = (res, error, contexto) => {
    if (error instanceof ErrorNegocio) return res.status(error.status).json({ error: error.message });
    console.error(`Error al ${contexto}:`, error);
    if (error.code === "23505") return res.status(409).json({ error: "Ya existe un motivo con ese nombre en ese nivel" });
    if (error.code === "23503") return res.status(409).json({ error: "El motivo está en uso: dalo de baja en lugar de borrarlo" });
    if (["23514", "P0001"].includes(error.code)) return res.status(409).json({ error: `La BD rechazó el dato: ${error.message}` });
    res.status(500).json({ error: `Error al ${contexto}` });
};
const enTransaccion = async (req, fn) => {
    const client = await db.connect();
    try {
        await client.query("BEGIN");
        await m.usuarioEnSesion(client, req.id_usuario);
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
const validarPadres = async (client, nivel, padres) => {
    if (!padres.length) falla(`Elige al menos un motivo de ${NIVEL[nivel - 1]} del que dependa`, 400);
    const validos = await m.getActivosDeNivel(client, padres, nivel - 1);
    if (validos.length !== padres.length) {
        falla(`Algún padre no existe, está dado de baja o no es de ${NIVEL[nivel - 1]}`);
    }
};
// ----------------------------------------------------------------------------
const listar = async (req, res) => {
    try {
        res.status(200).json({
            motivos: await m.listar(),
            puede_editar: Boolean(req.puedeEditarMotivos),
            puede_baja: Boolean(req.puedeBajaMotivos)
        });
    } catch (error) {
        responder(res, error, "obtener los motivos");
    }
};
const crear = async (req, res) => {
    try {
        const { nivel, nombre, padres } = req.body;
        const r = await enTransaccion(req, async (client) => {
            if (await m.nombreOcupado(client, nivel, nombre)) falla(`Ya existe "${nombre}" en ${NIVEL[nivel]}`);
            await validarPadres(client, nivel, padres);
            const nuevo = await m.crear(client, { nivel, nombre });
            await m.reemplazarPadres(client, nuevo.id_motivo, padres);
            return nuevo;
        });
        res.status(201).json({ mensaje: `Motivo de ${NIVEL[nivel]} "${nombre}" creado`, id_motivo: r.id_motivo });
    } catch (error) {
        responder(res, error, "crear el motivo");
    }
};
const actualizar = async (req, res) => {
    try {
        const { nombre, padres } = req.body;
        const avisos = await enTransaccion(req, async (client) => {
            const actual = await m.getById(client, req.params.id, true);
            if (!actual) falla("Motivo no encontrado", 404);
            const nivel = Number(actual.nivel);
            if (await m.nombreOcupado(client, nivel, nombre, actual.id_motivo)) falla(`Ya existe "${nombre}" en ${NIVEL[nivel]}`);
            await m.renombrar(client, actual.id_motivo, nombre);
            if (nivel === 1) return [];
            await validarPadres(client, nivel, padres);
            await m.reemplazarPadres(client, actual.id_motivo, padres);
            return actual.usos > 0 ? [`${actual.usos} flete(s) ya lo usan: verán el nombre nuevo.`] : [];
        });
        res.status(200).json({ mensaje: "Motivo actualizado", avisos });
    } catch (error) {
        responder(res, error, "actualizar el motivo");
    }
};
// Enlaza motivos que ya existen como hijos de este padre
const enlazarHijos = async (req, res) => {
    try {
        const { hijos } = req.body;
        const r = await enTransaccion(req, async (client) => {
            const padre = await m.getById(client, req.params.id, true);
            if (!padre) falla("Motivo no encontrado", 404);
            const nivel = Number(padre.nivel);
            if (nivel === 3) falla("Un motivo de nivel 3 no lleva motivos debajo");
            if (Number(padre.estado) !== 1) falla(`"${padre.nombre}" está dado de baja: reactívalo para enlazarle motivos`);
            const actuales = await m.getIdsHijos(client, padre.id_motivo);
            const nuevos = hijos.filter((h) => !actuales.includes(h));
            if (nuevos.length) {
                const validos = await m.getActivosDeNivel(client, nuevos, nivel + 1);
                if (validos.length !== nuevos.length) {
                    falla(`Algún motivo no existe, está dado de baja o no es de ${NIVEL[nivel + 1]}`);
                }
            }
            const quitados = actuales.filter((h) => !hijos.includes(h));
            const sinPadre = quitados.length ? await m.getQuedanSinPadre(client, padre.id_motivo, quitados) : [];
            await m.reemplazarHijos(client, padre.id_motivo, hijos);
            return { padre, agregados: nuevos.length, quitados: quitados.length, sinPadre };
        });
        const avisos = [];
        if (r.sinPadre.length) {
            avisos.push(
                `Quedaron sin motivo del que dependan: ${r.sinPadre.slice(0, 5).join(", ")}${r.sinPadre.length > 5 ? "…" : ""}. Salen al final para que los enlaces.`
            );
        }
        if (!hijos.length) {
            avisos.push(`"${r.padre.nombre}" quedó sin motivos debajo: al capturar se aceptan todos los de ${NIVEL[Number(r.padre.nivel) + 1]}.`);
        }
        res.status(200).json({
            mensaje: `"${r.padre.nombre}": ${r.agregados} enlazado(s), ${r.quitados} quitado(s)`,
            avisos
        });
    } catch (error) {
        responder(res, error, "enlazar los motivos");
    }
};
const cambiarEstado = async (req, res) => {
    try {
        const { estado } = req.body;
        const r = await enTransaccion(req, async (client) => {
            const actual = await m.getById(client, req.params.id, true);
            if (!actual) falla("Motivo no encontrado", 404);
            if (Number(actual.nivel) === 1) falla("Los motivos de nivel 1 los usa el sistema: no se dan de baja");
            if (Number(actual.estado) === estado) falla(estado === 1 ? "Ya está activo" : "Ya está dado de baja");
            await m.cambiarEstado(client, actual.id_motivo, estado);
            return actual;
        });
        const avisos =
            estado === 0 && r.hijos > 0
                ? [`Tiene ${r.hijos} motivo(s) de ${NIVEL[Number(r.nivel) + 1]} debajo: siguen activos, revísalos.`]
                : [];
        res.status(200).json({ mensaje: estado === 1 ? `"${r.nombre}" reactivado` : `"${r.nombre}" dado de baja`, avisos });
    } catch (error) {
        responder(res, error, "cambiar el estado del motivo");
    }
};
const eliminar = async (req, res) => {
    try {
        const nombre = await enTransaccion(req, async (client) => {
            const actual = await m.getById(client, req.params.id, true);
            if (!actual) falla("Motivo no encontrado", 404);
            if (Number(actual.nivel) === 1) falla("Los motivos de nivel 1 los usa el sistema: no se borran");
            if (actual.usos > 0) falla(`${actual.usos} flete(s) lo usan: dalo de baja en lugar de borrarlo`);
            if (actual.hijos > 0) falla(`Tiene ${actual.hijos} motivo(s) debajo: quítaselos o dalo de baja`);
            await m.eliminar(client, actual.id_motivo);
            return actual.nombre;
        });
        res.status(200).json({ mensaje: `"${nombre}" borrado` });
    } catch (error) {
        responder(res, error, "borrar el motivo");
    }
};
export const motivosController = { listar, crear, actualizar, enlazarHijos, cambiarEstado, eliminar };
