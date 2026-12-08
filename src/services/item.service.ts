import { eq, and, inArray, sql, like } from "drizzle-orm";
import { db } from "../db/index.js";
import { itemCategories, type ItemCategory } from "../db/schema/item-categories.js";
import { items, type Item } from "../db/schema/items.js";
import { itemUnits, type ItemUnit } from "../db/schema/item-units.js";
import { itemBorrowingUnits } from "../db/schema/item-borrowing-units.js";
import { AppError } from "../utils/app-error.js";
import { escapeLikePattern } from "../utils/like.js";
import { uploadImage, deleteImage } from "./storage.service.js";
import { recordAuditLog } from "./audit-log.service.js";
import { getBorrowedNowCountsByItemIds } from "./item-borrowing.service.js";
import type {
  CreateItemInput,
  UpdateItemInput,
  AddUnitsInput,
  UpdateUnitInput,
  ItemFilterInput,
  UnitItemInput,
} from "../validators/item.validator.js";

const itemPublicColumns = {
  id: items.id,
  categoryId: items.categoryId,
  name: items.name,
  imageUrl: items.imageUrl,
  imagePublicId: items.imagePublicId,
  isActive: items.isActive,
  createdAt: items.createdAt,
  updatedAt: items.updatedAt,
};

export async function getItemCategories(): Promise<ItemCategory[]> {
  return await db
    .select()
    .from(itemCategories)
    .orderBy(itemCategories.name);
}

export interface ItemFilterOptions {
  categoryId?: number | undefined;
  q?: string | undefined;
  onlyActive?: boolean | undefined;
}

export async function getItems(options: ItemFilterOptions = {}) {
  const { categoryId, q, onlyActive = true } = options;
  const conditions = [];

  if (onlyActive) {
    conditions.push(eq(items.isActive, true));
  }

  if (categoryId !== undefined) {
    conditions.push(eq(items.categoryId, categoryId));
  }

  if (q !== undefined && q.trim() !== "") {
    conditions.push(like(items.name, `%${escapeLikePattern(q.trim())}%`));
  }

  const itemList = await db
    .select(itemPublicColumns)
    .from(items)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(items.name);

  if (itemList.length === 0) {
    return [];
  }

  const categoryIds = [...new Set(itemList.map((i) => i.categoryId))];
  const itemIds = itemList.map((i) => i.id);

  // Ambil data kategori terkait, unit, dan ringkasan sedang dipinjam saat ini secara paralel
  const [categoryList, allUnits, borrowedNowMap] = await Promise.all([
    db
      .select()
      .from(itemCategories)
      .where(inArray(itemCategories.id, categoryIds)),
    db
      .select({
        itemId: itemUnits.itemId,
        isActive: itemUnits.isActive,
        condition: itemUnits.condition,
      })
      .from(itemUnits)
      .where(inArray(itemUnits.itemId, itemIds)),
    getBorrowedNowCountsByItemIds(itemIds),
  ]);

  const categoryMap = new Map(categoryList.map((c) => [c.id, c]));

  const totalUnitsMap = new Map<number, number>();
  const availableUnitsMap = new Map<number, number>();

  for (const unit of allUnits) {
    if (unit.isActive) {
      totalUnitsMap.set(unit.itemId, (totalUnitsMap.get(unit.itemId) || 0) + 1);
      if (unit.condition === "good") {
        availableUnitsMap.set(
          unit.itemId,
          (availableUnitsMap.get(unit.itemId) || 0) + 1
        );
      }
    }
  }

  return itemList.map((item) => {
    const totalUnits = totalUnitsMap.get(item.id) || 0;
    const availableUnits = availableUnitsMap.get(item.id) || 0;
    const borrowedCounts = borrowedNowMap.get(item.id);
    const borrowedNowUnits = borrowedCounts?.borrowedNowUnits ?? 0;
    const availableNowUnits = Math.max(
      0,
      availableUnits - (borrowedCounts?.borrowedGoodNowUnits ?? 0)
    );

    return {
      ...item,
      category: categoryMap.get(item.categoryId) ?? null,
      totalUnits,
      availableUnits,
      borrowedNowUnits,
      availableNowUnits,
    };
  });
}

