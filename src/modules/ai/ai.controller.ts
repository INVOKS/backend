import type { Request, Response } from "express";
import * as aiService from "./ai.service.js";
import { AppError } from "../../utils/app-error.js";
import { sendSuccess } from "../../utils/response.js";
import type { AIChatInput } from "./ai.validator.js";

export async function chat(req: Request, res: Response): Promise<void> {
  if (!req.user?.id) {
    throw new AppError(401, "Pengguna belum terautentikasi");
  }

  const result = await aiService.processChat(
    req.user.id,
    req.body as AIChatInput
  );

  sendSuccess(res, {
    ...(result.status === "ok"
      ? { message: "Rekomendasi ruangan berhasil ditemukan" }
      : {}),
    data: result,
  });
}
