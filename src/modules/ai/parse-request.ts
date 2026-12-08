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
  participantCount: z.number().int().nullable(),
  date: z.string().nullable(),
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  activityType: z.enum(["seminar", "kuliah", "rapat", "sidang"]).nullable(),
  facilities: z.array(z.string()),
});

export type ParsedRequest = z.infer<typeof parsedRequestSchema>;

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
