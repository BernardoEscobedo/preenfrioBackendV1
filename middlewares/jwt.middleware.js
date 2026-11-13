import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import { db } from "../database/connection.database.js";

dotenv.config();

// ============================================================================
// AUTENTICACIÓN Y PERMISOS POR ROL (v2: nivel + capacidades)
// ============================================================================
// JERARQUÍA INCLUSIVA POR NIVEL
//   nivel 1 Admin ⊂ 2 Coordinador ⊂ 3 Supervisor ⊂ 4 Operativo
//
//   Los guards comparan el NIVEL del rol, no su id. Así los roles nuevos
//   (coordinadores de transporte, gerente, analista) entran con nivel 2 sin
//   romper ninguna ruta existente.
//
// CAPACIDADES (columnas de la tabla roles)
//   alcance_total  ve todas las cámaras (cargarAlcance)
//   solo_lectura   la petición que no sea GET se rechaza AQUÍ, para todo el
//                  sistema: el analista ve todo y no puede cambiar nada
//   region         Chiapas / Colima / Tabasco (NULL = todas)
//   tarifas        NULL · 'ver' · 'capturar' · 'autorizar'
//
// QUÉ DEJA EN req
//   req.id_usuario  quién registró cada movimiento
//   req.id_role     id del rol (esAdmin sigue siendo id_role === 1)
//   req.nivel       jerarquía para los guards
//   req.rol         { clave, nivel, alcance_total, solo_lectura, region, tarifas }
//   req.usuario     payload completo
//
// LA SESIÓN SE VALIDA CONTRA LA BD EN CADA PETICIÓN
//   Una baja o un cambio de rol surten efecto en la siguiente petición.
// ============================================================================

/** Niveles. Se conserva el nombre ROLES por compatibilidad con el código. */
export const ROLES = {
    ADMIN: 1,
    COORDINADOR: 2,
    SUPERVISOR: 3,
    OPERATIVO: 4
};

/** Respaldo si la BD aún no tiene la columna nivel (antes de la migración). */
const NIVEL_POR_ID = { 1: 1, 2: 2, 3: 3, 4: 4, 5: 2, 6: 2, 7: 2, 8: 2, 9: 2 };

/** Peticiones que un rol de solo lectura sí puede hacer aunque no sean GET. */
const PERMITIDAS_SOLO_LECTURA = [/\/auth\/logout$/, /\/auth\/cambiar-password$/, /\/packing\//];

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
    return v2
        ? `SELECT u.id_role, u.estado, r.clave, r.nivel, r.alcance_total, r.solo_lectura, r.region, r.tarifas
           FROM usuarios u LEFT JOIN roles r ON r.id_role = u.id_role
           WHERE u.id_usuario = $1`
        : `SELECT u.id_role, u.estado FROM usuarios u WHERE u.id_usuario = $1`;
};

// ----------------------------------------------------------------------------
// verifyToken — valida la sesión
// ----------------------------------------------------------------------------
export const verifyToken = async (req, res, next) => {
    // ---- 1) El token ----
    let payload;
    try {
        const header = req.headers.authorization;
        if (!header || !header.startsWith("Bearer ")) {
            return res.status(401).json({ error: "No se envió el token de sesión" });
        }
        payload = jwt.verify(header.split(" ")[1], process.env.JWT_SECRET);
    } catch (error) {
        if (error.name === "TokenExpiredError") {
            return res.status(401).json({ error: "Tu sesión expiró, vuelve a iniciar sesión", expirado: true });
        }
        return res.status(401).json({ error: "Token inválido" });
    }

    const idUsuario = payload.id_usuario ?? payload.id ?? null;
    if (!idUsuario) {
        return res.status(401).json({ error: "El token no contiene los datos de sesión esperados" });
    }

    // ---- 2) La cuenta y su rol, contra la BD ----
    try {
        const result = await db.query(await consultaCuenta(), [idUsuario]);
        const cuenta = result.rows[0];

        if (!cuenta || Number(cuenta.estado) !== 1) {
            return res.status(401).json({ error: "Tu cuenta está deshabilitada o ya no existe", deshabilitado: true });
        }

        const idRole = Number(cuenta.id_role);
        const nivel = Number(cuenta.nivel ?? NIVEL_POR_ID[idRole] ?? 4);

        req.id_usuario = Number(idUsuario);
        req.id_role = idRole;
        req.nivel = nivel;
        req.rol = {
            clave: cuenta.clave ?? null,
            nivel,
            // Sin migración: admin y coordinador conservan el alcance total
            alcance_total: cuenta.alcance_total ?? [1, 2].includes(idRole),
            solo_lectura: Boolean(cuenta.solo_lectura),
            region: cuenta.region ?? null,
            tarifas: cuenta.tarifas ?? (idRole === 1 ? "autorizar" : null)
        };
        req.usuario = { ...payload, id_role: idRole, nivel };

        // ---- 3) Solo lectura: nada que no sea consultar ----
        if (req.rol.solo_lectura && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
            const ruta = req.originalUrl.split("?")[0];
            if (!PERMITIDAS_SOLO_LECTURA.some((r) => r.test(ruta))) {
                return res.status(403).json({ error: "Tu rol es de solo lectura: puedes consultar, pero no registrar ni modificar." });
            }
        }

        next();
    } catch (error) {
        console.error("Error al validar la sesión contra la BD:", error);
        return res.status(500).json({ error: "No se pudo validar la sesión" });
    }
};

// ----------------------------------------------------------------------------
// Guards por nivel
// ----------------------------------------------------------------------------
const guardDeRol = (nivelMinimo, etiqueta) => (req, res, next) => {
    if (!req.nivel) return res.status(401).json({ error: "Sesión no válida" });
    if (req.nivel <= nivelMinimo) return next();
    return res.status(403).json({ error: `Necesitas permisos de ${etiqueta} para esta acción` });
};

export const verifyAdmin       = guardDeRol(ROLES.ADMIN, "administrador");
export const verifyCoordinador = guardDeRol(ROLES.COORDINADOR, "coordinador");
export const verifySupervisor  = guardDeRol(ROLES.SUPERVISOR, "supervisor");
export const verifyOperativo   = guardDeRol(ROLES.OPERATIVO, "operativo");

// ----------------------------------------------------------------------------
// Guard de tarifas
// ----------------------------------------------------------------------------
//   verifyTarifas("ver")        ver · capturar · autorizar
//   verifyTarifas("capturar")   capturar · autorizar
//   verifyTarifas("autorizar")  autorizar (gerente y admin)
const ORDEN_TARIFAS = { ver: 1, capturar: 2, autorizar: 3 };
export const verifyTarifas = (minimo) => (req, res, next) => {
    const propio = ORDEN_TARIFAS[req.rol?.tarifas] ?? 0;
    if (propio >= ORDEN_TARIFAS[minimo]) return next();
    return res.status(403).json({
        error: minimo === "autorizar"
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
        { expiresIn: "12h" }
    );
