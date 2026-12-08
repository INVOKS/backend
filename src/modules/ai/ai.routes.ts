import { Router } from "express";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { validateBody } from "../../middlewares/validate.middleware.js";
import { aiChatSchema } from "./ai.validator.js";
import * as aiController from "./ai.controller.js";

const router = Router();

// Endpoint rekomendasi ruangan via AI
router.post(
  "/chat",
  authenticate,
  validateBody(aiChatSchema),
  aiController.chat
);

export default router;
