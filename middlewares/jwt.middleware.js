import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import { db } from "../database/connection.database.js";

dotenv.config();

// ============================================================================
// AUTENTICACIÓN Y PERMISOS (v3: permisos por usuario)
// ============================================================================
// El acceso ya NO sale del rol: se asigna a mano por usuario (solo el admin).
//   usuarios.es_admin   acceso a todo
//   usuarios_permisos   módulos y acciones ('modulo.accion')
//   usuarios_zonas      zonas (una o varias)
//   usuarios_camaras    cámaras (las carga cargarAlcance)
//
// verifyToken valida la sesión contra la BD EN CADA PETICIÓN y deja:
//   req.id_usuario   quién hace la petición
//   req.esAdmin      acceso a todo
//   req.permisos     Set de claves 'modulo.accion' (admin: todas)
//   req.zonas        zonas asignadas (admin: todas)
//   req.id_role      el puesto (solo para mostrar; ya no da permisos)
//   req.nivel, req.rol, req.usuario   compatibilidad con rutas viejas
//
// Si el admin quita un permiso, deja de valer en la siguiente petición.
//
// GUARDS
//   requierePermiso("despachos.despachar", ...)   al menos una de las claves
//   verifyAdmin                                   solo administrador
//
// TRANSICIÓN: verifyCoordinador / verifySupervisor / verifyOperativo y
// verifyTarifas siguen funcionando por rol en las rutas que todavía no se
// migran. Cada archivo de routes/ que se migre los cambia por requierePermiso.
// ============================================================================

/** Niveles. Se conserva por compatibilidad con rutas que aún no se migran. */
export const ROLES = {
    ADMIN: 1,
    COORDINADOR: 2,
    SUPERVISOR: 3,
    OPERATIVO: 4
};

/** Respaldo si la BD no tiene la columna nivel. */
const NIVEL_POR_ID = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 2, 6: 2, 7: 2, 8: 2, 9: 2 };

let columnasRol = null;

const consultaCuenta = async () => {
    if (columnasRol === null) {
        const r = await db.query(
            `SELECT column_name FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'roles'`
        );
        columnasRol = new Set(r.rows.map((x) => x.column_name));
    }
    const v2 = columnasRol.has("nivel");
    return `SELECT u.id_role, u.estado, u.es_admin,
                   fn_permisos_usuario(u.id_usuario) AS permisos,
                   fn_zonas_usuario(u.id_usuario)    AS zonas
                   ${v2 ? ", r.clave, r.nivel, r.region, r.tarifas" : ""}
            FROM usuarios u
            LEFT JOIN roles r ON r.id_role = u.id_role
            WHERE u.id_usuario = $1`;
};

