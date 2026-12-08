import { eq, and, ne, gte, inArray } from "drizzle-orm";
import { db } from "../../db/index.js";
import { rooms } from "../../db/schema/rooms.js";
import { buildings } from "../../db/schema/buildings.js";
import { facilities } from "../../db/schema/facilities.js";
import { roomFacilities } from "../../db/schema/room-facilities.js";
import { roomBookings } from "../../db/schema/room-bookings.js";
import { roomBookingSlots } from "../../db/schema/room-booking-slots.js";

export interface RoomCandidate {
  roomId: number;
  roomCode: string;
  name: string;
  floor: string;
  buildingName: string;
  capacityMin: number;
  capacityMax: number;
  imageUrl: string | null;
  facilities: string[];
}

export interface RequestedSlot {
  startAt: string; // "YYYY-MM-DD HH:mm:ss"
  endAt: string;   // "YYYY-MM-DD HH:mm:ss"
}

/**
 * Mencari kandidat ruangan yang memenuhi kriteria:
 * 1. rooms.is_active = true
 * 2. buildings.is_active = true
 * 3. rooms.status != 'maintenance'
 * 4. rooms.capacity_max >= participantCount
 * 5. Bebas bentrok pada seluruh rentang slot waktu yang diminta
 *    (terhadap room_booking_slots milik booking berstatus 'booked')
 * 
 * Fasilitas diambil lewat query terpisah tanpa memakai Drizzle with:
 */
export async function findRoomCandidates(
  participantCount: number,
  reqSlots: RequestedSlot[]
): Promise<RoomCandidate[]> {
  // 1. Ambil seluruh ruangan aktif di gedung aktif dengan kapasitas memadai
  const candidateRooms = await db
    .select({
      roomId: rooms.id,
      roomCode: rooms.roomCode,
      name: rooms.name,
      floor: rooms.floor,
      buildingName: buildings.name,
      capacityMin: rooms.capacityMin,
      capacityMax: rooms.capacityMax,
      imageUrl: rooms.imageUrl,
    })
    .from(rooms)
    .innerJoin(buildings, eq(rooms.buildingId, buildings.id))
    .where(
      and(
        eq(rooms.isActive, true),
        eq(buildings.isActive, true),
        ne(rooms.status, "maintenance"),
        gte(rooms.capacityMax, participantCount)
      )
    );

  if (candidateRooms.length === 0) {
    return [];
  }

  const candidateRoomIds = candidateRooms.map((r) => r.roomId);

  // 2. Ambil seluruh slot terisi (status 'booked') pada ruangan-ruangan kandidat
  const bookedSlots = await db
    .select({
      roomId: roomBookingSlots.roomId,
      startAt: roomBookingSlots.startAt,
      endAt: roomBookingSlots.endAt,
    })
    .from(roomBookingSlots)
    .innerJoin(
      roomBookings,
      eq(roomBookingSlots.roomBookingId, roomBookings.id)
    )
    .where(
      and(
        inArray(roomBookingSlots.roomId, candidateRoomIds),
        eq(roomBookings.status, "booked")
      )
    );

  // 3. Saring ruangan yang bentrok (interval [start_at, end_at) overlap: ex.startAt < req.endAt && ex.endAt > req.startAt)
  const conflictingRoomIds = new Set<number>();
  for (const booked of bookedSlots) {
    for (const reqSlot of reqSlots) {
      if (booked.startAt < reqSlot.endAt && booked.endAt > reqSlot.startAt) {
        conflictingRoomIds.add(booked.roomId);
        break;
      }
    }
  }

  const availableRooms = candidateRooms.filter(
    (r) => !conflictingRoomIds.has(r.roomId)
  );

  if (availableRooms.length === 0) {
    return [];
  }

  // 4. Ambil fasilitas untuk ruangan-ruangan yang tersedia (query terpisah)
  const availableRoomIds = availableRooms.map((r) => r.roomId);
  const roomFacs = await db
    .select({
      roomId: roomFacilities.roomId,
      facilityName: facilities.name,
    })
    .from(roomFacilities)
    .innerJoin(facilities, eq(roomFacilities.facilityId, facilities.id))
    .where(inArray(roomFacilities.roomId, availableRoomIds));

  const facilitiesByRoom = new Map<number, string[]>();
  for (const rf of roomFacs) {
    const list = facilitiesByRoom.get(rf.roomId) || [];
    list.push(rf.facilityName);
    facilitiesByRoom.set(rf.roomId, list);
  }

  return availableRooms.map((r) => ({
    ...r,
    facilities: facilitiesByRoom.get(r.roomId) || [],
  }));
}
