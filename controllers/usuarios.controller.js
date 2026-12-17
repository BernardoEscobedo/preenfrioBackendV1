import bcrypt from "bcrypt";
import usuariosModel from "../models/usuarios.model.js";
import { errorPassword } from "../middlewares/usuarios.middleware.js";

// ============================================================================
// USUARIOS
// ============================================================================
// Módulo reservado al administrador.
//
// v4 · ACCESOS POR USUARIO
//   El rol es solo el PUESTO que se muestra. Quién es administrador lo dice
//   usuarios.es_admin, y las zonas, cámaras, módulos y acciones se asignan
//   en el modal de Permisos (/api/preenfrio/permisos/usuarios/:id).
//   Se retira la "zona de trabajo" de este módulo.
//
// ÚLTIMO ADMINISTRADOR
//   Se revisa aquí (mensaje claro) y lo garantiza la BD con
//   trg_candado_admin. Si el trigger lo frena (P0001), se responde 409 con
//   su mensaje en vez de un 500.
//
// DESHABILITAR ES LA VÍA NORMAL DE BAJA
//   Corta el acceso en la siguiente petición (verifyToken valida contra la
//   BD) y conserva la autoría de todo lo que la cuenta registró.
//
// v3.0 · HISTORIAL
//   Deshabilitar exige motivo; habilitar lo acepta opcional. Los dos
//   quedan en historial_estados (GET /bajas/historial) con quién y cuándo.
// ============================================================================

const SALT_ROUNDS = 10;

const AVISO_SIN_ACCESOS =
    "Asígnale sus permisos (botón del candado): zonas, cámaras, módulos y acciones. Sin ellos no verá ningún dato.";

/** Cuenta que no es admin y le falta zona o cámara: no ve datos. */
const sinAccesos = (u) =>
    !u.es_admin && (Number(u.zonas_asignadas) === 0 || Number(u.camaras_asignadas) === 0);

/** Error del trigger trg_candado_admin (último admin activo). */
const esCandadoAdmin = (error) =>
    error?.code === "P0001" && /último administrador activo/i.test(error.message ?? "");

// ---------------------------------------------------------
// CONSULTAS
// ---------------------------------------------------------

const getUsuarios = async (req, res) => {
    try {
        const usuarios = await usuariosModel.getUsuarios();
        res.status(200).json(usuarios);
    } catch (error) {
        console.error("Error al obtener usuarios:", error);
        res.status(500).json({ error: "Error al obtener los usuarios" });
    }
};

const getUsuarioById = async (req, res) => {
    try {
        const usuario = await usuariosModel.getUsuarioById(req.params.id);
        if (!usuario) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }
        res.status(200).json(usuario);
    } catch (error) {
        console.error("Error al obtener usuario:", error);
        res.status(500).json({ error: "Error al obtener el usuario" });
    }
};

const getRoles = async (req, res) => {
    try {
        const roles = await usuariosModel.getRoles();
        res.status(200).json(roles);
    } catch (error) {
        console.error("Error al obtener roles:", error);
        res.status(500).json({ error: "Error al obtener los roles" });
    }
};

// Cuentas habilitadas sin admin y sin zona o sin cámara asignada
const getSinCamaras = async (req, res) => {
    try {
        const usuarios = await usuariosModel.getSinCamaras();
        res.status(200).json(usuarios);
    } catch (error) {
        console.error("Error al obtener usuarios sin accesos:", error);
        res.status(500).json({ error: "Error al obtener los usuarios" });
    }
};

// ---------------------------------------------------------
// ALTA Y EDICIÓN
// ---------------------------------------------------------

