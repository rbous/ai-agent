import { useState } from "react";
import { cancelJob, confirmJob } from "../api";
import { jobStatusLabel, progressLabel, slugDisplay } from "../labels";
import type { JobItem } from "../state/chat-store";

export function BulkJobCard({ job }: { job: JobItem }) {
  const [open, setOpen] = useState(false);
  const running = job.status === "running";
  const pct = job.total ? Math.min(100, Math.round((job.completed / job.total) * 100)) : null;

  const sinkLabel =
    job.sinkMode === "collect"
      ? "sink: collect in chat"
      : `sink: append via ${job.appendToolSlug ? slugDisplay(job.appendToolSlug) : "destination"}`;
  const steps: string[] = [
    `source: ${slugDisplay(job.sourceSlug)}`,
    ...(job.readSlug ? [`read: ${slugDisplay(job.readSlug)}`] : []),
    ...(job.hasTransform ? ["transform: extract fields (AI)"] : []),
    sinkLabel,
  ];

  const headline = running
    ? `${slugDisplay(job.sourceSlug)} - ${progressLabel({ completed: job.completed, total: job.total })}${job.total ? " processed" : " processing..."}`
    : `${slugDisplay(job.sourceSlug)} - ${jobStatusLabel(job.status)}`;

  return (
    <div className={`job-line job-${job.status}`}>
      <button className="job-line-toggle" onClick={() => setOpen((v) => !v)}>
        {running && <span className="job-spinner" />}
        <span className="job-line-text">{headline}</span>
        {job.failed > 0 && <span className="job-failed"> � {job.failed} failed</span>}
        <span className="job-chevron">{open ? "?" : "?"}</span>
      </button>

      <div className="job-pipeline">
        {steps.map((s, i) => (
          <span key={i} className="job-step">
            {s}
            {i < steps.length - 1 && <span className="job-step-arrow">?</span>}
          </span>
        ))}
      </div>

      {(running || pct !== null) && (
        <div className="job-bar">
          <div
            className={`job-bar-fill${pct === null ? " indeterminate" : ""}`}
            style={pct === null ? undefined : { width: `${pct}%` }}
          />
        </div>
      )}

      {job.artifact && (
        <div className="job-artifact">
          {job.artifact.url ? (
            <a href={job.artifact.url} target="_blank" rel="noreferrer">
              {job.artifact.name}
            </a>
          ) : (
            <span>{job.artifact.name}</span>
          )}
        </div>
      )}

      {open && (
        <div className="job-detail">
          <dl className="job-stats">
            <dt>Processed</dt>
            <dd>{progressLabel({ completed: job.completed, total: job.total })}</dd>
            {job.rowsCollected != null && (
              <>
                <dt>Written</dt>
                <dd>{job.rowsCollected}</dd>
              </>
            )}
            <dt>Ignored</dt>
            <dd>{job.skipped}</dd>
            <dt>Failed</dt>
            <dd className={job.failed > 0 ? "job-failed" : ""}>{job.failed}</dd>
          </dl>
          {job.errorSamples && job.errorSamples.length > 0 && (
            <ul className="job-errors">
              {job.errorSamples.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
          )}

          {job.status === "pending_confirmation" && job.previewRows && (
            <div className="job-canary">
              <details>
                <summary>{job.previewRows.length} preview rows</summary>
                <pre>{JSON.stringify(job.previewRows, null, 2)}</pre>
              </details>
              <div className="job-actions">
                <button onClick={() => confirmJob(job.id)}>Approve</button>
                <button onClick={() => cancelJob(job.id)}>Cancel</button>
              </div>
            </div>
          )}

          {running && (
            <button className="job-cancel" onClick={() => cancelJob(job.id)}>
              Cancel
            </button>
          )}

          {job.summary && <div className="job-summary">{job.summary}</div>}
        </div>
      )}
    </div>
  );
}
