/**
 * Meng-escape karakter wildcard LIKE MariaDB/MySQL (\, %, _)
 * agar diperlakukan sebagai karakter literal saat pencarian.
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}
