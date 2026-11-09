// ============================================================================
// Obtener SP_SITE_ID y SP_DRIVE_ID
// ============================================================================
// Uso (desde la carpeta Backend, con SP_TENANT_ID, SP_CLIENT_ID y
// SP_CLIENT_SECRET ya en el .env, y el permiso ya concedido al sitio):
//
//   node scripts/idsSharepoint.js https://TUEMPRESA.sharepoint.com/sites/TUSITIO
//
// Imprime el id del sitio y las bibliotecas con su id.
// ============================================================================
import "dotenv/config";
import { _graph as graph } from "../utils/sharepoint.js";

const url = process.argv[2];
if (!url) {
    console.log("Uso: node scripts/idsSharepoint.js https://TUEMPRESA.sharepoint.com/sites/TUSITIO");
    process.exit(1);
}

try {
    const u = new URL(url);
    const sitio = await graph("GET", `/sites/${u.hostname}:${u.pathname.replace(/\/$/, "")}?$select=id,displayName,webUrl`);
    console.log("\nSitio:", sitio.displayName, "·", sitio.webUrl);
    console.log(`SP_SITE_ID=${sitio.id}\n`);

    const { value } = await graph("GET", `/sites/${sitio.id}/drives?$select=id,name,webUrl`);
    console.log("Bibliotecas (copia el id de la que guardará las evidencias):");
    for (const d of value) console.log(`  ${d.name.padEnd(28)} SP_DRIVE_ID=${d.id}`);
    console.log("");
} catch (e) {
    console.error(`\n✖ ${e.status ?? ""} ${e.message}`);
    if (e.status === 401 || e.status === 403)
        console.error("  La app no tiene acceso al sitio: revisa el consentimiento de administrador y el permiso 'write' al sitio (paso 3).");
    if (e.status === 404) console.error("  No existe ese sitio: revisa la URL.");
    process.exit(1);
}
