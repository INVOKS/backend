import { and, count, eq, gte, lt } from "drizzle-orm";
import { db } from "../../db/index.js";
import { aiUsageLogs } from "../../db/schema/ai-usage-logs.js";
import { systemSettings } from "../../db/schema/system-settings.js";
import { safeParseJson } from "../../services/audit-log.service.js";
import { AppError } from "../../utils/app-error.js";
import {
  formatInputSlotToDbString,
  addOneHourJakarta,
  isSlotPast,
  getTodayJakartaDateString,
  getTodayJakartaUtcRange,
  isValidDateString,
  getMonthDifferenceFromNowJakarta,
} from "../../utils/datetime.js";
import type {
  AIChatInput,
  FormModeInput,
  TextModeInput,
} from "./ai.validator.js";
import { findRoomCandidates } from "./find-room-candidates.js";
import { scoreRoom, sortScoredRooms, type ScoredRoom } from "./score-room.js";
import { explainRooms, type RoomExplanationResult } from "./explain.js";
import {
  detectDirectIntent,
  getAvailableFacilityNames,
  parseUserTextHeuristic,
  parseUserTextRequest,
  tryParseUserTextFast,
  type ParsedRequest,
} from "./parse-request.js";

export const MAX_RECOMMENDATIONS = 2;
const DEFAULT_MAX_ADVANCE_MONTHS = 12;
const DEFAULT_AI_MAX_REQUESTS_PER_DAY = 30;

export interface RecommendationItem {
  rank: number;
  label: "Paling sesuai" | "Alternatif";
  roomId: number;
  roomCode: string;
  name: string;
  floor: string;
  buildingName: string;
  capacityMin: number;
  capacityMax: number;
  imageUrl: string | null;
  facilities: string[];
  reasons: string[];
  note: string;
  explanation: string;
  explanationSource: "ai" | "template";
  availabilityStatus: "available";
}

export interface UnderstoodParameters {
  participantCount: number;
  date: string;
  startTime: string;
  endTime: string;
  activityType: "seminar" | "kuliah" | "rapat" | "sidang" | null;
  facilities: string[];
}

export interface DraftState {
  participantCount: number | null;
  date: string | null;
  startTime: string | null;
  endTime: string | null;
  activityType: "seminar" | "kuliah" | "rapat" | "sidang" | null;
  facilities: string[];
}

export type AIChatResponseData =
  | {
      status: "ok";
      slots: string[];
      recommendations: RecommendationItem[];
      understood?: UnderstoodParameters;
    }
  | {
      status: "no_match";
      message: string;
      understood?: UnderstoodParameters;
      draft?: DraftState;
    }
  | {
      status: "need_more_info";
      missing: string[];
      message: string;
      draft: DraftState;
    }
  | {
      status: "ai_unavailable";
      message: string;
    };

/**
 * Membaca nilai booking_limits.maxAdvanceMonths dari system_settings.
 */
async function getMaxAdvanceMonths(): Promise<number> {
  try {
    const rows = await db
      .select({ settingValue: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, "booking_limits"))
      .limit(1);

    const parsed = safeParseJson(rows[0]?.settingValue);
    const val = Number(parsed?.maxAdvanceMonths);
    if (Number.isInteger(val) && val > 0) {
      return val;
    }
  } catch {
    // Fallback ke default jika query gagal
  }
  return DEFAULT_MAX_ADVANCE_MONTHS;
}

/**
 * Membaca nilai ai_policy.maxRequestsPerDay dari system_settings.
 */
async function getMaxAiRequestsPerDay(): Promise<number> {
  try {
    const rows = await db
      .select({ settingValue: systemSettings.settingValue })
      .from(systemSettings)
      .where(eq(systemSettings.settingKey, "ai_policy"))
      .limit(1);

    const parsed = safeParseJson(rows[0]?.settingValue);
    const val = Number(parsed?.maxRequestsPerDay);
    if (Number.isInteger(val) && val > 0) {
      return val;
    }
  } catch {
    // Fallback ke default jika query gagal
  }
  return DEFAULT_AI_MAX_REQUESTS_PER_DAY;
}

/**
 * Memeriksa apakah pengguna telah mencapai batas pemakaian AI hari ini (hari kalender Asia/Jakarta).
 */