// ----------------------------------------------------------------------------
// verifyToken — valida la sesión y carga los permisos
// ----------------------------------------------------------------------------
export const verifyToken = async (req, res, next) => {
    // ---- 1) El token ----
    let payload;
    try {
        const header = req.headers.authorization;
        if (!header || !header.startsWith("Bearer ")) {
            return res.status(401).json({ error: "No se envió el token de sesión" });
        }
        payload = jwt.verify(header.split(" ")[1], process.env.JWT_SECRET, {
            algorithms: ["HS256"]
        });
        if (!payload || typeof payload !== "object" || !Number.isFinite(payload.exp)) {
            return res.status(401).json({ error: "Token inválido" });
        }
    } catch (error) {
        if (error.name === "TokenExpiredError") {
            return res.status(401).json({ error: "Tu sesión expiró, vuelve a iniciar sesión", expirado: true });
        }
        return res.status(401).json({ error: "Token inválido" });
    }

    const idCrudo = payload.id_usuario ?? payload.id ?? null;
    const idUsuario = typeof idCrudo === "number" || (typeof idCrudo === "string" && /^\d+$/.test(idCrudo))
        ? Number(idCrudo) : NaN;
    if (!Number.isSafeInteger(idUsuario) || idUsuario < 1 || idUsuario > 2147483647) {
        return res.status(401).json({ error: "El token no contiene los datos de sesión esperados" });
    }

    // ---- 2) La cuenta y sus permisos, contra la BD ----
    try {
        const result = await db.query(await consultaCuenta(), [idUsuario]);
        const cuenta = result.rows[0];

        if (!cuenta || Number(cuenta.estado) !== 1) {
            return res.status(401).json({ error: "Tu cuenta está deshabilitada o ya no existe", deshabilitado: true });
        }

        const idRole = Number(cuenta.id_role);
        const nivel = Number(cuenta.nivel ?? NIVEL_POR_ID[idRole] ?? 4);
        const esAdmin = Boolean(cuenta.es_admin);

        req.id_usuario = Number(idUsuario);
        req.id_role = idRole;
        req.nivel = nivel;
        req.esAdmin = esAdmin;
        req.permisos = new Set(cuenta.permisos ?? []);
        req.zonas = (cuenta.zonas ?? []).map(Number);
        req.rol = {
            clave: cuenta.clave ?? null,
            nivel,
            alcance_total: esAdmin,
            solo_lectura: false,
            region: cuenta.region ?? null,
            tarifas: cuenta.tarifas ?? (esAdmin ? "autorizar" : null)
        };
        req.usuario = { ...payload, id_role: idRole, nivel, es_admin: esAdmin };
        next();
    } catch (error) {
        console.error("Error al validar la sesión contra la BD:", error);
        return res.status(500).json({ error: "No se pudo validar la sesión" });
    }
};

// ----------------------------------------------------------------------------
// Guards por permiso (los nuevos)
// ----------------------------------------------------------------------------
/** ¿El usuario de la petición tiene la clave? (el admin siempre) */
export const tienePermiso = (req, clave) => Boolean(req.esAdmin || req.permisos?.has(clave));

/** Al menos una de las claves. */
export const requierePermiso =
    (...claves) =>
    (req, res, next) => {
        if (!req.permisos) return res.status(401).json({ error: "Sesión no válida" });
        if (req.esAdmin || claves.some((c) => req.permisos.has(c))) return next();
        return res.status(403).json({ error: "No tienes permiso para esta acción. Pídelo al administrador." });
    };

/** Solo el administrador. */
export const verifyAdmin = (req, res, next) =>
    req.esAdmin ? next() : res.status(403).json({ error: "Solo el administrador puede hacer esto" });

// ----------------------------------------------------------------------------
// Guards por nivel (TRANSICIÓN: rutas que todavía no se migran)
// ----------------------------------------------------------------------------
const guardDeRol = (nivelMinimo, etiqueta) => (req, res, next) => {
    if (!req.nivel) return res.status(401).json({ error: "Sesión no válida" });
    if (req.esAdmin || req.nivel <= nivelMinimo) return next();
    return res.status(403).json({ error: `Necesitas permisos de ${etiqueta} para esta acción` });
};

export const verifyCoordinador = guardDeRol(ROLES.COORDINADOR, "coordinador");
export const verifySupervisor = guardDeRol(ROLES.SUPERVISOR, "supervisor");
export const verifyOperativo = guardDeRol(ROLES.OPERATIVO, "operativo");

const ORDEN_TARIFAS = { ver: 1, capturar: 2, autorizar: 3 };

export const verifyTarifas = (minimo) => (req, res, next) => {
    if (req.esAdmin) return next();
    const propio = ORDEN_TARIFAS[req.rol?.tarifas] ?? 0;
    if (propio >= ORDEN_TARIFAS[minimo]) return next();
    return res.status(403).json({
        error:
            minimo === "autorizar"
                ? "Solo el gerente de logística puede autorizar, rechazar o corregir tarifas"
                : "Tu rol no tiene acceso a las tarifas logísticas"
    });
};

// ----------------------------------------------------------------------------
// firmarToken — se usa en el login
// ----------------------------------------------------------------------------
export const firmarToken = (usuario) =>
    jwt.sign(
        { id_usuario: usuario.id_usuario, usuario: usuario.usuario, id_role: usuario.id_role },
        process.env.JWT_SECRET,
        { algorithm: "HS256", expiresIn: "12h" }
    );
