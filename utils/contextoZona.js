import { AsyncLocalStorage } from "node:async_hooks";

// ============================================================================
// CONTEXTO DE ZONA DE LA PETICIÓN
// ============================================================================
// cargarAlcance guarda aquí las zonas del usuario y los modelos las leen:
//
//   zonasActuales()  null = todas (admin) · [] = ninguna · [1, 2] = esas
//   zonaActual()     una sola zona para los modelos que todavía filtran con
//                    "$n::INT IS NULL OR zona = $n":
//                      admin                → null
//                      sin zonas            → 0 (no ve nada)
//                      una zona             → esa
//                      varias (no todas)    → la primera (hasta migrar el
//                                             modelo a zonasActuales)
//                      todas las activas    → null
//
//   veSinCamara()    ve la producción de sus zonas que aún no tiene cámara
//                    (quien asigna cámara o planea flete).
//
// Para migrar un modelo a varias zonas:
//   antes:  AND ($2::INT IS NULL OR f.zona = $2)        [zonaActual()]
//   ahora:  AND ($2::INT[] IS NULL OR f.zona = ANY($2)) [zonasActuales()]
//
// Sin contexto (una ruta que no usa cargarAlcance): sin filtro de zona.
// ============================================================================

const almacen = new AsyncLocalStorage();

export const correrConZona = (contexto, fn) => almacen.run(contexto, fn);

/** Zonas del usuario de la petición: null = todas. */
export const zonasActuales = () => {
    const c = almacen.getStore();
    if (!c) return null;
    return c.zonas === undefined ? null : c.zonas;
};

/** Una sola zona (compatibilidad): null = todas · 0 = ninguna. */
export const zonaActual = () => almacen.getStore()?.zona ?? null;

/** ¿El usuario ve la producción sin cámara de sus zonas? */
export const veSinCamara = () => almacen.getStore()?.verSinCamara ?? false;