export async function getItemById(id: number, isAdmin: boolean = false) {
  const conditions = [eq(items.id, id)];

  if (!isAdmin) {
    conditions.push(eq(items.isActive, true));
  }

  const [item] = await db
    .select(itemPublicColumns)
    .from(items)
    .where(and(...conditions))
    .limit(1);

  if (!item) {
    throw new AppError(404, "Barang tidak ditemukan atau tidak aktif");
  }

  const [categoryRows, allUnits, borrowedNowMap] = await Promise.all([
    db
      .select()
      .from(itemCategories)
      .where(eq(itemCategories.id, item.categoryId))
      .limit(1),
    db
      .select()
      .from(itemUnits)
      .where(eq(itemUnits.itemId, item.id))
      .orderBy(itemUnits.inventoryCode),
    getBorrowedNowCountsByItemIds([item.id]),
  ]);

  const category = categoryRows[0];

  const totalUnits = allUnits.filter((u) => u.isActive).length;
  const availableUnits = allUnits.filter(
    (u) => u.isActive && u.condition === "good"
  ).length;
  const borrowedCounts = borrowedNowMap.get(item.id);
  const borrowedNowUnits = borrowedCounts?.borrowedNowUnits ?? 0;
  const availableNowUnits = Math.max(
    0,
    availableUnits - (borrowedCounts?.borrowedGoodNowUnits ?? 0)
  );

  // Filter unit yang ditampilkan: user biasa hanya melihat unit aktif dengan condition 'good'
  const units = isAdmin
    ? allUnits
    : allUnits.filter((u) => u.isActive && u.condition === "good");

  return {
    ...item,
    category: category ?? null,
    totalUnits,
    availableUnits,
    borrowedNowUnits,
    availableNowUnits,
    units,
  };
}

export async function createItem(
  input: CreateItemInput,
  file: Express.Multer.File
) {
  const tStart = performance.now();

  // 1. Verifikasi kategori & cek bentrok kode inventaris secara paralel sebelum upload
  const lowerCodes = input.units.map((u: UnitItemInput) => u.inventoryCode.trim().toLowerCase());
  const [categoryRows, existingUnits] = await Promise.all([
    db
      .select({ id: itemCategories.id })
      .from(itemCategories)
      .where(eq(itemCategories.id, input.categoryId))
      .limit(1),
    db
      .select({ inventoryCode: itemUnits.inventoryCode })
      .from(itemUnits)
      .where(inArray(sql`LOWER(${itemUnits.inventoryCode})`, lowerCodes)),
  ]);
  const validateMs = Math.round(performance.now() - tStart);

  if (!categoryRows[0]) {
    throw new AppError(404, "Kategori barang tidak ditemukan");
  }

  if (existingUnits.length > 0) {
    const conflicts = existingUnits.map((u) => u.inventoryCode);
    throw new AppError(
      409,
      `Kode inventaris sudah digunakan: ${conflicts.join(", ")}`
    );
  }

  // 2. Upload foto ke Cloudinary di folder 'invoks/items'
  const tUploadStart = performance.now();
  const { url: imageUrl, publicId: imagePublicId } = await uploadImage(
    file.buffer,
    file.mimetype,
    "invoks/items"
  );
  const uploadMs = Math.round(performance.now() - tUploadStart);

  const tDbStart = performance.now();
  let newItemId: number;
  try {
    await db.transaction(async (tx) => {
      const [insertedItem] = await tx
        .insert(items)
        .values({
          categoryId: input.categoryId,
          name: input.name,
          imageUrl,
          imagePublicId,
          isActive: true,
        })
        .$returningId();

      if (!insertedItem?.id) {
        throw new AppError(500, "Gagal menambahkan barang baru");
      }

      newItemId = insertedItem.id;

      await tx.insert(itemUnits).values(
        input.units.map((u: UnitItemInput) => ({
          itemId: newItemId,
          inventoryCode: u.inventoryCode.trim(),
          condition: u.condition || "good",
          isActive: true,
          notes: u.notes,
        }))
      );
    });
  } catch (err: any) {
    // Hapus foto jika transaksi insert DB gagal
    await deleteImage(imagePublicId);
    if (err?.code === "ER_DUP_ENTRY") {
      throw new AppError(409, "Kode inventaris sudah digunakan");
    }
    throw err;
  }

  // 3. Pembacaan respons dilakukan DI LUAR blok transaksi
  const result = await getItemById(newItemId!, true);
  const dbMs = Math.round(performance.now() - tDbStart);
  console.info(
    `[Item] createItem timing validate=${validateMs}ms upload=${uploadMs}ms db=${dbMs}ms total=${Math.round(performance.now() - tStart)}ms`
  );
  return result;
}

