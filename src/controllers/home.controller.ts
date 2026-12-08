import type { Request, Response } from "express";
import * as homeService from "../services/home.service.js";
import { homeFavoritesQuerySchema } from "../validators/home.validator.js";
import { sendSuccess } from "../utils/response.js";

export async function favorites(req: Request, res: Response): Promise<void> {
  const { limit } = homeFavoritesQuerySchema.parse(req.query);
  const data = await homeService.getHomeFavorites(limit);

  sendSuccess(res, {
    message: "Daftar favorit beranda berhasil diambil",
    data,
  });
}
