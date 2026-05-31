import type { JobSpec } from "./types";

/**
 * Decide whether to pause for a 3-item canary preview. Pure function — no
 * env reads, no side effects. Caller passes in its dry-run flag and canary
 * size; defaults live in the runner.
 *
 * The canary exists because a misrouted bulk job (wrong source slug, wrong
 * filter) burns money on every item before the user notices. Confirming
 * 3 sample rows before fan-out is the cheapest possible circuit breaker.
 */
export function shouldPauseForCanary(args: {
  spec: JobSpec;
  itemCount: number;
  canarySize: number;
  dryRun: boolean;
}): boolean {
  const { spec, itemCount, canarySize, dryRun } = args;
  if (dryRun) return false;
  if (!spec.safety?.requiresConfirmation) return false;
  return itemCount > canarySize;
}
