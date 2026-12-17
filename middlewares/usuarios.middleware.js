// ============================================================================
// VALIDACIONES DE USUARIOS
// ============================================================================
// El nombre de cuenta se normaliza a minúsculas y sin espacios: evita que
// "Bernardo" y "bernardo" convivan como cuentas distintas y que un espacio
// invisible al final impida iniciar sesión.
//
// CONTRASEÑA · mismas reglas que auth.controller.js (cambiarPassword):
//   · mínimo 15 caracteres (se cuentan caracteres, no bytes)
//   · máximo 72 bytes en UTF-8: bcrypt ignora lo que pasa de ahí, y una
//     contraseña truncada en silencio aceptaría variantes que no son la real
//
// ROL: ya no hay lista fija de roles. Solo se exige un id entero positivo;
// que exista lo valida la FK usuarios_id_role_fkey y el controller responde
// 409 ("El empleado o el rol indicados no existen").
// ============================================================================

export const MIN_PASSWORD = 15;
export const MAX_BYTES_BCRYPT = 72;

/** Entero positivo dentro del rango de INTEGER de PostgreSQL. */
const esIdValido = (valor) => {
    if (typeof valor === "number") {
        return Number.isSafeInteger(valor) && valor > 0 && valor <= 2147483647;
    }
    if (typeof valor === "string" && /^\d+$/.test(valor.trim())) {
        const n = Number(valor.trim());
        return n > 0 && n <= 2147483647;
    }
    return false;
};

/**
 * Valida una contraseña nueva con las reglas del sistema.
 * Devuelve el mensaje de error o null si es válida.
 */
export const errorPassword = (password, campo = "password") => {
    if (typeof password !== "string" || password.length === 0) {
        return `El campo "${campo}" es obligatorio`;
    }
    if ([...password].length < MIN_PASSWORD) {
        return `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres`;
    }
    if (Buffer.byteLength(password, "utf8") > MAX_BYTES_BCRYPT) {
        return `La contraseña no debe exceder ${MAX_BYTES_BCRYPT} bytes en UTF-8`;
    }
    return null;
};

// Valida el alta (exige contraseña)
export const validarUsuarioNuevo = (req, res, next) => {
    const errorBase = validarCamposBase(req.body ?? {});
    if (errorBase) {
        return res.status(400).json({ error: errorBase });
    }

    const errorPass = errorPassword(req.body.password);
    if (errorPass) {
        return res.status(400).json({ error: errorPass });
    }

    normalizar(req.body);
    next();
};

// Valida la edición (la contraseña se cambia con su propio endpoint)
export const validarUsuarioEdicion = (req, res, next) => {
    const errorBase = validarCamposBase(req.body ?? {});
    if (errorBase) {
        return res.status(400).json({ error: errorBase });
    }

    normalizar(req.body);
    next();
};

// Valida el restablecimiento de contraseña que hace el admin
// (PATCH /resetpassword/:id). Mismas reglas que el alta.
export const validarResetPassword = (req, res, next) => {
    const errorPass = errorPassword(req.body?.password);
    if (errorPass) {
        return res.status(400).json({ error: errorPass });
    }
    next();
};

// Campos comunes al alta y a la edición
function validarCamposBase({ usuario, id_empleado, id_role }) {
    if (!usuario || typeof usuario !== "string" || usuario.trim() === "") {
        return 'El campo "usuario" es obligatorio';
    }
    if (usuario.trim().length < 3) {
        return "El nombre de usuario debe tener al menos 3 caracteres";
    }
    if (usuario.trim().length > 60) {
        return "El nombre de usuario no puede exceder 60 caracteres";
    }
    // Sin espacios ni caracteres raros: el usuario se teclea en un tablet
    // de planta, donde un espacio invisible es difícil de detectar.
    if (!/^[a-zA-Z0-9._-]+$/.test(usuario.trim())) {
        return "El usuario solo puede contener letras, números, punto, guion y guion bajo";
    }

    if (!esIdValido(id_empleado)) {
        return 'El campo "id_empleado" es obligatorio y debe ser un número entero positivo';
    }
    if (!esIdValido(id_role)) {
        return 'El campo "id_role" es obligatorio: elige un puesto de la lista';
    }

    return null;
}

// Normaliza el nombre de cuenta para que no haya duplicados por mayúsculas
// y deja los ids como números.
function normalizar(body) {
    body.usuario = String(body.usuario).trim().toLowerCase();
    body.id_empleado = Number(String(body.id_empleado).trim());
    body.id_role = Number(String(body.id_role).trim());
}

export const validarIdUsuario = (req, res, next) => {
    const { id } = req.params;
    if (!esIdValido(id)) {
        return res.status(400).json({
            error: "El id de usuario debe ser un número entero positivo"
        });
    }
    next();
};