async function isAiDailyLimitExceeded(userId: number): Promise<boolean> {
  const maxRequestsPerDay = await getMaxAiRequestsPerDay();
  const { startUtc, endUtc } = getTodayJakartaUtcRange();

  const [res] = await db
    .select({ total: count() })
    .from(aiUsageLogs)
    .where(
      and(
        eq(aiUsageLogs.userId, userId),
        gte(aiUsageLogs.createdAt, startUtc),
        lt(aiUsageLogs.createdAt, endUtc)
      )
    );

  return Number(res?.total ?? 0) >= maxRequestsPerDay;
}

/**
 * Mencatat pemakaian Gemini secara fail-safe (kegagalan insert tidak menggagalkan request).
 */
async function recordAiUsageLog(params: {
  userId: number;
  mode: "form" | "text";
  status: "ok" | "no_match" | "need_more_info" | "ai_unavailable";
}): Promise<void> {
  try {
    await db.insert(aiUsageLogs).values({
      userId: params.userId,
      mode: params.mode,
      status: params.status,
    });
  } catch (err) {
    console.error(
      `[AI] Gagal mencatat ai_usage_logs: ${err instanceof Error ? err.message : "Unknown error"}`
    );
  }
}

/**
 * Menyusun daftar rekomendasi akhir dari kandidat teratas dan hasil penjelasan (AI/template).
 */
function buildRecommendationItems(
  topCandidates: ScoredRoom[],
  explanations: Map<number, RoomExplanationResult> | null
): RecommendationItem[] {
  return topCandidates.map((item, index) => {
    const expResult = explanations?.get(item.roomId);
    const fallbackText = item.reasons.join(". ");
    const formattedFallback = fallbackText.endsWith(".")
      ? fallbackText
      : `${fallbackText}.`;

    return {
      rank: index + 1,
      label: index === 0 ? "Paling sesuai" : "Alternatif",
      roomId: item.roomId,
      roomCode: item.roomCode,
      name: item.name,
      floor: item.floor,
      buildingName: item.buildingName,
      capacityMin: item.capacityMin,
      capacityMax: item.capacityMax,
      imageUrl: item.imageUrl,
      facilities: item.facilities,
      reasons: item.reasons,
      note: item.note,
      explanation: expResult?.explanation || formattedFallback,
      explanationSource: expResult?.explanationSource || "template",
      availabilityStatus: "available",
    };
  });
}

/**
 * Memproses permintaan rekomendasi ruangan via chat AI.
 * Mendukung mode 'form' dan mode 'text' bebas dengan draft percakapan.
 */
export async function processChat(
  userId: number,
  input: AIChatInput
): Promise<AIChatResponseData> {
  if (input.mode === "form") {
    return processFormChat(userId, input);
  }

  return processTextChat(userId, input);
}

/**
 * Alur mode formulir: input terstruktur langsung dari form UI
 */