export async function updateItem(
  id: number,
  input: UpdateItemInput,
  file?: Express.Multer.File,
  adminUserId?: number
) {
  const tStart = performance.now();

  const [currentItem] = await db
    .select({
      id: items.id,
      name: items.name,
      categoryId: items.categoryId,
      imagePublicId: items.imagePublicId,
    })
    .from(items)
    .where(eq(items.id, id))
    .limit(1);

  if (!currentItem) {
    throw new AppError(404, "Barang tidak ditemukan atau tidak aktif");
  }

  const hasItemFields =
    input.categoryId !== undefined ||
    input.name !== undefined ||
    file !== undefined;

  if (!hasItemFields) {
    throw new AppError(400, "Tidak ada data yang diubah");
  }

  if (input.categoryId !== undefined) {
    const [category] = await db
      .select({ id: itemCategories.id })
      .from(itemCategories)
      .where(eq(itemCategories.id, input.categoryId))
      .limit(1);

    if (!category) {
      throw new AppError(404, "Kategori barang tidak ditemukan");
    }
  }
  const validateMs = Math.round(performance.now() - tStart);

  let newImageUrl: string | undefined;
  let newImagePublicId: string | undefined;

  const tUploadStart = performance.now();
  if (file) {
    const result = await uploadImage(file.buffer, file.mimetype, "invoks/items");
    newImageUrl = result.url;
    newImagePublicId = result.publicId;
  }
  const uploadMs = file ? Math.round(performance.now() - tUploadStart) : 0;

  const tDbStart = performance.now();
  const updateData: Record<string, unknown> = {};
  if (input.categoryId !== undefined) updateData.categoryId = input.categoryId;
  if (input.name !== undefined) updateData.name = input.name;
  if (newImageUrl !== undefined) updateData.imageUrl = newImageUrl;
  if (newImagePublicId !== undefined) updateData.imagePublicId = newImagePublicId;

  if (Object.keys(updateData).length > 0) {
    try {
      await db
        .update(items)
        .set(updateData)
        .where(eq(items.id, id));
    } catch (err) {
      if (newImagePublicId) {
        await deleteImage(newImagePublicId);
      }
      throw err;
    }
  }

  // Hapus foto lama dari Cloudinary di background SETELAH DB update berhasil
  if (
    newImagePublicId &&
    currentItem.imagePublicId &&
    currentItem.imagePublicId !== newImagePublicId
  ) {
    void deleteImage(currentItem.imagePublicId);
  }

  const updatedItem = await getItemById(id, true);
  const dbMs = Math.round(performance.now() - tDbStart);
  console.info(
    `[Item] updateItem timing validate=${validateMs}ms upload=${uploadMs}ms db=${dbMs}ms total=${Math.round(performance.now() - tStart)}ms`
  );

  void recordAuditLog({
    actorUserId: adminUserId ?? null,
    action: "UPDATE",
    entityType: "item",
    entityId: String(id),
    beforeData: { name: currentItem.name, categoryId: currentItem.categoryId },
    afterData: { name: updatedItem.name, categoryId: updatedItem.categoryId },
  });

  return updatedItem;
}

export async function setItemActiveStatus(
  id: number,
  isActive: boolean,
  adminUserId?: number
) {
  const before = await getItemById(id, true);
  await db.update(items).set({ isActive }).where(eq(items.id, id));
  const after = await getItemById(id, true);

  void recordAuditLog({
    actorUserId: adminUserId ?? null,
    action: isActive ? "UNARCHIVE" : "ARCHIVE",
    entityType: "item",
    entityId: String(id),
    beforeData: { isActive: before.isActive },
    afterData: { isActive: after.isActive },
  });

  return after;
}

