import { AsyncLocalStorage } from "node:async_hooks";

// ============================================================================
// CONTEXTO DE ZONA DE LA PETICIÓN
// ============================================================================
// cargarAlcance guarda aquí la zona del usuario (1 Chiapas · 2 Colima ·
// 3 Tabasco · null = todas) y los modelos la leen con zonaActual(). Así no
// hay que pasarla por cada controller.
//
// verSinCamara: los coordinadores de transporte también ven la producción
// de su zona que todavía no tiene cámara (la asignan ellos). Supervisores y
// operativos no: solo la de sus cámaras, como siempre.
//
// Sin contexto (una ruta que no usa cargarAlcance): sin filtro de zona, que
// es el comportamiento de antes.
// ============================================================================

const almacen = new AsyncLocalStorage();

export const correrConZona = (contexto, fn) => almacen.run(contexto, fn);

/** Zona del usuario de la petición (1, 2, 3) o null si ve todas. */
export const zonaActual = () => almacen.getStore()?.zona ?? null;

/** ¿El usuario ve la producción sin cámara de su zona? */
export const veSinCamara = () => almacen.getStore()?.verSinCamara ?? false;

/** Texto de empleados.zona → número de fincas.zona */
export const ZONA_NUMERO = { CHIAPAS: 1, COLIMA: 2, TABASCO: 3 };
