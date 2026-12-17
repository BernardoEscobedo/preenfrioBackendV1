import bcrypt from "bcrypt";
import authModel from "../models/auth.model.js";
import { firmarToken } from "../middlewares/jwt.middleware.js";

// ============================================================================
// AUTENTICACIÓN
// ============================================================================
// SOBRE LOS MENSAJES DE ERROR
//   El login responde lo mismo para "usuario inexistente" y "contraseña
//   incorrecta". Distinguirlos le confirmaría a un atacante qué cuentas
//   existen, y no le aporta nada al usuario legítimo.
//
// v4 · ACCESOS POR USUARIO
//   El rol ya no da permisos: solo es el puesto que se muestra. Quién ve
//   todo lo decide usuarios.es_admin; lo demás (zonas, cámaras, módulos y
//   acciones) lo asigna el admin a cada usuario.
//
//   alcance_total se conserva por compatibilidad con el frontend y ahora
//   es igual a es_admin. Antes salía de [1, 2, 8, 9].includes(id_role).
// ============================================================================

// Hash ficticio calculado una vez: reduce la diferencia de tiempo entre
// una cuenta inexistente y una contraseña incorrecta.
const HASH_FICTICIO = bcrypt.hashSync("cuenta-ficticia-no-utilizable", 10);
const MIN_PASSWORD = 15;
const MAX_BYTES_BCRYPT = 72;

const passwordEntradaValida = (valor) =>
    typeof valor === "string" && valor.length > 0 && Buffer.byteLength(valor, "utf8") <= 4096;

/**
 * Datos de acceso que acompañan a la cuenta. Lo deciden la BD
 * (usuarios.es_admin, fn_zonas_usuario, fn_camaras_usuario), no el rol.
 */
const accesoDeCuenta = (cuenta) => {
    const esAdmin = cuenta.es_admin === true;
    return {
        es_admin: esAdmin,
        alcance_total: esAdmin,
        zonas: (cuenta.zonas ?? []).map(Number),
        camaras: (cuenta.camaras ?? []).map(Number)
    };
};

// POST /api/preenfrio/auth/login
const login = async (req, res) => {
    try {
        const { usuario, password } = req.body ?? {};

        if (typeof usuario !== "string" || !usuario.trim() || usuario.trim().length > 60 || !passwordEntradaValida(password)) {
            return res.status(400).json({
                error: "Usuario y contraseña son obligatorios"
            });
        }

        const encontrado = await authModel.buscarPorUsuario(usuario.trim());

        // Mismo mensaje y comparación bcrypt también para una cuenta inexistente.
        const coincide = await bcrypt.compare(password, encontrado?.password_hash ?? HASH_FICTICIO);
        if (!encontrado || !coincide) {
            return res.status(401).json({
                error: "Usuario o contraseña incorrectos"
            });
        }

        const token = firmarToken(encontrado);

        // El hash NUNCA sale del backend
        const { password_hash, ...datosUsuario } = encontrado;

        res.status(200).json({
            token,
            usuario: {
                ...datosUsuario,
                // Se manda con los dos nombres porque el frontend lee
                // 'role' en unos lados e 'id_role' en otros. Es el puesto,
                // no da permisos.
                role: encontrado.id_role,
                // El dashboard saluda con el nombre del empleado,
                // no con el de la cuenta.
                nombre_empleado: encontrado.nombre_empleado,
                ...accesoDeCuenta(encontrado)
            }
        });
    } catch (error) {
        console.error("Error en el login:", error);
        res.status(500).json({ error: "Error al iniciar sesión" });
    }
};

// GET /api/preenfrio/auth/perfil
// Refresca los datos de la sesión sin obligar a re-loguearse. Útil cuando
// el admin cambia los accesos y el cambio debe verse ya.
const getPerfil = async (req, res) => {
    try {
        const perfil = await authModel.getPerfil(req.id_usuario);
        if (!perfil) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }

        res.status(200).json({
            ...perfil,
            role: perfil.id_role,
            ...accesoDeCuenta(perfil)
        });
    } catch (error) {
        console.error("Error al obtener el perfil:", error);
        res.status(500).json({ error: "Error al obtener el perfil" });
    }
};

// GET /api/preenfrio/auth/miscamaras
const getMisCamaras = async (req, res) => {
    try {
        const camaras = await authModel.getCamarasAsignadas(req.id_usuario);
        res.status(200).json(camaras);
    } catch (error) {
        console.error("Error al obtener las cámaras del usuario:", error);
        res.status(500).json({ error: "Error al obtener tus cámaras" });
    }
};

// PATCH /api/preenfrio/auth/cambiarpassword
// El usuario cambia SU propia contraseña. Para restablecer la de otro está
// el módulo de Usuarios (solo admin).
const cambiarPassword = async (req, res) => {
    try {
        const { password_actual, password_nueva } = req.body ?? {};

        if (!passwordEntradaValida(password_actual) || !passwordEntradaValida(password_nueva)) {
            return res.status(400).json({
                error: "Debes indicar la contraseña actual y la nueva"
            });
        }
        if ([...password_nueva].length < MIN_PASSWORD) {
            return res.status(400).json({
                error: `La contraseña nueva debe tener al menos ${MIN_PASSWORD} caracteres`
            });
        }
        // bcrypt ignora los bytes posteriores a los primeros 72; no permitir
        // contraseñas nuevas que se trunquen silenciosamente.
        if (Buffer.byteLength(password_nueva, "utf8") > MAX_BYTES_BCRYPT) {
            return res.status(400).json({
                error: "La contraseña nueva no debe exceder 72 bytes en UTF-8"
            });
        }

        // Se pide la actual aunque la sesión sea válida: evita que alguien
        // cambie la contraseña en un equipo que quedó abierto.
        const hashActual = await authModel.getHash(req.id_usuario);
        if (!hashActual) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }

        const coincide = await bcrypt.compare(password_actual, hashActual);
        if (!coincide) {
            return res.status(401).json({
                error: "La contraseña actual no es correcta"
            });
        }

        const nuevoHash = await bcrypt.hash(password_nueva, 10);
        await authModel.actualizarPassword(req.id_usuario, nuevoHash);

        res.status(200).json({ mensaje: "Contraseña actualizada correctamente" });
    } catch (error) {
        console.error("Error al cambiar la contraseña:", error);
        res.status(500).json({ error: "Error al cambiar la contraseña" });
    }
};

export const authController = {
    login,
    getPerfil,
    getMisCamaras,
    cambiarPassword
};
