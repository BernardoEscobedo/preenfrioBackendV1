import { db } from "../database/connection.database.js";

// ============================================================================
// ACTIVADOR DE MANTENIMIENTOS PROGRAMADOS
// ============================================================================
// Las lecturas reutilizan una verificación exitosa durante 30 segundos.
// Las escrituras fuerzan la verificación; si falla, la API responde 503.
// Una consulta en curso se comparte entre peticiones concurrentes.
// Los controladores pueden elegir modo estricto para distinguir un fallo
// de una activación exitosa sin pendientes.
// ============================================================================

const zona = () => process.env.ZONA_HORARIA || "America/Mexico_City";
const ESPERA_MS = 30_000;
const INTERVALO_MS = 60_000;
let ultimaExitosa = null;
let enCurso = null;
let intervalo = null;

const ejecutarActivacion = (forzar = false) => {
    // Nunca saltar una consulta que todavía no ha terminado.
    if (enCurso) return enCurso;
    if (!forzar && ultimaExitosa !== null && Date.now() - ultimaExitosa < ESPERA_MS) {
        return Promise.resolve(0);
    }

    enCurso = Promise.resolve()
        .then(() => db.query(
            "SELECT public.fn_activar_mantenimientos_programados($1) AS activados",
            [zona()]
        ))
        .then((r) => {
            const n = Number(r.rows[0]?.activados ?? 0);
            ultimaExitosa = Date.now();
            if (n > 0) console.log(`[mantenimientos] ${n} preventivo(s) iniciados a su hora programada`);
            return n;
        })
        .catch((e) => {
            ultimaExitosa = null;
            console.error("[mantenimientos] No se pudieron activar los programados:", e.message);
            throw e;
        })
        .finally(() => {
            enCurso = null;
        });

    return enCurso;
};

// Conserva el contrato previo para llamadas no estrictas. El middleware y
// las verificaciones sensibles emplean estricto: true.
export const activarMantenimientosProgramados = async (forzar = false, { estricto = false } = {}) => {
    try {
        return await ejecutarActivacion(forzar);
    } catch (error) {
        if (estricto) throw error;
        return 0;
    }
};

export const middlewareActivarProgramados = async (req, res, next) => {
    const lectura = ["GET", "HEAD", "OPTIONS"].includes(req.method);
    try {
        await activarMantenimientosProgramados(!lectura, { estricto: true });
    } catch {
        return res.status(503).json({
            error: "No se pudo verificar el estado de los mantenimientos. Intenta nuevamente.",
            codigo: "MANTENIMIENTOS_NO_VERIFICADOS"
        });
    }
    return next();
};

export const iniciarActivadorProgramados = () => {
    if (intervalo !== null) return intervalo;
    // El modo no estricto registra el error y evita rechazos no manejados.
    void activarMantenimientosProgramados(true);
    intervalo = setInterval(() => {
        void activarMantenimientosProgramados(true);
    }, INTERVALO_MS);
    intervalo.unref?.();
    return intervalo;
};
