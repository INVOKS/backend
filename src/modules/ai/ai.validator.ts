import { z } from "zod";
import {
  isValidDateString,
  isSlotPast,
  OPERATIONAL_START_HOUR,
  OPERATIONAL_END_HOUR,
} from "../../utils/datetime.js";

const AI_MAX_INPUT_CHARS = Number(process.env.AI_MAX_INPUT_CHARS) || 500;

export const activityTypeEnum = z.enum(["seminar", "kuliah", "rapat", "sidang"]);
export type ActivityType = z.infer<typeof activityTypeEnum>;

export const formModeSchema = z
  .object({
    mode: z.literal("form"),
    activityType: activityTypeEnum.optional(),
    participantCount: z.coerce
      .number()
      .int("Jumlah peserta harus berupa bilangan bulat")
      .positive("Jumlah peserta minimal 1"),
    date: z
      .string()
      .trim()
      .refine(isValidDateString, "Format tanggal harus YYYY-MM-DD yang valid"),
    startTime: z
      .string()
      .trim()
      .regex(/^\d{2}:00$/, 'Format jam mulai harus "HH:00" (menit 00)'),
    endTime: z
      .string()
      .trim()
      .regex(/^\d{2}:00$/, 'Format jam selesai harus "HH:00" (menit 00)'),
  })
  .superRefine((data, ctx) => {
    const startHour = parseInt(data.startTime.slice(0, 2), 10);
    const endHour = parseInt(data.endTime.slice(0, 2), 10);

    if (startHour < OPERATIONAL_START_HOUR || startHour > OPERATIONAL_END_HOUR - 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Jam mulai harus antara pukul 0${OPERATIONAL_START_HOUR}:00 hingga ${OPERATIONAL_END_HOUR - 1}:00 WIB`,
        path: ["startTime"],
      });
    }

    if (endHour < OPERATIONAL_START_HOUR + 1 || endHour > OPERATIONAL_END_HOUR) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Jam selesai harus antara pukul 0${OPERATIONAL_START_HOUR + 1}:00 hingga ${OPERATIONAL_END_HOUR}:00 WIB`,
        path: ["endTime"],
      });
    }

    if (startHour >= endHour) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Jam mulai harus lebih awal dari jam selesai",
        path: ["startTime"],
      });
      return;
    }

    if (isValidDateString(data.date)) {
      // Periksa apakah slot pertama berada di masa lalu
      // (Batas maxAdvanceMonths dibaca dinamis dari system_settings di ai.service.ts)
      const firstSlotIso = `${data.date}T${data.startTime}`;
      if (isSlotPast(firstSlotIso)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Slot waktu tidak boleh di masa lalu",
          path: ["date"],
        });
      }
    }
  });

export const draftSchema = z.object({
  participantCount: z.number().int().positive().nullable().optional(),
  date: z.string().trim().nullable().optional(),
  startTime: z.string().trim().nullable().optional(),
  endTime: z.string().trim().nullable().optional(),
  activityType: activityTypeEnum.nullable().optional(),
  facilities: z.array(z.string().trim()).nullable().optional(),
});

export type DraftInput = z.infer<typeof draftSchema>;

export const textModeSchema = z.object({
  mode: z.literal("text"),
  text: z
    .string()
    .trim()
    .min(1, "Teks tidak boleh kosong")
    .max(AI_MAX_INPUT_CHARS, `Teks maksimal ${AI_MAX_INPUT_CHARS} karakter`),
  draft: draftSchema.optional(),
});

export const aiChatSchema = z.discriminatedUnion("mode", [
  formModeSchema,
  textModeSchema,
]);

export type FormModeInput = z.infer<typeof formModeSchema>;
export type TextModeInput = z.infer<typeof textModeSchema>;
export type AIChatInput = z.infer<typeof aiChatSchema>;
