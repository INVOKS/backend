import { z } from "zod";

export const updateSystemSettingSchema = z.object({
  settingValue: z.record(z.string(), z.any(), {
    message: "settingValue harus berupa objek JSON yang valid",
  }),
  description: z.string().trim().max(1000).optional(),
});

export const aiPolicySettingValueSchema = z.object({
  maxRequestsPerDay: z
    .number({ message: "maxRequestsPerDay harus berupa angka" })
    .int("maxRequestsPerDay harus berupa bilangan bulat")
    .positive("maxRequestsPerDay harus berupa bilangan bulat positif (minimal 1)"),
});

export type UpdateSystemSettingInput = z.infer<
  typeof updateSystemSettingSchema
>;
