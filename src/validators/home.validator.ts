import { z } from "zod";

export const homeFavoritesQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int("Limit harus berupa bilangan bulat")
    .min(1, "Limit minimal 1")
    .max(10, "Limit maksimal 10")
    .default(3),
});

export type HomeFavoritesQueryInput = z.infer<typeof homeFavoritesQuerySchema>;
