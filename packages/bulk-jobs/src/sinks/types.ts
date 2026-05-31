import type { Artifact, Row } from "../types";

export type SinkOpenResult = {
  artifact?: Artifact;
};

export type SinkCloseResult = {
  summary?: string;
  /** Populated by collect-style sinks; sheets sink returns undefined. */
  rows?: Row[];
};

/**
 * Sink lifecycle: open() → appendRows() (any number of times) → close().
 * Implementations decide what "row" means for their medium. The runner
 * is responsible for ordering and never calls appendRows before open or
 * after close.
 */
export type Sink = {
  open: () => Promise<SinkOpenResult>;
  appendRows: (rows: Row[]) => Promise<void>;
  close: () => Promise<SinkCloseResult>;
};
