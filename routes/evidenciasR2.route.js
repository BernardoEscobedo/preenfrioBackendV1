import express, { Router } from "express";
import { recibirPedazo } from "../utils/r2.js";

// ============================================================================
// CARGA DE EVIDENCIAS A CLOUDFLARE R2
// ============================================================================
//   PUT /api/preenfrio/evidencias-r2/carga/:token
//
// Es el "upload_url" que entrega POST /evidencias/:origen/:id/sesion cuando
// ALMACENAMIENTO=r2. El navegador manda los pedazos con Content-Range, igual
// que a SharePoint. No lleva Authorization: el :token firmado amarra la carga
// al archivo autorizado y caduca en 6 horas.
// ============================================================================

const router = Router();

router.put("/carga/:token", express.raw({ type: () => true, limit: "12mb" }), recibirPedazo);

export default router;
