import type { RoomCandidate } from "./find-room-candidates.js";

export const WEIGHTS = {
  UTILIZATION_MAX_SCORE: 60,
  IDEAL_UTILIZATION: 0.5,
  FACILITY_MATCH_SCORE: 15,
  SIDANG_MATCH_SCORE: 60,
} as const;

export interface ScoredRoom extends RoomCandidate {
  score: number;
  reasons: string[];
  note: string;
}

/**
 * Menghitung skor ruangan secara deterministik (fungsi murni tanpa DB/AI).
 * 
 * Aturan Skor:
 * 1. Dasar skor = tingkat keterisian = participantCount / capacityMax (skor = 60 * keterisian).
 * 2. Keterisian >= 0.5 & participantCount >= capacityMin:
 *    - reason: "Ideal untuk N peserta"
 *    - note: "Pilihan efisien, tanpa ruang berlebih."
 *    Selain itu:
 *    - reason: "Muat untuk N peserta (maks. X orang)"
 *    - note: "Alternatif untuk kegiatan yang membutuhkan area lebih luas."
 * 3. Fasilitas yang diminta (opsional/mode teks):
 *    - +15 per fasilitas yang cocok
 *    - jika ada fasilitas yang tidak tersedia, tambahkan reason: "Tidak ada: <daftar>"
 * 4. activityType:
 *    - Jika "sidang" dan nama/roomCode mengandung kata "sidang" -> +60, reason "Ruangan khusus sidang"
 *    - Jika "sidang" tapi bukan ruangan sidang -> note: "Bukan ruangan khusus sidang."
 *    - Untuk seminar/kuliah/rapat: tidak ada bonus dan tidak ada reason tambahan.
 */
export function scoreRoom(
  room: RoomCandidate,
  participantCount: number,
  activityType?: string,
  requestedFacilities: string[] = []
): ScoredRoom {
  const reasons: string[] = [];
  let note = "";

  // 1. Hitung tingkat keterisian
  const utilization = participantCount / room.capacityMax;
  let score = WEIGHTS.UTILIZATION_MAX_SCORE * utilization;

  // 2. Evaluasi efisiensi kapasitas
  if (
    utilization >= WEIGHTS.IDEAL_UTILIZATION &&
    participantCount >= room.capacityMin
  ) {
    reasons.push(`Ideal untuk ${participantCount} peserta`);
    note = "Pilihan efisien, tanpa ruang berlebih.";
  } else {
    reasons.push(
      `Muat untuk ${participantCount} peserta (maks. ${room.capacityMax} orang)`
    );
    note = "Alternatif untuk kegiatan yang membutuhkan area lebih luas.";
  }

  // 3. Evaluasi fasilitas yang diminta
  if (requestedFacilities.length > 0) {
    const availableLower = room.facilities.map((f) => f.toLowerCase());
    const missingFacs: string[] = [];

    for (const reqFac of requestedFacilities) {
      if (availableLower.includes(reqFac.toLowerCase())) {
        score += WEIGHTS.FACILITY_MATCH_SCORE;
      } else {
        missingFacs.push(reqFac);
      }
    }

    if (missingFacs.length > 0) {
      reasons.push(`Tidak ada: ${missingFacs.join(", ")}`);
    }
  }

  // 4. Evaluasi activityType khusus sidang
  if (activityType === "sidang") {
    const isSidang =
      room.name.toLowerCase().includes("sidang") ||
      room.roomCode.toLowerCase().includes("sidang");

    if (isSidang) {
      score += WEIGHTS.SIDANG_MATCH_SCORE;
      reasons.push("Ruangan khusus sidang");
    } else {
      note = "Bukan ruangan khusus sidang.";
    }
  }

  return {
    ...room,
    score,
    reasons,
    note,
  };
}

/**
 * Mengurutkan hasil skor secara deterministik:
 * 1. Skor tertinggi (descending)
 * 2. Kapasitas maksimal terkecil (ascending)
 * 3. ID ruangan terkecil (ascending)
 */
export function sortScoredRooms(rooms: ScoredRoom[]): ScoredRoom[] {
  return [...rooms].sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (a.capacityMax !== b.capacityMax) {
      return a.capacityMax - b.capacityMax;
    }
    return a.roomId - b.roomId;
  });
}