async function processFormChat(
  userId: number,
  input: FormModeInput
): Promise<AIChatResponseData> {
  const tStart = performance.now();
  const maxAdvanceMonths = await getMaxAdvanceMonths();
  if (getMonthDifferenceFromNowJakarta(input.date.slice(0, 7)) > maxAdvanceMonths) {
    throw new AppError(
      400,
      `Peminjaman hanya bisa dilakukan maksimal ${maxAdvanceMonths} bulan ke depan.`
    );
  }

  const startHour = parseInt(input.startTime.slice(0, 2), 10);
  const endHour = parseInt(input.endTime.slice(0, 2), 10);

  const slots: string[] = [];
  const reqSlots: Array<{ startAt: string; endAt: string }> = [];

  for (let h = startHour; h < endHour; h++) {
    const hourStr = String(h).padStart(2, "0");
    const isoSlot = `${input.date}T${hourStr}:00`;

    if (isSlotPast(isoSlot)) {
      throw new AppError(
        400,
        `Slot waktu '${isoSlot}' berada di masa lalu`
      );
    }

    slots.push(isoSlot);

    const startDb = formatInputSlotToDbString(isoSlot);
    const endDb = addOneHourJakarta(startDb);
    reqSlots.push({ startAt: startDb, endAt: endDb });
  }

  // 1. Cari kandidat ruangan kosong
  const tDbStart = performance.now();
  const candidates = await findRoomCandidates(
    input.participantCount,
    reqSlots
  );
  const dbMs = Math.round(performance.now() - tDbStart);

  if (candidates.length === 0) {
    console.info(
      `[AI] Timing mode=form status=no_match db=${dbMs}ms total=${Math.round(performance.now() - tStart)}ms`
    );
    return {
      status: "no_match",
      message: `Tidak ada ruangan kosong untuk ${input.participantCount} peserta pada ${input.date} pukul ${input.startTime}–${input.endTime}. Anda dapat mencoba menggeser jam/tanggal atau menyesuaikan jumlah peserta.`,
      understood: {
        participantCount: input.participantCount,
        date: input.date,
        startTime: input.startTime,
        endTime: input.endTime,
        activityType: input.activityType ?? null,
        facilities: [],
      },
    };
  }

  // 2. Beri skor secara deterministik
  const scoredRooms = candidates.map((room) =>
    scoreRoom(room, input.participantCount, input.activityType, [])
  );

  // 3. Urutkan berdasarkan skor desc, capacityMax asc, roomId asc
  const sorted = sortScoredRooms(scoredRooms);

  // 4. Ambil maksimal 2 rekomendasi teratas
  const topCandidates = sorted.slice(0, MAX_RECOMMENDATIONS);

  // 5. Cek batas pemakaian AI harian; jika terlampaui, lewati Gemini dan pakai template
  const limitExceeded = await isAiDailyLimitExceeded(userId);
  let explanations: Map<number, RoomExplanationResult> | null = null;

  const tExplainStart = performance.now();
  if (!limitExceeded) {
    const explainInputs = topCandidates.map((c) => ({
      roomId: c.roomId,
      name: c.name,
      reasons: c.reasons,
      note: c.note,
    }));

    explanations = await explainRooms(explainInputs);
    await recordAiUsageLog({ userId, mode: "form", status: "ok" });
  }
  const explainMs = Math.round(performance.now() - tExplainStart);

  // 6. Susun hasil rekomendasi lengkap
  const recommendations = buildRecommendationItems(topCandidates, explanations);
  console.info(
    `[AI] Timing mode=form status=ok db=${dbMs}ms explain=${explainMs}ms total=${Math.round(performance.now() - tStart)}ms`
  );

  return {
    status: "ok",
    slots,
    recommendations,
  };
}

/**
 * Alur mode teks bebas: cek batas harian, ekstraksi via Gemini, validasi, rekomendasi, lalu catat log
 */
async function processTextChat(
  userId: number,
  input: TextModeInput
): Promise<AIChatResponseData> {
  // Cek batas pemakaian AI harian sebelum memanggil Gemini
  const limitExceeded = await isAiDailyLimitExceeded(userId);
  if (limitExceeded) {
    throw new AppError(
      429,
      "Batas penggunaan asisten hari ini sudah tercapai. Silakan isi form untuk mencari ruangan."
    );
  }

  const result = await executeTextChatPipeline(input);

  await recordAiUsageLog({
    userId,
    mode: "text",
    status: result.status,
  });

  return result;
}

function createEmptyDraft(): DraftState {
  return {
    participantCount: null,
    date: null,
    startTime: null,
    endTime: null,
    activityType: null,
    facilities: [],
  };
}

function normalizeDraft(draft?: TextModeInput["draft"]): DraftState {
  return {
    participantCount: draft?.participantCount ?? null,
    date: draft?.date ?? null,
    startTime: draft?.startTime ?? null,
    endTime: draft?.endTime ?? null,
    activityType: draft?.activityType ?? null,
    facilities: draft?.facilities ?? [],
  };
}

function hasPartialDraft(draft?: TextModeInput["draft"]): boolean {
  if (!draft) return false;
  return (
    draft.participantCount != null ||
    draft.date != null ||
    draft.startTime != null ||
    draft.endTime != null ||
    draft.activityType != null ||
    (Array.isArray(draft.facilities) && draft.facilities.length > 0)
  );
}

