import { composio } from "@mini-rube/composio";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getSessionContext, withCookie } from "../session";

const MAX_BYTES = 25 * 1024 * 1024;
const SAFE_NAME_RE = /[^a-zA-Z0-9._-]/g;

type UploadRecord = {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  localPath: string;
};

type ComposioFile = Record<string, unknown> & {
  name: string;
  mimetype: string;
  s3key: string;
};

const uploadsBySession = new Map<string, UploadRecord[]>();
// (sessionId, attachmentId, toolSlug) -> resolved composio file. Same file
// uploaded for multiple tools needs separate uploads (different s3keys).
const resolveCache = new Map<string, ComposioFile>();

export function listSessionUploads(sessionId: string): UploadRecord[] {
  return uploadsBySession.get(sessionId) ?? [];
}

export async function clearSessionUploads(sessionId: string): Promise<void> {
  const list = uploadsBySession.get(sessionId);
  uploadsBySession.delete(sessionId);
  const prefix = `${sessionId}|`;
  for (const key of resolveCache.keys()) {
    if (key.startsWith(prefix)) resolveCache.delete(key);
  }
  if (!list) return;
  await Promise.all(list.map((r) => unlink(r.localPath).catch(() => undefined)));
}

export async function resolveAttachmentForTool(args: {
  sessionId: string;
  attachmentId: string;
  toolSlug: string;
  toolkitSlug: string;
}): Promise<ComposioFile> {
  const cacheKey = `${args.sessionId}|${args.attachmentId}|${args.toolSlug}`;
  const cached = resolveCache.get(cacheKey);
  if (cached) return cached;

  const record = listSessionUploads(args.sessionId).find((u) => u.id === args.attachmentId);
  if (!record) {
    throw new Error(`attachment ${args.attachmentId} not found for this session`);
  }

  console.log(
    `[uploads] resolving attachment ${args.attachmentId} for ${args.toolSlug} (${args.toolkitSlug}); ` +
      `localPath=${record.localPath}`
  );
  const uploaded = (await composio.files.upload({
    file: record.localPath,
    toolSlug: args.toolSlug,
    toolkitSlug: args.toolkitSlug,
  })) as Record<string, unknown>;
  console.log(`[uploads] composio.files.upload returned: ${JSON.stringify(uploaded)}`);
  // Pass through every field Composio returned (extension, file_size, etc.)
  // and only override name/mimetype with our local record where we have a
  // more authoritative value. Stripping to {name, mimetype, s3key} caused
  // Composio's FileUploadable validation to reject the call.
  const file: ComposioFile = {
    ...uploaded,
    name: (record.filename || (uploaded.name as string | undefined) || "") as string,
    mimetype: (record.mimeType || (uploaded.mimetype as string | undefined) || "") as string,
    s3key: uploaded.s3key as string,
  };
  resolveCache.set(cacheKey, file);
  return file;
}

export const uploadRoutes = {
  "/api/uploads": {
    async GET(req: Request) {
      const { session, setCookie } = getSessionContext(req);
      return withCookie(
        Response.json({ uploads: listSessionUploads(session.id) }),
        setCookie
      );
    },

    async POST(req: Request) {
      const { session, setCookie } = getSessionContext(req);
      try {
        const form = await req.formData();
        const file = form.get("file");
        if (!(file instanceof File)) {
          return withCookie(Response.json({ error: "file required" }, { status: 400 }), setCookie);
        }
        if (file.size > MAX_BYTES) {
          return withCookie(
            Response.json({ error: "file too large (>25MB)" }, { status: 400 }),
            setCookie
          );
        }

        const uploadsDir = join(process.cwd(), "data", "uploads", session.id);
        await mkdir(uploadsDir, { recursive: true });
        const safeName = file.name.replace(SAFE_NAME_RE, "_");
        const id = crypto.randomUUID();
        const localPath = join(uploadsDir, `${id}_${safeName}`);
        await writeFile(localPath, new Uint8Array(await file.arrayBuffer()));

        const record: UploadRecord = {
          id,
          filename: file.name,
          mimeType: file.type || "application/octet-stream",
          size: file.size,
          localPath,
        };

        const list = uploadsBySession.get(session.id) ?? [];
        list.unshift(record);
        uploadsBySession.set(session.id, list);

        return withCookie(Response.json({ upload: record }), setCookie);
      } catch (err) {
        return withCookie(
          Response.json({ error: (err as Error).message }, { status: 500 }),
          setCookie
        );
      }
    },
  },

  "/api/uploads/:id": {
    async DELETE(req: Request) {
      const { session, setCookie } = getSessionContext(req);
      const id = new URL(req.url).pathname.split("/").pop()!;
      const list = uploadsBySession.get(session.id) ?? [];
      const idx = list.findIndex((u) => u.id === id);
      if (idx < 0) {
        return withCookie(Response.json({ error: "not found" }, { status: 404 }), setCookie);
      }
      const [record] = list.splice(idx, 1);
      uploadsBySession.set(session.id, list);
      // Best-effort: free disk, drop cached resolutions for this attachment.
      if (record) {
        await unlink(record.localPath).catch(() => undefined);
        for (const key of resolveCache.keys()) {
          if (key.startsWith(`${session.id}|${record.id}|`)) resolveCache.delete(key);
        }
      }
      return withCookie(Response.json({ ok: true }), setCookie);
    },
  },
};
