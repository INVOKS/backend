import type { Request, Response } from "express";
import * as roomService from "../services/room.service.js";
import { AppError } from "../utils/app-error.js";
import {
  createRoomSchema,
  updateRoomSchema,
  setRoomFacilitiesSchema,
  roomFilterSchema,
} from "../validators/room.validator.js";
import { sendSuccess } from "../utils/response.js";

export async function list(req: Request, res: Response): Promise<void> {
  const isAdmin = req.user?.role === "admin";
  const filter = roomFilterSchema.parse(req.query);
  const includeInactive = filter.includeInactive === "true";
  const onlyActive = !(isAdmin && includeInactive);

  const buildingId = filter.buildingId ?? filter.building_id;

  const data = await roomService.getRooms({
    buildingId,
    floor: filter.floor,
    q: filter.q,
    onlyActive,
  });

  sendSuccess(res, {
    message: "Daftar ruangan berhasil diambil",
    data,
  });
}

export async function detail(req: Request, res: Response): Promise<void> {
  const id = Number(req.params.id);
  const isAdmin = req.user?.role === "admin";
  const data = await roomService.getRoomById(id, !isAdmin);

  sendSuccess(res, {
    message: "Detail ruangan berhasil diambil",
    data,
  });
}

export async function create(req: Request, res: Response): Promise<void> {
  if (!req.file) {
    throw new AppError(400, "Foto utama ruangan wajib diunggah");
  }

  const validated = createRoomSchema.parse(req.body);
  // Upload dan DB insert dikelola sepenuhnya di service (termasuk cleanup jika gagal)
  const data = await roomService.createRoom(validated, req.file);

  sendSuccess(res, {
    statusCode: 201,
    message: "Ruangan berhasil ditambahkan",
    data,
  });
}

export async function update(req: Request, res: Response): Promise<void> {
  const id = Number(req.params.id);
  const validated = updateRoomSchema.parse(req.body);
  // Upload dan DB update dikelola sepenuhnya di service (termasuk cleanup jika gagal)
  const data = await roomService.updateRoom(id, validated, req.file, req.user?.id);

  sendSuccess(res, {
    message: "Data ruangan berhasil diperbarui",
    data,
  });
}

export async function archive(req: Request, res: Response): Promise<void> {
  const id = Number(req.params.id);
  const data = await roomService.setRoomActiveStatus(id, false, req.user?.id);

  sendSuccess(res, {
    message: "Ruangan berhasil diarsipkan",
    data,
  });
}

export async function unarchive(req: Request, res: Response): Promise<void> {
  const id = Number(req.params.id);
  const data = await roomService.setRoomActiveStatus(id, true, req.user?.id);

  sendSuccess(res, {
    message: "Ruangan berhasil diaktifkan kembali",
    data,
  });
}

export async function remove(req: Request, res: Response): Promise<void> {
  const id = Number(req.params.id);
  const data = await roomService.deleteRoom(id, req.user?.id);

  sendSuccess(res, {
    message: "Ruangan berhasil dihapus permanen",
    data,
  });
}

export async function setFacilities(req: Request, res: Response): Promise<void> {
  const id = Number(req.params.id);
  const validated = setRoomFacilitiesSchema.parse(req.body);

  const data = await roomService.setRoomFacilities(id, validated);

  sendSuccess(res, {
    message: "Fasilitas ruangan berhasil diperbarui",
    data,
  });
}
