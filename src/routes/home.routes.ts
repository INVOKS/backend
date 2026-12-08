import { Router } from "express";
import * as homeController from "../controllers/home.controller.js";
import { authenticate } from "../middlewares/auth.middleware.js";

const router = Router();

// Endpoint user login untuk melihat peringkat ruangan dan barang favorit
router.get("/favorites", authenticate, homeController.favorites);

export default router;
