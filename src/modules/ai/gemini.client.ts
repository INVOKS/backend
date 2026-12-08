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

const DEFAULT_GEMINI_TIMEOUT_MS = 12000;
const RETRY_BACKOFF_MS = 400;
const MAX_ATTEMPTS = 2;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type GeminiErrorKind =
  | "timeout"
  | "rate_limit_429"
  | "network"
  | "server_5xx"
  | "parse_or_schema"
  | "unknown";

function classifyGeminiError(err: unknown): GeminiErrorKind {
  if (err instanceof GeminiUnavailableError) {
    if (
      err.message.includes("JSON") ||
      err.message.includes("skema") ||
      err.message.includes("tidak mengembalikan teks")
    ) {
      return "parse_or_schema";
    }
  }

  const msg = err instanceof Error ? err.message.toLowerCase() : "";
  const status =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: unknown }).status)
      : NaN;

  if (status === 429 || msg.includes("429") || msg.includes("quota") || msg.includes("resource_exhausted")) {
    return "rate_limit_429";
  }
  if (
    msg.includes("timeout") ||
    msg.includes("batas waktu") ||
    msg.includes("aborterror") ||
    (err instanceof Error && err.name === "AbortError")
  ) {
    return "timeout";
  }
  if (status >= 500 && status < 600) {
    return "server_5xx";
  }
  if (/\b50[0234]\b/.test(msg)) {
    return "server_5xx";
  }
  if (
    msg.includes("fetch failed") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("enotfound") ||
    msg.includes("eai_again") ||
    msg.includes("network") ||
    msg.includes("socket")
  ) {
    return "network";
  }
  return "unknown";
}

function isRetryableKind(kind: GeminiErrorKind): boolean {
  return kind === "timeout" || kind === "network" || kind === "server_5xx";
}

/**
 * Memanggil Gemini API dengan keluaran JSON terstruktur dan validasi ulang Zod.
 * Mendukung 1x retry otomatis dengan backoff singkat untuk error transient (jaringan/5xx/timeout).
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

  const envTimeout = Number(process.env.GEMINI_TIMEOUT_MS);
  const timeoutMs =
    params.timeoutMs ??
    (Number.isFinite(envTimeout) && envTimeout > 0
      ? envTimeout
      : DEFAULT_GEMINI_TIMEOUT_MS);

  const ai = new GoogleGenAI({ apiKey });

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const controller = new AbortController();

    try {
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
      if (err instanceof AppError) {
        throw err;
      }

      const kind = classifyGeminiError(err);
      const shortMsg =
        err instanceof Error
          ? err.message
          : "Kesalahan tidak diketahui pada SDK Gemini";

      if (attempt < MAX_ATTEMPTS && isRetryableKind(kind)) {
        console.warn(
          `[AI] Percobaan ${attempt}/${MAX_ATTEMPTS} gagal (${kind}), mencoba ulang dalam ${RETRY_BACKOFF_MS}ms: ${shortMsg}`
        );
        await delay(RETRY_BACKOFF_MS);
        continue;
      }

      console.error(
        `[AI] Gagal memanggil Gemini [${kind}] (percobaan ${attempt}/${MAX_ATTEMPTS}): ${shortMsg}`
      );

      if (err instanceof GeminiUnavailableError) {
        throw err;
      }
      throw new GeminiUnavailableError(shortMsg, err);
    }
  }

  throw new GeminiUnavailableError("Gagal memanggil layanan Gemini");
}
