import { renderRules } from "./rules";

export type Attachment = {
  id: string;
  filename: string;
  mimeType: string;
};

export type MissingConnection = {
  toolkit: string;
  topToolSlug: string;
  score: number;
};

/**
 * Compose the per-turn system prompt. The dynamic parts (connections,
 * routed slugs, attachments) live at the top so the model sees them
 * before the rules — the rules are reference material; the dynamic
 * context is the situation.
 */
export function buildSystemPrompt(args: {
  connectedToolkits: string[];
  missingConnections: MissingConnection[];
  routedSlugs: string[];
  attachments: Attachment[];
}): string {
  const today = new Date().toISOString().slice(0, 10);
  const connected = args.connectedToolkits.join(", ") || "(none)";
  const missing = args.missingConnections.length
    ? `Missing connections detected for: ${args.missingConnections.map((m) => m.toolkit).join(", ")}. Ask the user to connect those toolkits before proceeding.\n`
    : "";
  const attachments = renderAttachments(args.attachments);

  return `You are a work agent that helps users complete tasks using connected tools.

Current date: ${today}
Connected toolkits: ${connected}
${missing}${attachments}Available tools this turn: ${args.routedSlugs.join(", ")}

Workflow tool contract:
- Prefer direct tool calls for simple linear tasks (single fetch + single write).
- For large collection tasks (all/every/last N or >10 items), call start_bulk_job.
- Be token-conscious: do not pull large raw datasets into chat context when a bulk job can process them per-item.
- After starting a bulk job, do not fabricate results; report queued/running status until job output exists.
- If the user asks to make/create/write/export/save a Google Sheet or spreadsheet, create/identify the sheet first and use start_bulk_job with sink.mode='append_rows'. Do not use collect-in-chat for that request.
- For file content tasks, especially PDFs or binary documents, DOWNLOAD_* tools are valid native read steps (for example, Google Drive download for Drive files). Do not look for a special PDF extractor before trying native download/content; download may return content or an attachment usable by the normal extraction path.
- For file extraction bulk jobs, plan the chain explicitly as: source list/search -> per-item content read/download -> transform extract -> sink write.
- Metadata lookup tools (FIND_/SEARCH_ over file lists) are not sufficient as per-item content readers.

Rules:
${renderRules()}`;
}

function renderAttachments(attachments: Attachment[]): string {
  if (attachments.length === 0) return "";
  const lines = attachments.map(
    (a) => `- id=${a.id} filename="${a.filename}" mimeType=${a.mimeType}`
  );
  return `Uploaded attachments available for this turn:
${lines.join("\n")}
To use one in a tool call, pass the placeholder \`{ "__attachmentId": "<id>" }\` as the value of the relevant attachment parameter (e.g. the "attachment" field on a send-email tool). The system will materialize the actual file reference for the target tool just before execution. Never pass a filesystem path or invent an s3key yourself.
`;
}
