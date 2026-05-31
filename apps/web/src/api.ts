/**
 * Thin typed wrappers over the server's HTTP API. All fetches go through
 * `/api/*` which Vite proxies to the Bun server in dev (cookies stay
 * same-origin). Every function does one round-trip, one shape.
 */

export type ConnectionStatus = Record<
  string,
  { connected: boolean; connectedAt: string | null; name?: string; logo?: string }
>;

export async function getConnections(): Promise<ConnectionStatus> {
  const r = await fetch("/api/connections", { credentials: "same-origin" });
  if (!r.ok) throw new Error(`getConnections: ${r.status}`);
  return r.json();
}

export async function connect(toolkit: string): Promise<{ redirectUrl: string; id: string }> {
  const r = await fetch(`/api/connect/${encodeURIComponent(toolkit)}`, {
    method: "POST",
    credentials: "same-origin",
  });
  if (!r.ok) throw new Error((await r.json())?.error ?? `connect: ${r.status}`);
  return r.json();
}

export async function waitConnect(toolkit: string): Promise<{ connected: boolean }> {
  const r = await fetch(`/api/connect/${encodeURIComponent(toolkit)}/wait`, {
    method: "POST",
    credentials: "same-origin",
  });
  if (!r.ok) throw new Error((await r.json())?.error ?? `waitConnect: ${r.status}`);
  return r.json();
}

export async function runConnectionFlow(toolkit: string): Promise<void> {
  // Open a placeholder window synchronously from the click handler so popup
  // blockers keep the OAuth window allowed even though URL fetch is async.
  const popup = window.open("", "_blank", "popup,width=600,height=700");
  const { redirectUrl } = await connect(toolkit);
  if (popup) {
    popup.location.href = redirectUrl;
    popup.focus();
  } else {
    window.location.href = redirectUrl;
  }
  await waitConnect(toolkit);
  window.dispatchEvent(new CustomEvent("mini-rube:connections-changed"));
}

export type Upload = {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
};

export async function listUploads(): Promise<Upload[]> {
  const r = await fetch("/api/uploads", { credentials: "same-origin" });
  const j = await r.json();
  return j.uploads ?? [];
}

export async function uploadFile(file: File): Promise<Upload> {
  const fd = new FormData();
  fd.append("file", file);
  const r = await fetch("/api/uploads", { method: "POST", body: fd, credentials: "same-origin" });
  if (!r.ok) throw new Error((await r.json())?.error ?? `upload: ${r.status}`);
  return (await r.json()).upload;
}

export async function deleteUpload(id: string): Promise<void> {
  const r = await fetch(`/api/uploads/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "same-origin",
  });
  if (!r.ok) throw new Error((await r.json())?.error ?? `delete: ${r.status}`);
}

export type JobSnapshot = {
  id: string;
  sourceSlug: string;
  sinkMode: "collect" | "append_rows";
  appendToolSlug?: string;
  destinationTitle?: string;
  readSlug?: string;
  hasTransform?: boolean;
  status: "running" | "pending_confirmation" | "completed" | "failed" | "cancelled";
  completed: number;
  failed: number;
  skipped: number;
  total?: number;
  rowsCollected?: number;
  errorSamples?: string[];
  previewRows?: Array<Record<string, unknown>>;
  summary?: string;
  artifact?: { type: string; name: string; url?: string };
};

export async function getJobs(): Promise<JobSnapshot[]> {
  const r = await fetch("/api/jobs", { credentials: "same-origin" });
  if (!r.ok) throw new Error(`getJobs: ${r.status}`);
  return (await r.json()).jobs ?? [];
}

export async function cancelJob(id: string): Promise<boolean> {
  const r = await fetch(`/api/jobs/${id}/cancel`, { method: "POST", credentials: "same-origin" });
  return (await r.json()).ok === true;
}

export async function confirmJob(id: string): Promise<boolean> {
  const r = await fetch(`/api/jobs/${id}/confirm`, { method: "POST", credentials: "same-origin" });
  return (await r.json()).ok === true;
}

export async function resetSession(): Promise<boolean> {
  const r = await fetch("/api/session/reset", { method: "POST", credentials: "same-origin" });
  if (!r.ok) throw new Error(`resetSession: ${r.status}`);
  return (await r.json()).ok === true;
}
