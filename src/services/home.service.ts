import { and, eq, gte, ne, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { roomBookings } from "../db/schema/room-bookings.js";
import { itemBorrowings } from "../db/schema/item-borrowings.js";
import { itemBorrowingUnits } from "../db/schema/item-borrowing-units.js";
import { itemUnits } from "../db/schema/item-units.js";
import { getTodayJakartaDateString } from "../utils/datetime.js";
import { getRooms } from "./room.service.js";
import { getItems } from "./item.service.js";

function getNinetyDaysAgoJakartaUtc(): Date {
  const today = getTodayJakartaDateString();
  const parts = today.split("-").map(Number);
  const y = parts[0] ?? 2026;
  const m = parts[1] ?? 1;
  const d = parts[2] ?? 1;
  return new Date(Date.UTC(y, m - 1, d - 90, -7, 0, 0, 0));
}

export async function getHomeFavorites(limit: number = 3) {
  const cutoffUtc = getNinetyDaysAgoJakartaUtc();

  const [activeRooms, activeItems, roomCountsRows, itemCountsRows] =
    await Promise.all([
      getRooms({ onlyActive: true }),
      getItems({ onlyActive: true }),
      db
        .select({
          roomId: roomBookings.roomId,
          bookingCount: sql<number>`count(*)`,
        })
        .from(roomBookings)
        .where(
          and(
            eq(roomBookings.status, "booked"),
            gte(roomBookings.createdAt, cutoffUtc)
          )
        )
        .groupBy(roomBookings.roomId),
      db
        .select({
          itemId: itemUnits.itemId,
          borrowCount: sql<number>`count(distinct ${itemBorrowingUnits.itemBorrowingId})`,
        })
        .from(itemBorrowingUnits)
        .innerJoin(
          itemBorrowings,
          eq(itemBorrowingUnits.itemBorrowingId, itemBorrowings.id)
        )
        .innerJoin(itemUnits, eq(itemBorrowingUnits.itemUnitId, itemUnits.id))
        .where(
          and(
            ne(itemBorrowings.status, "cancelled"),
            gte(itemBorrowings.createdAt, cutoffUtc)
          )
        )
        .groupBy(itemUnits.itemId),
    ]);

  const roomCountMap = new Map<number, number>(
    roomCountsRows.map((r) => [r.roomId, Number(r.bookingCount ?? 0)])
  );
  const itemCountMap = new Map<number, number>(
    itemCountsRows.map((i) => [i.itemId, Number(i.borrowCount ?? 0)])
  );

  const rankedRooms = activeRooms
    .map((room) => ({
      ...room,
      bookingCount: roomCountMap.get(room.id) ?? 0,
    }))
    .sort((a, b) => {
      if (b.bookingCount !== a.bookingCount) {
        return b.bookingCount - a.bookingCount;
      }
      return a.name.localeCompare(b.name);
    })
    .slice(0, limit);

  const rankedItems = activeItems
    .map((item) => ({
      ...item,
      borrowCount: itemCountMap.get(item.id) ?? 0,
    }))
    .sort((a, b) => {
      if (b.borrowCount !== a.borrowCount) {
        return b.borrowCount - a.borrowCount;
      }
      return a.name.localeCompare(b.name);
    })
    .slice(0, limit);

  return {
    rooms: rankedRooms,
    items: rankedItems,
  };
}