function buildMissingFields(d: DraftState): string[] {
  const missing: string[] = [];
  if (!d.participantCount) missing.push("participantCount");
  if (!d.date) missing.push("date");
  if (!d.startTime) missing.push("startTime");
  if (!d.endTime) missing.push("endTime");
  return missing;
}

function buildOutOfScopeMessage(userText: string): string {
  const mentionsItems = /\b(?:barang|inventaris|alat|stok|pinjam\s+barang)\b/i.test(
    userText
  );
  if (mentionsItems) {
    return 'Saat ini INVOKS AI khusus membantu merekomendasikan ruangan yang tersedia, belum untuk rekomendasi atau peminjaman barang. Untuk kebutuhan barang, silakan gunakan menu Peminjaman Barang. Jika ingin mencari ruangan, sebutkan kebutuhan Anda (misalnya: "Rapat 20 orang besok jam 09:00-11:00").';
  }
  return 'Saat ini INVOKS AI khusus membantu mencarikan rekomendasi ruangan kampus yang tersedia. Jika Anda ingin mencari ruangan, sebutkan jumlah peserta, tanggal, dan jam yang diinginkan (misalnya: "Rapat 20 orang besok jam 09:00-11:00").';
}

async function executeTextChatPipeline(
  input: TextModeInput
): Promise<AIChatResponseData> {
  const tStart = performance.now();
  const today = getTodayJakartaDateString();
  const existingDraft = normalizeDraft(input.draft);

  // 0. Tangani sapaan, reset, atau pertanyaan luar cakupan secara langsung tanpa Gemini
  const directIntent = detectDirectIntent(input.text);
  if (directIntent === "reset") {
    const emptyDraft = createEmptyDraft();
    console.info(
      `[AI] Timing mode=text status=need_more_info parse=${Math.round(performance.now() - tStart)}ms(direct_reset) total=${Math.round(performance.now() - tStart)}ms`
    );
    return {
      status: "need_more_info",
      missing: buildMissingFields(emptyDraft),
      message:
        'Baik, kriteria pencarian sudah direset. Silakan ceritakan kebutuhan ruangan baru Anda (contoh: "Rapat 20 orang besok jam 09:00 sampai 11:00").',
      draft: emptyDraft,
    };
  }
  if (directIntent === "out_of_scope") {
    console.info(
      `[AI] Timing mode=text status=need_more_info parse=${Math.round(performance.now() - tStart)}ms(direct_out_of_scope) total=${Math.round(performance.now() - tStart)}ms`
    );
    return {
      status: "need_more_info",
      missing: buildMissingFields(existingDraft),
      message: buildOutOfScopeMessage(input.text),
      draft: existingDraft,
    };
  }
  if (directIntent === "greeting") {
    console.info(
      `[AI] Timing mode=text status=need_more_info parse=${Math.round(performance.now() - tStart)}ms(direct_greeting) total=${Math.round(performance.now() - tStart)}ms`
    );
    return {
      status: "need_more_info",
      missing: buildMissingFields(existingDraft),
      message:
        'Halo! Saya INVOKS AI, siap membantu mencarikan ruangan yang tersedia. Sebutkan kebutuhan Anda, misalnya: "Rapat 20 orang besok jam 09:00 sampai 11:00 butuh proyektor".',
      draft: existingDraft,
    };
  }

  // 1. Coba fast-path lokal untuk pola slot sederhana; panggil Gemini hanya bila perlu
  const tParseStart = performance.now();
  let parseSource = "fast_local";
  const dbFacilityNames = await getAvailableFacilityNames().catch(() => []);
  let parsed: ParsedRequest | null = tryParseUserTextFast(
    input.text,
    today,
    dbFacilityNames
  );

  if (!parsed) {
    parseSource = "gemini";
    try {
      parsed = await parseUserTextRequest(input.text);
    } catch (err) {
      const heuristic = parseUserTextHeuristic(input.text, today, dbFacilityNames);
      if (heuristic) {
        parseSource = "heuristic_fallback";
        console.warn(
          `[AI] Gemini gagal (${hasPartialDraft(input.draft) ? "melengkapi draft" : "turn awal"}), menggunakan parser heuristik lokal.`
        );
        parsed = heuristic;
      } else {
        console.error(
          `[AI] Gagal mengekstrak teks user via Gemini: ${err instanceof Error ? err.message : "Unknown error"}`
        );
        return {
          status: "ai_unavailable",
          message:
            "Layanan asisten AI sedang tidak tersedia. Silakan gunakan formulir manual untuk mencari rekomendasi ruangan.",
        };
      }
    }
  }
  const parseMs = Math.round(performance.now() - tParseStart);

  if (parsed.intent === "reset") {
    const emptyDraft = createEmptyDraft();
    console.info(
      `[AI] Timing mode=text status=need_more_info parse=${parseMs}ms(${parseSource}) total=${Math.round(performance.now() - tStart)}ms`
    );
    return {
      status: "need_more_info",
      missing: buildMissingFields(emptyDraft),
      message:
        'Baik, kriteria pencarian sudah direset. Silakan ceritakan kebutuhan ruangan baru Anda (contoh: "Rapat 20 orang besok jam 09:00 sampai 11:00").',
      draft: emptyDraft,
    };
  }

  if (parsed.intent === "out_of_scope") {
    console.info(
      `[AI] Timing mode=text status=need_more_info parse=${parseMs}ms(${parseSource}) total=${Math.round(performance.now() - tStart)}ms`
    );
    return {
      status: "need_more_info",
      missing: buildMissingFields(existingDraft),
      message: buildOutOfScopeMessage(input.text),
      draft: existingDraft,
    };
  }

  if (
    parsed.intent === "greeting" &&
    parsed.participantCount === null &&
    parsed.date === null &&
    parsed.startTime === null &&
    parsed.endTime === null
  ) {
    console.info(
      `[AI] Timing mode=text status=need_more_info parse=${parseMs}ms(${parseSource}) total=${Math.round(performance.now() - tStart)}ms`
    );
    return {
      status: "need_more_info",
      missing: buildMissingFields(existingDraft),
      message:
        'Halo! Saya INVOKS AI, siap membantu mencarikan ruangan yang tersedia. Sebutkan kebutuhan Anda, misalnya: "Rapat 20 orang besok jam 09:00 sampai 11:00 butuh proyektor".',
      draft: existingDraft,
    };
  }

  // 2. Gabungkan hasil parse baru dengan draft yang dikirim klien
  // Nilai non-null menimpa draft; nilai null tidak menimpa draft
  const mergedDraft: DraftState = {
    participantCount:
      parsed.participantCount !== null
        ? parsed.participantCount
        : existingDraft.participantCount,
    date: parsed.date !== null ? parsed.date : existingDraft.date,
    startTime:
      parsed.startTime !== null ? parsed.startTime : existingDraft.startTime,
    endTime: parsed.endTime !== null ? parsed.endTime : existingDraft.endTime,
    activityType:
      parsed.activityType !== null
        ? parsed.activityType
        : existingDraft.activityType,
    facilities:
      parsed.facilities.length > 0
        ? parsed.facilities
        : existingDraft.facilities,
  };

  const getMissingFields = buildMissingFields;

  // 3. Evaluasi Kasus Tidak Valid & Bersihkan Field yang Bermasalah pada Draft

  // Kasus: Jumlah peserta <= 0
  if (
    mergedDraft.participantCount !== null &&
    mergedDraft.participantCount <= 0
  ) {
    mergedDraft.participantCount = null;
    return {
      status: "need_more_info",
      missing: getMissingFields(mergedDraft),
      message: "Jumlah peserta harus minimal 1 orang.",
      draft: mergedDraft,
    };
  }

  // Kasus: Tanggal tidak valid / tidak ada di kalender
  if (
    mergedDraft.date !== null &&
    !isValidDateString(mergedDraft.date)
  ) {
    mergedDraft.date = null;
    return {
      status: "need_more_info",
      missing: getMissingFields(mergedDraft),
      message:
        "Tanggal tersebut tidak ada di kalender. Mohon periksa kembali tanggalnya.",
      draft: mergedDraft,
    };
  }

  // Kasus: Tanggal melebihi batas maxAdvanceMonths dari system_settings
  const maxAdvanceMonths = await getMaxAdvanceMonths();
  if (
    mergedDraft.date !== null &&
    getMonthDifferenceFromNowJakarta(mergedDraft.date.slice(0, 7)) >
      maxAdvanceMonths
  ) {
    mergedDraft.date = null;
    return {
      status: "need_more_info",
      missing: getMissingFields(mergedDraft),
      message: `Peminjaman hanya bisa dilakukan maksimal ${maxAdvanceMonths} bulan ke depan.`,
      draft: mergedDraft,
    };
  }

  // Kasus: Tanggal di masa lalu (sebelum hari ini)
  if (mergedDraft.date !== null && mergedDraft.date < today) {
    mergedDraft.date = null;
    return {
      status: "need_more_info",
      missing: getMissingFields(mergedDraft),
      message:
        "Tanggal atau waktu yang Anda masukkan sudah terlewat. Mohon tentukan tanggal dan waktu yang akan datang.",
      draft: mergedDraft,
    };
  }

  // Kasus: Jam mulai format atau rentang operasional
  if (mergedDraft.startTime !== null) {
    const timeRegex = /^\d{2}:00$/;
    if (!timeRegex.test(mergedDraft.startTime)) {
      mergedDraft.startTime = null;
      return {
        status: "need_more_info",
        missing: getMissingFields(mergedDraft),
        message:
          "Peminjaman ruangan dihitung per jam penuh (menit harus 00, contoh: 09:00). Mohon sesuaikan kembali jam yang diminta.",
        draft: mergedDraft,
      };
    }

    const startH = parseInt(mergedDraft.startTime.slice(0, 2), 10);
    if (startH < 7 || startH > 18) {
      mergedDraft.startTime = null;
      return {
        status: "need_more_info",
        missing: getMissingFields(mergedDraft),
        message:
          "Jam layanan peminjaman ruangan adalah pukul 07:00 hingga 19:00 WIB. Mohon tentukan jam dalam rentang tersebut.",
        draft: mergedDraft,
      };
    }
  }

  // Kasus: Jam selesai format atau rentang operasional
  if (mergedDraft.endTime !== null) {
    const timeRegex = /^\d{2}:00$/;
    if (!timeRegex.test(mergedDraft.endTime)) {
      mergedDraft.endTime = null;
      return {
        status: "need_more_info",
        missing: getMissingFields(mergedDraft),
        message:
          "Peminjaman ruangan dihitung per jam penuh (menit harus 00, contoh: 09:00). Mohon sesuaikan kembali jam yang diminta.",
        draft: mergedDraft,
      };
    }

    const endH = parseInt(mergedDraft.endTime.slice(0, 2), 10);
    if (endH < 8 || endH > 19) {
      mergedDraft.endTime = null;
      return {
        status: "need_more_info",
        missing: getMissingFields(mergedDraft),
        message:
          "Jam layanan peminjaman ruangan adalah pukul 07:00 hingga 19:00 WIB. Mohon tentukan jam dalam rentang tersebut.",
        draft: mergedDraft,
      };
    }
  }

  // Kasus: Jam mulai >= jam selesai (kosongkan endTime, pertahankan startTime)
  if (
    mergedDraft.startTime !== null &&
    mergedDraft.endTime !== null
  ) {
    const startH = parseInt(mergedDraft.startTime.slice(0, 2), 10);
    const endH = parseInt(mergedDraft.endTime.slice(0, 2), 10);

    if (startH >= endH) {
      mergedDraft.endTime = null;
      return {
        status: "need_more_info",
        missing: getMissingFields(mergedDraft),
        message:
          "Jam mulai harus lebih awal dari jam selesai. Mohon periksa kembali jam peminjaman Anda.",
        draft: mergedDraft,
      };
    }
  }

  // Kasus: Slot hari ini yang sudah lewat jamnya (kosongkan startTime dan endTime, pertahankan date)
  if (
    mergedDraft.date !== null &&
    mergedDraft.date === today &&
    mergedDraft.startTime !== null
  ) {
    const slotIso = `${mergedDraft.date}T${mergedDraft.startTime}`;
    if (isSlotPast(slotIso)) {
      mergedDraft.startTime = null;
      mergedDraft.endTime = null;
      return {
        status: "need_more_info",
        missing: getMissingFields(mergedDraft),
        message:
          "Tanggal atau waktu yang Anda masukkan sudah terlewat. Mohon tentukan tanggal dan waktu yang akan datang.",
        draft: mergedDraft,
      };
    }
  }

  // 4. Periksa Apakah Ada Field Wajib yang Masih Kosong
  const missing = getMissingFields(mergedDraft);
  if (missing.length > 0) {
    let question = "";
    if (missing.includes("startTime") && missing.includes("endTime")) {
      question =
        "Jam berapa mulai dan selesainya? (layanan 07.00-19.00 WIB, contoh: jam 9 sampai jam 11)";
    } else if (missing[0] === "participantCount") {
      question = "Berapa jumlah peserta kegiatannya?";
    } else if (missing[0] === "date") {
      question =
        "Untuk tanggal berapa ruangannya dibutuhkan? (contoh: besok, atau 15 Desember)";
    } else if (missing[0] === "startTime") {
      question =
        "Mulai jam berapa? (layanan 07.00-19.00 WIB, contoh: jam 9 pagi)";
    } else if (missing[0] === "endTime") {
      question = "Sampai jam berapa? (contoh: jam 11 siang)";
    }

    return {
      status: "need_more_info",
      missing,
      message: question,
      draft: mergedDraft,
    };
  }

  // 5. Seluruh Parameter Wajib Lengkap dan Valid: Jalankan Pipeline Rekomendasi
  const participantCount = mergedDraft.participantCount!;
  const date = mergedDraft.date!;
  const startTime = mergedDraft.startTime!;
  const endTime = mergedDraft.endTime!;

  const startHour = parseInt(startTime.slice(0, 2), 10);
  const endHour = parseInt(endTime.slice(0, 2), 10);

  const slots: string[] = [];
  const reqSlots: Array<{ startAt: string; endAt: string }> = [];

  for (let h = startHour; h < endHour; h++) {
    const hourStr = String(h).padStart(2, "0");
    const isoSlot = `${date}T${hourStr}:00`;
    slots.push(isoSlot);

    const startDb = formatInputSlotToDbString(isoSlot);
    const endDb = addOneHourJakarta(startDb);
    reqSlots.push({ startAt: startDb, endAt: endDb });
  }

  const understood: UnderstoodParameters = {
    participantCount,
    date,
    startTime,
    endTime,
    activityType: mergedDraft.activityType,
    facilities: mergedDraft.facilities,
  };

  // Cari kandidat ruangan kosong
  const tDbStart = performance.now();
  const candidates = await findRoomCandidates(participantCount, reqSlots);
  const dbMs = Math.round(performance.now() - tDbStart);

  if (candidates.length === 0) {
    console.info(
      `[AI] Timing mode=text status=no_match parse=${parseMs}ms(${parseSource}) db=${dbMs}ms total=${Math.round(performance.now() - tStart)}ms`
    );
    return {
      status: "no_match",
      message: `Tidak ada ruangan kosong untuk ${participantCount} peserta pada ${date} pukul ${startTime}–${endTime}. Anda dapat mencoba menggeser jam/tanggal atau menyesuaikan jumlah peserta.`,
      understood,
      draft: mergedDraft,
    };
  }

  // Beri skor (fasilitas dari mode teks memberikan bonus skor)
  const scoredRooms = candidates.map((room) =>
    scoreRoom(
      room,
      participantCount,
      mergedDraft.activityType ?? undefined,
      mergedDraft.facilities
    )
  );

  const sorted = sortScoredRooms(scoredRooms);
  const topCandidates = sorted.slice(0, MAX_RECOMMENDATIONS);

  // Buat penjelasan rekomendasi
  const tExplainStart = performance.now();
  const explainInputs = topCandidates.map((c) => ({
    roomId: c.roomId,
    name: c.name,
    reasons: c.reasons,
    note: c.note,
  }));

  const explanations = await explainRooms(explainInputs);
  const explainMs = Math.round(performance.now() - tExplainStart);
  const recommendations = buildRecommendationItems(topCandidates, explanations);

  console.info(
    `[AI] Timing mode=text status=ok parse=${parseMs}ms(${parseSource}) db=${dbMs}ms explain=${explainMs}ms total=${Math.round(performance.now() - tStart)}ms`
  );

  return {
    status: "ok",
    slots,
    recommendations,
    understood,
  };
}
