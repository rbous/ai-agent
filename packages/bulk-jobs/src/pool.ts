/**
 * Bounded-concurrency worker pool. Spawns up to `concurrency` workers,
 * each pulls the next index from a shared cursor and runs `fn`. Resolves
 * when every item has been processed.
 *
 * Worker errors are caught and reported via `onError` — one bad item never
 * kills the pool. (The runner needs that to keep "957 ok, 43 failed"
 * behaviour for big jobs.)
 */
export async function pool<T>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<void>,
  onError?: (item: T, index: number, err: unknown) => void
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const width = Math.min(concurrency, items.length);

  const workers = Array.from({ length: width }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      try {
        await fn(items[i]!, i);
      } catch (err) {
        onError?.(items[i]!, i, err);
      }
    }
  });
  await Promise.all(workers);
}