const createUsuario = async (req, res) => {
    try {
        const { usuario, password, id_empleado, id_role } = req.body;

        if (await usuariosModel.existeUsuario(usuario)) {
            return res.status(409).json({
                error: `El usuario "${usuario}" ya existe`
            });
        }

        const empleado = await usuariosModel.getEstadoEmpleado(Number(id_empleado));
        if (!empleado) {
            return res.status(409).json({ error: "El empleado indicado no existe" });
        }
        // Una cuenta nueva para alguien dado de baja sería un acceso abierto
        // para quien ya no trabaja aquí.
        if (Number(empleado.estado) === 0) {
            return res.status(409).json({
                error: `${empleado.nombre} ${empleado.apellidos} está dado de baja. Reactívalo primero en el módulo de bajas.`
            });
        }

        const password_hash = await bcrypt.hash(password, SALT_ROUNDS);

        const nuevo = await usuariosModel.createUsuario({
            usuario,
            password_hash,
            id_empleado: Number(id_empleado),
            id_role: Number(id_role)
        });

        const completo = await usuariosModel.getUsuarioById(nuevo.id_usuario);

        // Una cuenta nueva nace sin accesos: es_admin = false y sin
        // zonas, cámaras ni permisos.
        const avisos = completo && sinAccesos(completo) ? [AVISO_SIN_ACCESOS] : [];

        res.status(201).json({ usuario: completo, avisos });
    } catch (error) {
        console.error("Error al crear usuario:", error);
        if (error.code === "23505") {
            return res.status(409).json({ error: "Ese nombre de usuario ya existe" });
        }
        if (error.code === "23503") {
            return res.status(409).json({
                error: "El empleado o el rol indicados no existen"
            });
        }
        res.status(500).json({ error: "Error al crear el usuario" });
    }
};

// Cambia nombre de cuenta, empleado y puesto. No toca accesos: el puesto
// ya no da ni quita permisos, así que aquí no hay candado de admin.
const updateUsuario = async (req, res) => {
    try {
        const { id } = req.params;
        const { usuario, id_empleado, id_role } = req.body;

        const existente = await usuariosModel.getUsuarioById(id);
        if (!existente) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }

        if (await usuariosModel.existeUsuario(usuario, Number(id))) {
            return res.status(409).json({
                error: `El usuario "${usuario}" ya está en uso por otra cuenta`
            });
        }

        await usuariosModel.updateUsuario(id, {
            usuario,
            id_empleado: Number(id_empleado),
            id_role: Number(id_role)
        });

        const completo = await usuariosModel.getUsuarioById(id);
        const cambioRol = Number(existente.id_role) !== Number(id_role);

        res.status(200).json({
            ...completo,
            aviso: cambioRol
                ? "El puesto se actualizó. Sus accesos no cambian: se administran en Permisos."
                : null
        });
    } catch (error) {
        console.error("Error al actualizar usuario:", error);
        if (error.code === "23505") {
            return res.status(409).json({ error: "Ese nombre de usuario ya existe" });
        }
        if (error.code === "23503") {
            return res.status(409).json({
                error: "El empleado o el rol indicados no existen"
            });
        }
        res.status(500).json({ error: "Error al actualizar el usuario" });
    }
};

// PATCH /api/preenfrio/usuarios/deshabilitar/:id   (motivo obligatorio)
const deshabilitarUsuario = async (req, res) => {
    try {
        const { id } = req.params;

        if (Number(id) === Number(req.id_usuario)) {
            return res.status(409).json({
                error: "No puedes deshabilitar tu propia cuenta"
            });
        }

        const existente = await usuariosModel.getUsuarioById(id);
        if (!existente) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }
        if (Number(existente.estado) === 0) {
            return res.status(409).json({
                error: "La cuenta ya está deshabilitada"
            });
        }

        if (existente.es_admin) {
            const otrosAdmins = await usuariosModel.contarAdminsActivos(Number(id));
            if (otrosAdmins === 0) {
                return res.status(409).json({
                    error: "No puedes deshabilitar al único administrador activo del sistema."
                });
            }
        }

        const cuenta = await usuariosModel.setEstado(id, 0, {
            id_usuario_accion: req.id_usuario,
            motivo: req.body.motivo
        });

        res.status(200).json({
            mensaje: `Cuenta "${cuenta.usuario}" deshabilitada. Pierde el acceso en su siguiente acción. Quedó registrado en el historial.`,
            usuario: cuenta
        });
    } catch (error) {
        console.error("Error al deshabilitar usuario:", error);
        if (esCandadoAdmin(error)) {
            return res.status(409).json({ error: error.message });
        }
        res.status(500).json({ error: "Error al deshabilitar el usuario" });
    }
};

