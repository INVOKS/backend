import { GoogleGenAI } from "@google/genai";
import { type ZodType } from "zod";
import { AppError } from "../../utils/app-error.js";
import { withTimeout } from "./with-timeout.js";

/**
 * Error khusus yang dilempar saat layanan Gemini tidak tersedia,
 * waktu habis (timeout), masalah jaringan/SDK, kuota habis,
 * atau respons model tidak menghasilkan JSON valid sesuai skema Zod.
 * Digunakan oleh layer explain dan parse untuk mengaktifkan alur fallback.
 */
export class GeminiUnavailableError extends Error {
  public readonly originalError?: unknown;

  constructor(message: string, originalError?: unknown) {
    super(message);
    this.name = "GeminiUnavailableError";
    this.originalError = originalError;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface GenerateJsonParams<T> {
  system?: string;
  prompt: string;
  schema: ZodType<T>;
  temperature?: number;
  timeoutMs?: number;
}

/**
 * Memanggil Gemini API dengan keluaran JSON terstruktur dan validasi ulang Zod.
 * Menggabungkan timeout SDK (httpOptions.timeout & abortSignal) dengan wrapper withTimeout
 * untuk memastikan eksekusi tidak menggantung.
 */
export async function generateJson<T>(
  params: GenerateJsonParams<T>
): Promise<T> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = process.env.GEMINI_MODEL?.trim();

  // Validasi konfigurasi lingkungan (melempar AppError 500 jika belum dikonfigurasi)
  if (!apiKey) {
    throw new AppError(
      500,
      "Konfigurasi GEMINI_API_KEY belum disetel di server"
    );
  }

  if (!model) {
    throw new AppError(
      500,
      "Konfigurasi GEMINI_MODEL belum disetel di server"
    );
  }

  const defaultTimeout = Number(process.env.GEMINI_TIMEOUT_MS) || 8000;
  const timeoutMs = params.timeoutMs ?? defaultTimeout;

  const controller = new AbortController();

  try {
    const ai = new GoogleGenAI({ apiKey });

    const config: {
      systemInstruction?: string;
      temperature: number;
      responseMimeType: string;
      abortSignal: AbortSignal;
    } = {
      temperature: params.temperature ?? 0.2,
      responseMimeType: "application/json",
      abortSignal: controller.signal,
      ...(params.system ? { systemInstruction: params.system } : {}),
    };

    // Panggil SDK dengan abortSignal murni dan withTimeout (tanpa menyertakan httpOptions.timeout)
    const response = await withTimeout(
      ai.models.generateContent({
        model,
        contents: params.prompt,
        config,
      }),
      timeoutMs,
      "Panggilan ke Gemini melebihi batas waktu (timeout)",
      () => controller.abort()
    );

    const rawText = response.text?.trim();
    if (!rawText) {
      throw new GeminiUnavailableError(
        "Gemini tidak mengembalikan teks respons"
      );
    }

    // Parse JSON
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch (parseErr) {
      throw new GeminiUnavailableError(
        "Respons Gemini bukan format JSON yang valid",
        parseErr
      );
    }

    // Validasi ulang hasil JSON dengan skema Zod
    try {
      return params.schema.parse(parsedJson);
    } catch (zodErr) {
      throw new GeminiUnavailableError(
        "Struktur data JSON dari Gemini tidak sesuai skema",
        zodErr
      );
    }
  } catch (err) {
    // Error konfigurasi (AppError 500) diteruskan langsung
    if (err instanceof AppError) {
      throw err;
    }

    // Error yang sudah dibungkus GeminiUnavailableError
    if (err instanceof GeminiUnavailableError) {
      console.error(`[AI] Gemini unavailable: ${err.message}`);
      throw err;
    }

    // Tangani error jaringan, timeout AbortError, quota limit, dll.
    const shortMsg =
      err instanceof Error
        ? err.message
        : "Kesalahan tidak diketahui pada SDK Gemini";

    // Catat pesan singkat error tanpa mencetak API key atau isi prompt user
    console.error(`[AI] Gagal memanggil Gemini: ${shortMsg}`);
    throw new GeminiUnavailableError(shortMsg, err);
  }
}
