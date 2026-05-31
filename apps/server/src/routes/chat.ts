import { createOpenAI } from "@ai-sdk/openai";
import { runAgentTurn } from "@mini-rube/agent";
import type { CoreMessage } from "ai";
import { getSessionContext, withCookie } from "../session";
import { getConnectedToolkits } from "../connections";
import { createSseStream } from "../sse";
import { applyEvent, registerJobHandle, getSessionState, resetSessionState } from "../state";
import { clearSessionUploads, listSessionUploads, resolveAttachmentForTool } from "./uploads";
import { getAppConfig } from "../config";

const openrouter = createOpenAI({
  baseURL: "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
});

export const chatRoutes = {
  "/api/chat": {
    async POST(req: Request) {
      const { session, setCookie } = getSessionContext(req);
      const { bulkMaxItems, chatModel, chatReasoningEffort } = getAppConfig();
      const body = (await req.json()) as {
        messages?: CoreMessage[];
        attachmentIds?: string[];
      };
      const messages = body.messages ?? [];

      const connectedToolkits = await getConnectedToolkits(session.userId);
      // Attachments are session-scoped on the server. The chip in the input
      // clears on send (UX: that file is "in" the conversation now) and a
      // bubble chip is rendered on the user message (visual record). But the
      // agent retains access across follow-up turns so a multi-turn flow
      // ("send to me" -> "myself") doesn't lose the file. The user removes
      // an attachment via DELETE /api/uploads/:id (chip X). The optional
      // `attachmentIds` field in the request is reserved for future use
      // (e.g. "this turn's primary attachment") and currently ignored.
      const attachments = listSessionUploads(session.id).map((u) => ({
        id: u.id,
        filename: u.filename,
        mimeType: u.mimeType,
      }));

      const sse = createSseStream();
      const chatLm = openrouter(chatModel, {
        ...(chatReasoningEffort ? { reasoningEffort: chatReasoningEffort } : {}),
      });
      let suppressTextAfterConnectionRequest = false;

      // Fire the turn in the background so the SSE response can stream
      // events immediately. Promise resolution drives stream close.
      runAgentTurn({
        userId: session.userId,
        messages,
        connectedToolkits,
        attachments,
        resolveAttachment: (attachmentId, toolSlug, toolkitSlug) =>
          resolveAttachmentForTool({ sessionId: session.id, attachmentId, toolSlug, toolkitSlug }),
        model: chatLm,
        globalMaxItems: bulkMaxItems,
        onJobStarted: (handle) => registerJobHandle(handle.id, handle),
        hasActiveJob: () => {
          const state = getSessionState(session.id);
          if (!state) return false;
          for (const job of state.jobs.values()) {
            if (job.status === "running" || job.status === "pending_confirmation") return true;
          }
          return false;
        },
        onEvent: (event) => {
          applyEvent(session.id, event);
          if (event.type === "request-connection") {
            suppressTextAfterConnectionRequest = true;
          }
          if (suppressTextAfterConnectionRequest && event.type === "text-delta") {
            return;
          }
          sse.emit(event);
        },
      })
        .then(() => sse.close())
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          console.error("[chat] agent turn crashed:", err);
          // Surface as a visible text-delta so the UI shows *something* instead
          // of a silent stuck stream — easier to diagnose LLM/API hangs.
          sse.emit({ type: "text-delta", delta: `\n\n[error] ${message}\n` });
          sse.emit({ type: "activity", label: null });
          sse.emit({ type: "done", rounds: 0 });
          sse.close();
        });

      return withCookie(sse.response, setCookie);
    },
  },

  "/api/session/reset": {
    async POST(req: Request) {
      const { session, setCookie } = getSessionContext(req);
      const ok = resetSessionState(session.id);
      await clearSessionUploads(session.id);
      return withCookie(Response.json({ ok, sessionId: session.id }), setCookie);
    },
  },
};