// PATCH /api/preenfrio/usuarios/habilitar/:id   (motivo opcional)
const habilitarUsuario = async (req, res) => {
    try {
        const { id } = req.params;

        const existente = await usuariosModel.getUsuarioById(id);
        if (!existente) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }
        if (Number(existente.estado) === 1) {
            return res.status(409).json({
                error: "La cuenta ya está habilitada"
            });
        }

        // Si la persona ya no trabaja aquí, su cuenta no debe volver a abrirse
        if (Number(existente.empleado_estado) === 0) {
            return res.status(409).json({
                error: `${existente.nombre_empleado} ${existente.apellidos_empleado} está dado de baja como empleado. Reactívalo primero en el módulo de bajas.`
            });
        }

        const cuenta = await usuariosModel.setEstado(id, 1, {
            id_usuario_accion: req.id_usuario,
            motivo: req.body.motivo
        });

        res.status(200).json({
            mensaje: `Cuenta "${cuenta.usuario}" habilitada.`,
            usuario: cuenta,
            aviso: sinAccesos(existente) ? AVISO_SIN_ACCESOS : null
        });
    } catch (error) {
        console.error("Error al habilitar usuario:", error);
        res.status(500).json({ error: "Error al habilitar el usuario" });
    }
};

// PATCH /api/preenfrio/usuarios/resetpassword/:id
// La regla la valida validarResetPassword en la ruta; se repite aquí por si
// alguien conecta el controller sin el middleware.
const resetPassword = async (req, res) => {
    try {
        const { id } = req.params;
        const { password } = req.body ?? {};

        const errorPass = errorPassword(password);
        if (errorPass) {
            return res.status(400).json({ error: errorPass });
        }

        const password_hash = await bcrypt.hash(password, SALT_ROUNDS);
        const actualizado = await usuariosModel.resetPassword(id, password_hash);

        if (!actualizado) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }

        res.status(200).json({
            mensaje: `Contraseña restablecida para "${actualizado.usuario}"`
        });
    } catch (error) {
        console.error("Error al restablecer la contraseña:", error);
        res.status(500).json({ error: "Error al restablecer la contraseña" });
    }
};

// Solo cuentas creadas por error, sin registros. Para dar de baja: deshabilitar.
const deleteUsuario = async (req, res) => {
    try {
        const { id } = req.params;

        if (Number(id) === Number(req.id_usuario)) {
            return res.status(409).json({
                error: "No puedes eliminar tu propia cuenta"
            });
        }

        const existente = await usuariosModel.getUsuarioById(id);
        if (!existente) {
            return res.status(404).json({ error: "Usuario no encontrado" });
        }

        if (existente.es_admin && Number(existente.estado) === 1) {
            const otrosAdmins = await usuariosModel.contarAdminsActivos(Number(id));
            if (otrosAdmins === 0) {
                return res.status(409).json({
                    error: "No puedes eliminar al único administrador activo del sistema."
                });
            }
        }

        const eliminado = await usuariosModel.deleteUsuario(id);

        res.status(200).json({
            mensaje: "Usuario eliminado correctamente",
            usuario: eliminado
        });
    } catch (error) {
        console.error("Error al eliminar usuario:", error);
        if (esCandadoAdmin(error)) {
            return res.status(409).json({ error: error.message });
        }
        if (error.code === "23503") {
            return res.status(409).json({
                error: "No se puede eliminar: la cuenta ya tiene registros (recepciones, movimientos, evidencias o historial). Deshabilítala: pierde el acceso y el histórico se conserva."
            });
        }
        res.status(500).json({ error: "Error al eliminar el usuario" });
    }
};

export const usuariosController = {
    getUsuarios,
    getUsuarioById,
    getRoles,
    getSinCamaras,
    createUsuario,
    updateUsuario,
    deshabilitarUsuario,
    habilitarUsuario,
    resetPassword,
    deleteUsuario
};