export async function deleteItem(id: number, adminUserId?: number) {
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError(400, "ID barang tidak valid");
  }

  const currentItem = await getItemById(id, true);

  await db.transaction(async (tx) => {
    const unitRows = await tx
      .select({ id: itemUnits.id })
      .from(itemUnits)
      .where(eq(itemUnits.itemId, id));

    const unitIds = unitRows.map((u) => u.id);

    if (unitIds.length > 0) {
      const [usedInBorrowing] = await tx
        .select({ id: itemBorrowingUnits.id })
        .from(itemBorrowingUnits)
        .where(inArray(itemBorrowingUnits.itemUnitId, unitIds))
        .limit(1);

      if (usedInBorrowing) {
        throw new AppError(
          409,
          "Barang tidak dapat dihapus permanen karena memiliki riwayat peminjaman. Gunakan fitur arsipkan sebagai gantinya."
        );
      }

      await tx.delete(itemUnits).where(eq(itemUnits.itemId, id));
    }

    await tx.delete(items).where(eq(items.id, id));
  });

  // Hapus foto lama dari Cloudinary SETELAH transaksi DB berhasil
  if (currentItem.imagePublicId) {
    await deleteImage(currentItem.imagePublicId);
  }

  void recordAuditLog({
    actorUserId: adminUserId ?? null,
    action: "DELETE",
    entityType: "item",
    entityId: String(id),
    beforeData: {
      name: currentItem.name,
      categoryId: currentItem.categoryId,
      unitCount: currentItem.units.length,
    },
    afterData: null,
  });

  return {
    id: currentItem.id,
    name: currentItem.name,
    deletedUnitsCount: currentItem.units.length,
  };
}

export async function addUnitsToItem(itemId: number, input: AddUnitsInput) {
  const item = await getItemById(itemId, true);

  if (!item.isActive) {
    throw new AppError(400, "Barang sedang diarsip, aktifkan dulu sebelum menambah unit");
  }

  const lowerCodes = input.units.map((u: UnitItemInput) => u.inventoryCode.trim().toLowerCase());
  const existingUnits = await db
    .select({ inventoryCode: itemUnits.inventoryCode })
    .from(itemUnits)
    .where(inArray(sql`LOWER(${itemUnits.inventoryCode})`, lowerCodes));

  if (existingUnits.length > 0) {
    const conflicts = existingUnits.map((u) => u.inventoryCode);
    throw new AppError(
      409,
      `Kode inventaris sudah digunakan: ${conflicts.join(", ")}`
    );
  }

  try {
    await db.transaction(async (tx) => {
      await tx.insert(itemUnits).values(
        input.units.map((u: UnitItemInput) => ({
          itemId,
          inventoryCode: u.inventoryCode.trim(),
          condition: u.condition || "good",
          isActive: true,
          notes: u.notes,
        }))
      );
    });
  } catch (err: any) {
    if (err?.code === "ER_DUP_ENTRY") {
      throw new AppError(409, "Kode inventaris sudah digunakan");
    }
    throw err;
  }

  return await getItemById(itemId, true);
}

export async function updateItemUnit(unitId: number, input: UpdateUnitInput) {
  const [unit] = await db
    .select()
    .from(itemUnits)
    .where(eq(itemUnits.id, unitId))
    .limit(1);

  if (!unit) {
    throw new AppError(404, "Unit barang tidak ditemukan");
  }

  const hasFields =
    input.condition !== undefined ||
    input.isActive !== undefined ||
    input.notes !== undefined;

  if (!hasFields) {
    throw new AppError(400, "Tidak ada data yang diubah");
  }

  await db
    .update(itemUnits)
    .set({
      ...(input.condition !== undefined ? { condition: input.condition } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    })
    .where(eq(itemUnits.id, unitId));

  const [updated] = await db
    .select()
    .from(itemUnits)
    .where(eq(itemUnits.id, unitId))
    .limit(1);

  return updated!;
}
