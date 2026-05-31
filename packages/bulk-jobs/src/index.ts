export { startJob } from "./runner";
export { shouldPauseForCanary } from "./canary";
export { fetchSource } from "./source";

export type {
  JobSpec,
  JobHandle,
  JobObserver,
  JobResult,
  JobStatus,
  JobErrorEntry,
  Row,
  Artifact,
  RunnerOptions,
} from "./types";

// Re-export pipeline pieces for callers that want to assemble a custom
// runner without going through startJob (tests, future agent integration).
export { identityReader, toolReadReader, extractTextFromDrive } from "./readers";
export type { Reader, ReadResult } from "./readers";
export {
  passthroughTransform,
  llmExtractTransform,
  isHedge,
  validShape,
} from "./transforms";
export type { Transform } from "./transforms";
export {
  collectSink,
  toolAppendSink,
  dryRunSink,
  sanitizeCell,
} from "./sinks";
export type { Sink } from "./sinks";
