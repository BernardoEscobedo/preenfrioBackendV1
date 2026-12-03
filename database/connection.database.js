import "dotenv/config";
import pg from "pg";
import { readFileSync } from "node:fs";

const { Pool } = pg;

const requeridas = ["PGHOST", "PGDATABASE", "PGUSER", "PGPASSWORD"];
const faltantes = requeridas.filter((nombre) => !process.env[nombre]?.trim());
if (faltantes.length) {
    throw new Error(`Faltan variables de PostgreSQL: ${faltantes.join(", ")}`);
}
const puerto = Number(process.env.PGPORT || 5432);
if (!Number.isInteger(puerto) || puerto < 1 || puerto > 65535) {
    throw new Error("PGPORT debe ser un entero entre 1 y 65535.");
}

// Supabase / conexiones remotas: exigir TLS con validación de certificado
// y nombre del host. Se admite una CA oficial proporcionada por el operador.
const modoSSL = process.env.PGSSLMODE || "verify-full";
const local = ["localhost", "127.0.0.1", "::1"].includes(process.env.PGHOST);
if (modoSSL !== "verify-full" && !(modoSSL === "disable" && local && process.env.NODE_ENV !== "production")) {
    throw new Error("PGSSLMODE debe ser verify-full; disable solo para PostgreSQL local de desarrollo.");
}
let ssl = false;
if (modoSSL === "verify-full") {
    ssl = { rejectUnauthorized: true };
    if (process.env.PGSSLROOTCERT?.trim()) {
        ssl.ca = readFileSync(process.env.PGSSLROOTCERT, "utf8");
    }
}

const db = new Pool({
    host: process.env.PGHOST,
    port: puerto,
    database: process.env.PGDATABASE,
    user: process.env.PGUSER,
    password: process.env.PGPASSWORD,
    ssl,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 30000,
    allowExitOnIdle: true
});

// Los errores de clientes inactivos no deben quedar sin listener.
db.on("error", (error) => {
    console.error("❌ Error en una conexión inactiva de PostgreSQL:", error.code ?? error.message);
});

// Si la BD no está disponible al arrancar, no anunciar un backend listo.
try {
    await db.query({ text: "SELECT 1", query_timeout: 10000 });
    console.log(`✅ Conexión exitosa a PostgreSQL (${modoSSL === "verify-full" ? "TLS verificado" : "local sin TLS"})`);
} catch (error) {
    console.error("❌ Error en la conexión a la BD:", error.code ?? error.message);
    await db.end();
    throw new Error("No se pudo establecer la conexión inicial a PostgreSQL.");
}

export { db };
