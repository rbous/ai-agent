/**
 * Promise-based sleep that rejects if its AbortSignal fires. Listener is
 * registered with { once: true } AND removed on natural resolve, so
 * repeated sleeps against a long-lived job-wide signal don't accumulate
 * listeners.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));

    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
