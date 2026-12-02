import { db } from "../database/connection.database.js";
import { zonasActuales } from "../utils/contextoZona.js";

// ============================================================================
// BLOQUES Y PULPEOS · cámaras de las pestañas
// ============================================================================
//   GET /api/preenfrio/tarimas/camaras
//
// Preenfríos (1), conservaciones (2) y CAJAS TEMPORALES abiertas (3,
// es_temporal) donde se arman bloques y se pulpea. La caja temporal funciona
// como una cámara más mientras está abierta; al cerrarse deja de salir.
//
// Alcance: solo las cámaras del usuario (req.camaras ya incluye sus cajas
// temporales) y de su zona de trabajo. Admin: todas.
// Orden: preenfríos, conservaciones y al final las cajas.
// ============================================================================

const getCamaras = async (req, res) => {
    try {
        const result = await db.query(
            `SELECT v.*, c.es_temporal, c.id_camara_origen, c.id_zona
             FROM vw_disponibilidad_camaras v
             JOIN camaras c ON c.id_camara = v.id_camara
             WHERE c.estado = 1
               AND (c.tipo_camara IN (1, 2) OR (c.tipo_camara = 3 AND c.es_temporal))
               AND ($1::INT[] IS NULL OR c.id_camara = ANY($1))
               AND ($2::INT[] IS NULL OR c.id_zona = ANY($2))
             ORDER BY c.tipo_camara, c.nombre_camara`,
            [Array.isArray(req.camaras) ? req.camaras : null, zonasActuales()]
        );
        res.status(200).json({ camaras: result.rows });
    } catch (error) {
        console.error("Error al obtener las cámaras de bloques:", error);
        res.status(500).json({ error: "Error al obtener las cámaras" });
    }
};

export const tarimasCamarasController = { getCamaras };
