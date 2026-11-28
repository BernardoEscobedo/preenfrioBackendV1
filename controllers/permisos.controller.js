import { db } from "../database/connection.database.js";
import m from "../models/permisos.model.js";

// ============================================================================
// PERMISOS POR USUARIO · solo admin (salvo /mios)
// ============================================================================
//   GET /permisos/mios                 lo que puede el usuario de la sesión
//                                      (+ nombres de sus zonas para el selector
//                                      de zona de trabajo)
//   GET /permisos/catalogo             módulos, zonas, cámaras y usuarios
//   GET /permisos/usuarios/:id         asignaciones de un usuario
//   PUT /permisos/usuarios/:id         { es_admin, permisos[], zonas[], camaras[] }
//
// Reglas:
//   · Un usuario nuevo no tiene nada: el admin le asigna todo.
//   · El admin tiene acceso a todo sin asignaciones.
//   · Las cámaras deben ser de las zonas asignadas.
//   · Si tiene alguna acción de un módulo, también tiene "ver" (se agrega).
//   · No se puede quitar al último admin activo (lo frena la BD).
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

const responder = (res, error, contexto) => {
    if (error instanceof ErrorNegocio) return res.status(error.status).json({ error: error.message });
    console.error(`Error al ${contexto}:`, error);
    if (["P0001", "23503", "23514"].includes(error.code)) return res.status(409).json({ error: error.message });
    res.status(500).json({ error: `Error al ${contexto}` });
};

// ----------------------------------------------------------------------------

const getMios = async (req, res) => {
    try {
        const a = await m.getAcceso(req.id_usuario);
        if (!a) return res.status(401).json({ error: "Tu usuario está dado de baja" });
        const zonas = (a.zonas ?? []).map(Number);
        res.status(200).json({
            es_admin: Boolean(a.es_admin),
            permisos: a.permisos ?? [],
            zonas,
            zonas_detalle: zonas.length ? await m.getZonasDetalle(zonas) : [],
            camaras: (a.camaras ?? []).map(Number)
        });
    } catch (error) {
        responder(res, error, "obtener tus permisos");
    }
};

const getCatalogo = async (req, res) => {
    try {
        res.status(200).json(await m.getCatalogo());
    } catch (error) {
        responder(res, error, "obtener el catálogo de permisos");
    }
};

const getUsuario = async (req, res) => {
    try {
        const u = await m.getUsuario(db, req.params.id);
        if (!u) return res.status(404).json({ error: "Usuario no encontrado" });
        res.status(200).json({
            ...u,
            permisos: (u.permisos ?? []).map(Number),
            zonas: (u.zonas ?? []).map(Number),
            camaras: (u.camaras ?? []).map(Number)
        });
    } catch (error) {
        responder(res, error, "obtener los permisos del usuario");
    }
};

const guardar = async (req, res) => {
    const id = req.params.id;
    const d = req.body;
    const client = await db.connect();
    try {
        await client.query("BEGIN");
        await m.usuarioEnSesion(client, req.id_usuario, "Permisos asignados por el administrador");

        const u = await m.getUsuario(client, id, true);
        if (!u) falla("Usuario no encontrado", 404);
        if (Number(u.estado) !== 1) falla(`${u.usuario} está dado de baja: reactívalo antes de asignarle permisos`);

        // ---- Catálogo ----
        const catalogo = (await m.getCatalogo()).permisos;
        const porId = new Map(catalogo.map((p) => [Number(p.id_permiso), p]));
        const validos = await m.getPermisosValidos(client, d.permisos);
        if (validos.length !== d.permisos.length) falla("Algún permiso no existe o está dado de baja");

        // Toda acción de un módulo lleva también su "ver"
        const permisos = new Set(d.permisos);
        for (const idp of d.permisos) {
            const p = porId.get(idp);
            if (p && p.accion !== "ver") {
                const ver = catalogo.find((x) => x.modulo === p.modulo && x.accion === "ver");
                if (ver) permisos.add(Number(ver.id_permiso));
            }
        }

        const zonasValidas = await m.getZonasValidas(client, d.zonas);
        if (zonasValidas.length !== d.zonas.length) falla("Alguna zona no existe o está dada de baja");

        const camaras = await m.getCamarasValidas(client, d.camaras);
        if (camaras.length !== d.camaras.length) falla("Alguna cámara no existe, está dada de baja o es temporal");
        if (!d.es_admin) {
            const fuera = camaras.filter((c) => !d.zonas.includes(Number(c.id_zona)));
            if (fuera.length) {
                falla(`Estas cámaras no son de las zonas asignadas: ${fuera.map((c) => c.nombre_camara).join(", ")}`);
            }
        }

        // ---- Guardar (el candado del último admin lo pone la BD) ----
        if (Boolean(u.es_admin) !== d.es_admin) await m.setAdmin(client, id, d.es_admin);
        await m.reemplazarPermisos(client, id, [...permisos], req.id_usuario);
        await m.reemplazarZonas(client, id, d.zonas, req.id_usuario);
        await m.reemplazarCamaras(client, id, d.camaras);

        await client.query("COMMIT");

        const avisos = [];
        if (d.es_admin) avisos.push(`${u.usuario} es administrador: tiene acceso a todo.`);
        else if (!permisos.size) avisos.push(`${u.usuario} quedó sin módulos: al entrar no verá nada.`);
        else if (!d.zonas.length) avisos.push(`${u.usuario} no tiene zonas: no verá información operativa.`);
        if (Number(id) === Number(req.id_usuario) && !d.es_admin) {
            avisos.push("Te quitaste el acceso de administrador: vuelve a iniciar sesión.");
        }
        res.status(200).json({ mensaje: `Permisos de ${u.usuario} guardados`, avisos });
    } catch (error) {
        await client.query("ROLLBACK");
        responder(res, error, "guardar los permisos");
    } finally {
        client.release();
    }
};

export const permisosController = { getMios, getCatalogo, getUsuario, guardar };
