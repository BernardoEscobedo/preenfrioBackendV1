// ============================================================================
// Prueba de SharePoint de punta a punta
// ============================================================================
//   node scripts/probarSharepoint.js
//
// 1. Variables   2. Token   3. Biblioteca   4. Carpeta raíz
// 5. Sube un archivo de prueba como lo hace el navegador
// 6. Lo lee (como al confirmar)   7. Lo borra
// ============================================================================
import "dotenv/config";
import {
    sharepointConfigurado,
    infoBiblioteca,
    rutaEvidencias,
    crearSesionCarga,
    obtenerArchivo,
    eliminarArchivo
} from "../utils/sharepoint.js";

const ok = (t) => console.log(`✔ ${t}`);
const pista = {
    400: "Revisa SP_TENANT_ID / SP_CLIENT_ID.",
    401: "Secreto inválido o caducado: usa el VALOR del secreto, no el Secret ID.",
    403: "Sin permiso: falta el consentimiento de administrador o el rol 'write' al sitio.",
    404: "SP_DRIVE_ID no existe o la app no ve esa biblioteca."
};

try {
    if (!sharepointConfigurado()) throw Object.assign(new Error("Faltan variables SP_* en el .env"), { status: 0 });
    ok("Variables SP_* presentes");

    const b = await infoBiblioteca();
    ok(`Token y biblioteca: "${b.name}" · ${b.webUrl}`);

    const carpeta = rutaEvidencias("_prueba");
    const nombre = `prueba_${Date.now()}.txt`;
    const sesion = await crearSesionCarga(carpeta, nombre);
    ok(`Sesión de carga en ${carpeta}`);

    const contenido = Buffer.from("Prueba de conexion Preenfrio Chanitos");
    const r = await fetch(sesion.uploadUrl, {
        method: "PUT",
        headers: { "Content-Range": `bytes 0-${contenido.length - 1}/${contenido.length}` },
        body: contenido
    });
    const subido = await r.json();
    if (!r.ok) throw Object.assign(new Error(`La carga falló: ${JSON.stringify(subido)}`), { status: r.status });
    ok(`Archivo subido (id ${subido.id})`);

    const archivo = await obtenerArchivo(subido.id);
    ok(`Archivo verificado: ${archivo.name} · ${archivo.size} bytes`);

    await eliminarArchivo(subido.id);
    ok("Archivo de prueba eliminado");

    console.log("\n✅ SharePoint listo: ya se pueden registrar pulpeos y evidencias.\n");
} catch (e) {
    console.error(`\n✖ ${e.status ?? ""} ${e.message}`);
    if (pista[e.status]) console.error(`  ${pista[e.status]}`);
    process.exit(1);
}
