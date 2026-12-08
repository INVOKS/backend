/**
 * Membungkus Promise dengan batas waktu (timeout).
 * Mendukung callback pembatalan onTimeout opsional (misal memanggil AbortController.abort()).
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  errorMessage = "Operasi melebihi batas waktu",
  onTimeout?: () => void
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try {
        onTimeout?.();
      } catch {
        // Abaikan error pada callback abort
      }
      reject(new Error(errorMessage));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
