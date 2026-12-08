import { z } from "zod";
import { generateJson, GeminiUnavailableError } from "./gemini.client.js";
import {
  EXPLAIN_SYSTEM_INSTRUCTION,
  buildExplainPrompt,
  type RoomExplainInput,
} from "./prompts.js";

export const explainResponseSchema = z.object({
  explanations: z.array(
    z.object({
      roomId: z.number().int(),
      explanation: z.string().trim().min(1),
    })
  ),
});

export type ExplainResponse = z.infer<typeof explainResponseSchema>;

export interface RoomExplanationResult {
  roomId: number;
  explanation: string;
  explanationSource: "ai" | "template";
}

/**
 * Menghasilkan kalimat ringkasan rekomendasi ramah untuk setiap kandidat ruangan.
 * Memanggil Gemini dengan data terbatas (roomId, name, reasons, note).
 * Jika Gemini gagal, timeout, atau respons tidak valid, secara otomatis fallback
 * ke template deterministik: reasons.join(". ") + ".".
 */
export async function explainRooms(
  rooms: RoomExplainInput[]
): Promise<Map<number, RoomExplanationResult>> {
  const resultMap = new Map<number, RoomExplanationResult>();

  if (rooms.length === 0) {
    return resultMap;
  }

  // Siapkan fallback template bawaan untuk setiap ruangan
  const getTemplateExplanation = (room: RoomExplainInput): string => {
    const text = room.reasons.join(". ");
    return text.endsWith(".") ? text : `${text}.`;
  };

  // Jika seluruh kandidat sudah memiliki alasan deterministik yang mencukupi (>= 1 alasan),
  // langsung gunakan template agar latensi tetap rendah tanpa panggilan Gemini tambahan.
  const allReasonsSufficient = rooms.every((room) => room.reasons.length >= 1);
  if (allReasonsSufficient) {
    for (const room of rooms) {
      resultMap.set(room.roomId, {
        roomId: room.roomId,
        explanation: getTemplateExplanation(room),
        explanationSource: "template",
      });
    }
    return resultMap;
  }

  try {
    const prompt = buildExplainPrompt(rooms);
    const aiResult = await generateJson({
      system: EXPLAIN_SYSTEM_INSTRUCTION,
      prompt,
      schema: explainResponseSchema,
      temperature: 0.3,
    });

    const validRoomIds = new Set(rooms.map((r) => r.roomId));
    const aiExplanations = new Map<number, string>();

    // Buang entri dengan roomId yang tidak ada di kandidat
    for (const item of aiResult.explanations) {
      if (validRoomIds.has(item.roomId)) {
        aiExplanations.set(item.roomId, item.explanation);
      }
    }

    // Pastikan setiap ruangan memiliki penjelasan (pakai template jika terlewat oleh AI)
    for (const room of rooms) {
      const aiExp = aiExplanations.get(room.roomId);
      if (aiExp) {
        resultMap.set(room.roomId, {
          roomId: room.roomId,
          explanation: aiExp,
          explanationSource: "ai",
        });
      } else {
        resultMap.set(room.roomId, {
          roomId: room.roomId,
          explanation: getTemplateExplanation(room),
          explanationSource: "template",
        });
      }
    }
  } catch (err) {
    // Tangani GeminiUnavailableError atau error lainnya secara aman tanpa melempar 500
    const shortMsg =
      err instanceof Error ? err.message : "Kesalahan tidak diketahui";
    console.error(
      `[AI] Gagal menghasilkan penjelasan AI, beralih ke template fallback: ${shortMsg}`
    );

    // Terapkan template fallback 100% untuk semua ruangan
    for (const room of rooms) {
      resultMap.set(room.roomId, {
        roomId: room.roomId,
        explanation: getTemplateExplanation(room),
        explanationSource: "template",
      });
    }
  }

  return resultMap;
}
