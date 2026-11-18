import zonasModel from "../models/zonas.model.js";

// GET /api/preenfrio/zonas · combos de empleados y cámaras
const getZonas = async (req, res) => {
    try {
        res.status(200).json(await zonasModel.getZonas());
    } catch (error) {
        console.error("Error al obtener zonas:", error);
        res.status(500).json({ error: "Error al obtener las zonas" });
    }
};

export const zonasController = { getZonas };
