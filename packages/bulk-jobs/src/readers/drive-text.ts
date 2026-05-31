import { PDFParse } from "pdf-parse";
import { readFile } from "node:fs/promises";

/**
 * MIME-dispatched text extraction for Composio Drive download responses.
 * Handles the three shapes we've seen in the wild:
 *   1. `data.downloaded_file_content.uri` pointing to a local file
 *   2. `data.uri` (older SDK flatter shape)
 *   3. `data.file` as a base64 string
 *   4. `data.downloaded_file_content.s3url` as a temporary remote URL
 *
 * Returns extracted text. On unrecognized shapes, fails instead of handing
 * metadata JSON to the worker LLM; extracting from filenames is worse than
 * a clear retryable pipeline error.
 */
export async function extractTextFromDrive(result: unknown): Promise<string> {
  if (!result || typeof result !== "object") return String(result);
  const r = result as Record<string, unknown>;

  if (typeof r.text === "string") return r.text;
  if (typeof r.content === "string") return r.content;

  const data = r.data as Record<string, unknown> | undefined;
  if (!data) return unreadableDownload(r);

  if (typeof data.text === "string") return data.text;
  if (typeof data.content === "string") return data.content;

  const fileBlock =
    data.downloaded_file_content && typeof data.downloaded_file_content === "object"
      ? (data.downloaded_file_content as Record<string, unknown>)
      : data;

  if (typeof fileBlock.uri === "string" && fileBlock.file_downloaded === true) {
    try {
      const mimeType =
        (fileBlock.mimeType ?? fileBlock.mimetype ?? data.mimeType ?? data.mimetype) as
          | string
          | undefined;
      return await extractFromLocalFile(fileBlock.uri, mimeType);
    } catch (e) {
      return `[file parse failed: ${(e as Error).message}]`;
    }
  }

  if (typeof fileBlock.s3url === "string") {
    try {
      const mimeType =
        (fileBlock.mimeType ?? fileBlock.mimetype ?? data.mimeType ?? data.mimetype) as
          | string
          | undefined;
      return await extractFromRemoteFile(fileBlock.s3url, mimeType);
    } catch (e) {
      return `[remote file parse failed: ${(e as Error).message}]`;
    }
  }

  if (
    typeof data.file === "string" &&
    (r.mimeType === "application/pdf" || data.mimeType === "application/pdf")
  ) {
    try {
      const buf = Buffer.from(data.file, "base64");
      const parser = new PDFParse({ data: new Uint8Array(buf) });
      const parsed = await parser.getText();
      return (parsed.text ?? "").trim();
    } catch (e) {
      return `[pdf parse failed: ${(e as Error).message}]`;
    }
  }

  return unreadableDownload(r, data);
}

async function extractFromLocalFile(filePath: string, mimeType?: string): Promise<string> {
  const buf = await readFile(filePath);
  if (mimeType === "application/pdf" || filePath.toLowerCase().endsWith(".pdf")) {
    const parser = new PDFParse({ data: new Uint8Array(buf) });
    const parsed = await parser.getText();
    return (parsed.text ?? "").trim();
  }
  return buf.toString("utf8").trim();
}

async function extractFromRemoteFile(url: string, mimeType?: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed with HTTP ${res.status}`);
  const contentType = mimeType ?? res.headers.get("content-type") ?? undefined;
  const buf = Buffer.from(await res.arrayBuffer());
  if (contentType?.includes("application/pdf") || url.toLowerCase().includes(".pdf")) {
    const parser = new PDFParse({ data: new Uint8Array(buf) });
    const parsed = await parser.getText();
    return (parsed.text ?? "").trim();
  }
  return buf.toString("utf8").trim();
}

function unreadableDownload(r: Record<string, unknown>, data?: Record<string, unknown>): never {
  const topLevelKeys = Object.keys(r).join(",");
  const dataKeys = data ? Object.keys(data).join(",") : "(none)";
  console.warn(
    `[bulk-jobs:drive-text] unrecognized drive shape; top-level=${topLevelKeys} data=${dataKeys}`
  );
  throw new Error(
    "Drive download did not return readable file content. " +
      `Response keys: top-level=${topLevelKeys || "(none)"} data=${dataKeys}. ` +
      "Do not extract from file metadata or filenames; use a download/content tool that returns text, base64, or a local file URI, or route through document ingest/attachment extraction."
  );
}
