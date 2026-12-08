import "dotenv/config";
import { z } from "zod";
import {
  generateJson,
  GeminiUnavailableError,
} from "../src/modules/ai/gemini.client.js";
import { explainRooms } from "../src/modules/ai/explain.js";
import { parseUserTextRequest } from "../src/modules/ai/parse-request.js";
import { AppError } from "../src/utils/app-error.js";

// Skema pengujian sederhana
const testSchema = z.object({
  status: z.string(),
  message: z.string(),
  echo: z.string().optional(),
});

async function main() {
  console.log("=== Menguji Koneksi Gemini API (Tahap 10) ===");

  const hasApiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const model = process.env.GEMINI_MODEL?.trim() || "(belum disetel)";

  console.log(
    `[INFO] Status GEMINI_API_KEY : ${hasApiKey ? "Terdeteksi" : "TIDAK TERDETEKSI"}`
  );
  console.log(`[INFO] Target GEMINI_MODEL   : ${model}`);

  if (!hasApiKey) {
    console.error("\n[PERINGATAN] GEMINI_API_KEY belum diisi di file .env.");
    console.error(
      "Silakan isi GEMINI_API_KEY dan GEMINI_MODEL di file .env Anda untuk menguji koneksi ke Google AI Studio."
    );
    process.exit(1);
  }

  console.log("\n--- Uji 1: Pemanggilan Dasar generateJson ---");
  try {
    const result = await generateJson({
      system:
        "Anda adalah asisten AI penguji koneksi sistem. Balas hanya dalam format JSON sesuai skema yang diminta.",
      prompt:
        'Keluarkan JSON dengan field "status" bernilai "ok" dan field "message" berisi pesan konfirmasi bahwa Gemini siap digunakan.',
      schema: testSchema,
      temperature: 0.1,
      timeoutMs: 10000,
    });

    console.log("[SUKSES] Respons Gemini dasar berhasil diterima!");
    console.log("Output terstruktur:", JSON.stringify(result, null, 2));
  } catch (error) {
    if (error instanceof AppError) {
      console.error(`[ERROR KONFIGURASI] ${error.message}`);
    } else if (error instanceof GeminiUnavailableError) {
      console.error(`[ERROR GEMINI UNAVAILABLE] ${error.message}`);
    } else if (error instanceof Error) {
      console.error(`[ERROR] ${error.message}`);
    }
  }

  console.log("\n--- Uji 2: Pemanggilan explainRooms (Fase 3) ---");
  try {
    const mockRooms = [
      {
        roomId: 8,
        name: "BNI 201",
        reasons: ["Ideal untuk 25 peserta"],
        note: "Pilihan efisien, tanpa ruang berlebih.",
      },
      {
        roomId: 12,
        name: "Ruang Sidang Utama",
        reasons: ["Ruangan khusus sidang", "Ideal untuk 15 peserta"],
        note: "Pilihan efisien, tanpa ruang berlebih.",
      },
    ];

    const explainResults = await explainRooms(mockRooms);
    console.log("[SUKSES] Hasil explainRooms:");
    for (const [roomId, item] of explainResults.entries()) {
      console.log(`- Room ${roomId}:`);
      console.log(`  Source     : ${item.explanationSource}`);
      console.log(`  Explanation: "${item.explanation}"`);
    }
  } catch (error) {
    console.error("[ERROR EXPLAIN]", error);
  }

  console.log("\n--- Uji 3: Pemanggilan parseUserTextRequest (Fase 4) ---");
  try {
    const sampleText = "seminar 30 orang besok jam 9 pagi sampai 11 siang butuh proyektor";
    console.log(`Input teks: "${sampleText}"`);
    const parseResult = await parseUserTextRequest(sampleText);
    console.log("[SUKSES] Hasil ekstraksi parameter:");
    console.log(JSON.stringify(parseResult, null, 2));
  } catch (error) {
    console.error("[ERROR PARSE]", error);
  }
}

main();
