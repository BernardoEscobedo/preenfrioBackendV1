// ============================================================================
// VALIDACIONES DE EMPLEADOS
// ============================================================================
// Las columnas son NOT NULL en la BD. Se validan aquí para devolver un
// mensaje claro en vez de dejar que Postgres responda con un error técnico.
//
// ZONA (v3): id_zona del catálogo zonas (1 Chiapas · 2 Colima · 3 Tabasco).
// Decide qué ve el usuario del empleado. La base rechaza una zona que no
// exista (empleados_id_zona_fkey).
// ============================================================================

export const validarEmpleado = (req, res, next) => {
    const { nombre, apellidos, turno, id_zona } = req.body;

    if (!nombre || typeof nombre !== "string" || nombre.trim() === "") {
        return res.status(400).json({ error: 'El campo "nombre" es obligatorio' });
    }
    if (nombre.length > 60) {
        return res.status(400).json({ error: 'El campo "nombre" no puede exceder 60 caracteres' });
    }

    if (!apellidos || typeof apellidos !== "string" || apellidos.trim() === "") {
        return res.status(400).json({ error: 'El campo "apellidos" es obligatorio' });
    }
    if (apellidos.length > 80) {
        return res.status(400).json({ error: 'El campo "apellidos" no puede exceder 80 caracteres' });
    }

    if (!turno || typeof turno !== "string" || turno.trim() === "") {
        return res.status(400).json({
            error: 'El campo "turno" es obligatorio (ej. DIURNO, NOCTURNO, COMPLETO)'
        });
    }

    const zona = Number(id_zona);
    if (!Number.isInteger(zona) || zona <= 0) {
        return res.status(400).json({ error: "Elige la zona del empleado (Chiapas, Colima o Tabasco)" });
    }

    // Se normaliza aquí para no repetir .trim() en el modelo
    req.body.nombre = nombre.trim();
    req.body.apellidos = apellidos.trim();
    req.body.turno = turno.trim();
    req.body.id_zona = zona;

    next();
};

export const validarIdEmpleado = (req, res, next) => {
    const { id } = req.params;

    if (!id || isNaN(Number(id))) {
        return res.status(400).json({ error: "El id de empleado debe ser un número válido" });
    }

    next();
};
