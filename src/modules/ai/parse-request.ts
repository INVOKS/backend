import { z } from "zod";
import { db } from "../../db/index.js";
import { facilities } from "../../db/schema/facilities.js";
import {
  getTodayJakartaDateString,
  getTodayJakartaDayName,
} from "../../utils/datetime.js";
import { generateJson } from "./gemini.client.js";
import {
  PARSE_SYSTEM_INSTRUCTION,
  buildParsePrompt,
} from "./prompts.js";

export const parsedRequestSchema = z.object({
  intent: z.enum(["search", "greeting", "reset", "out_of_scope"]).default("search"),
  participantCount: z.number().int().nullable(),
  date: z.string().nullable(),
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  activityType: z.enum(["seminar", "kuliah", "rapat", "sidang"]).nullable(),
  facilities: z.array(z.string()),
});

export type ParsedRequest = z.infer<typeof parsedRequestSchema>;

const GREETING_PATTERNS =
  /^(?:halo+|hai+|hi+|hello+|hey+|ass?alam(?:u'?alaikum)?|selamat\s+(?:pagi|siang|sore|malam)|permisi|tes+|test+|p|help|bantuan|menu|makasih|terima\s*kasih|thanks?)(?:\s+invoks|\s+ai|\s+kak|\s+min)?[!?. ]*$/i;

const RESET_PATTERNS =
  /^(?:ulang(?:i)?|reset|mulai\s+ulang|cari\s+ulang|ganti\s+semua|hapus\s+(?:draft|kriteria)|batal(?:kan)?)(?:[!?. ]*)$/i;

const ROOM_CONTEXT_PATTERN =
  /\b(?:ruang(?:an)?|kelas|aula|lab(?:oratorium)?|seminar|kuliah|rapat|sidang)\b/i;

const OUT_OF_SCOPE_PATTERN =
  /\b(?:barang|inventaris|stok\s+barang|peminjaman\s+barang|rekomendasi\s+barang|selain\s+ruangan|bisa\s+apa\s*(?:aja|saja)?|fitur\s+lain)\b/i;

export function detectDirectIntent(
  text: string
): "greeting" | "reset" | "out_of_scope" | null {
  const trimmed = text.trim();
  if (RESET_PATTERNS.test(trimmed)) return "reset";
  if (OUT_OF_SCOPE_PATTERN.test(trimmed) && !ROOM_CONTEXT_PATTERN.test(trimmed)) {
    return "out_of_scope";
  }
  if (GREETING_PATTERNS.test(trimmed)) return "greeting";
  return null;
}

const COMPLEX_PARSE_PATTERN =
  /\b(?:senin|selasa|rabu|kamis|jumat|jum'at|sabtu|minggu|januari|februari|maret|april|mei|juni|juli|agustus|september|oktober|november|desember|depan|lalu|kemarin|pekan|bulan|bukan|kecuali|selain|jangan|tidak\s+jadi|atau)\b/i;

/**
 * Fast-path parser lokal untuk input slot yang jelas & sederhana
 * (mis. "rapat 20 orang", "lusa", "jam 09:00 sampai 11:00", "rapat 20 orang lusa jam 09:00-11:00")
 * agar tidak perlu memanggil Gemini.
 */
export function tryParseUserTextFast(
  userText: string,
  todayJakarta: string,
  dbFacilityNames: string[]
): ParsedRequest | null {
  if (COMPLEX_PARSE_PATTERN.test(userText)) {
    return null;
  }
  return parseUserTextHeuristic(userText, todayJakarta, dbFacilityNames);
}

function addDaysToYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, (d ?? 1) + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(
    2,
    "0"
  )}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function normalizeHourWithPeriod(rawHour: number, period?: string): number {
  let h = rawHour;
  const p = period?.toLowerCase();
  if (p === "siang" && h >= 1 && h <= 5) h += 12;
  else if ((p === "sore" || p === "malam") && h >= 1 && h <= 11) h += 12;
  return h;
}

/**
 * Parser heuristik lokal untuk pola sederhana (peserta, hari ini/besok/lusa/tanggal,
 * rentang jam 07:00-19:00 atau "jam X sampai Y", jenis kegiatan, dan fasilitas).
 * Dipakai sebagai fallback saat Gemini mengalami gangguan sementara.
 */
export function parseUserTextHeuristic(
  userText: string,
  todayJakarta: string,
  dbFacilityNames: string[]
): ParsedRequest | null {
  const direct = detectDirectIntent(userText);
  if (direct) {
    return {
      intent: direct,
      participantCount: null,
      date: null,
      startTime: null,
      endTime: null,
      activityType: null,
      facilities: [],
    };
  }

  const lower = userText.toLowerCase();
  let participantCount: number | null = null;
  let date: string | null = null;
  let startTime: string | null = null;
  let endTime: string | null = null;
  let activityType: ParsedRequest["activityType"] = null;
  const matchedFacilities: string[] = [];

  // 1. Jumlah peserta
  const pMatch = lower.match(
    /(\d{1,4})\s*(?:orang|peserta|org|mahasiswa|mahasiswi|pax)\b/
  );
  if (pMatch) {
    participantCount = Number(pMatch[1]);
  } else if (/^\s*\d{1,4}\s*$/.test(lower)) {
    participantCount = Number(lower.trim());
  }

  // 2. Tanggal sederhana
  const ymdMatch = lower.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (ymdMatch) {
    date = ymdMatch[1] ?? null;
  } else if (/\bhari\s+ini\b/.test(lower)) {
    date = todayJakarta;
  } else if (/\bbesok\b/.test(lower)) {
    date = addDaysToYmd(todayJakarta, 1);
  } else if (/\blusa\b/.test(lower)) {
    date = addDaysToYmd(todayJakarta, 2);
  }

  // 3. Rentang jam: "09:00-11:00", "jam 9 sampai 11", "pukul 09.00 s/d 11.00"
  const rangeMatch = lower.match(
    /(?:jam|pukul)?\s*(\d{1,2})(?:[.:](\d{2}))?\s*(?:pagi|siang|sore|malam)?\s*(?:-|–|sampai(?:\s+dengan)?|s\.?d\.?|s\/d|hingga|ke)\s*(?:jam|pukul)?\s*(\d{1,2})(?:[.:](\d{2}))?(?:\s*(pagi|siang|sore|malam))?/
  );
  if (rangeMatch) {
    const rawStart = Number(rangeMatch[1]);
    const startMin = rangeMatch[2] ?? "00";
    const rawEnd = Number(rangeMatch[3]);
    const endMin = rangeMatch[4] ?? "00";
    const period = rangeMatch[5];

    let sH = normalizeHourWithPeriod(rawStart, period);
    let eH = normalizeHourWithPeriod(rawEnd, period);
    if (!period && eH <= sH && eH >= 1 && eH <= 7) {
      eH += 12;
    }
    if (sH >= 0 && sH <= 23 && eH >= 0 && eH <= 23) {
      startTime = `${String(sH).padStart(2, "0")}:${startMin}`;
      endTime = `${String(eH).padStart(2, "0")}:${endMin}`;
    }
  } else {
    const singleMatch = lower.match(
      /(?:jam|pukul)\s*(\d{1,2})(?:[.:](\d{2}))?(?:\s*(pagi|siang|sore|malam))?/
    );
    if (singleMatch) {
      const h = normalizeHourWithPeriod(Number(singleMatch[1]), singleMatch[3]);
      const min = singleMatch[2] ?? "00";
      if (h >= 0 && h <= 23) {
        const formatted = `${String(h).padStart(2, "0")}:${min}`;
        if (/\bsampai\b|\bselesai\b|\bakhir\b/.test(lower)) {
          endTime = formatted;
        } else {
          startTime = formatted;
        }
      }
    }
  }

  // 4. Activity type
  const actMatch = lower.match(/\b(seminar|kuliah|rapat|sidang)\b/);
  if (actMatch) {
    activityType = actMatch[1] as ParsedRequest["activityType"];
  }

  // 5. Fasilitas
  for (const fac of dbFacilityNames) {
    if (lower.includes(fac.toLowerCase())) {
      matchedFacilities.push(fac);
    }
  }

  const hasAny =
    participantCount !== null ||
    date !== null ||
    startTime !== null ||
    endTime !== null ||
    activityType !== null ||
    matchedFacilities.length > 0;

  if (!hasAny) return null;

  return {
    intent: "search",
    participantCount,
    date,
    startTime,
    endTime,
    activityType,
    facilities: matchedFacilities,
  };
}

/**
 * Mengambil seluruh daftar nama fasilitas yang ada di database.
 */
export async function getAvailableFacilityNames(): Promise<string[]> {
  const rows = await db.select({ name: facilities.name }).from(facilities);
  return rows.map((r) => r.name);
}

/**
 * Mengekstrak parameter peminjaman ruangan dari teks bebas menggunakan Gemini (temperature 0).
 * Hasil fasilitas disaring dan diselaraskan secara case-insensitive terhadap master fasilitas database.
 */
export async function parseUserTextRequest(
  userText: string
): Promise<ParsedRequest> {
  const todayJakarta = getTodayJakartaDateString();
  const todayDayName = getTodayJakartaDayName();
  const dbFacilityNames = await getAvailableFacilityNames();

  const prompt = buildParsePrompt(
    userText,
    todayJakarta,
    todayDayName,
    dbFacilityNames
  );

  const rawParsed = await generateJson({
    system: PARSE_SYSTEM_INSTRUCTION,
    prompt,
    schema: parsedRequestSchema,
    temperature: 0,
  });

  // Filter dan sesuaikan fasilitas hasil parse agar hanya yang ada di database
  const validFacilities: string[] = [];
  for (const parsedFac of rawParsed.facilities) {
    const matched = dbFacilityNames.find(
      (dbFac) => dbFac.toLowerCase() === parsedFac.toLowerCase().trim()
    );
    if (matched && !validFacilities.includes(matched)) {
      validFacilities.push(matched);
    }
  }

  return {
    ...rawParsed,
    facilities: validFacilities,
  };
}
