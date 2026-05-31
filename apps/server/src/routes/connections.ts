import { connectAccount } from "@mini-rube/composio";
import { ensureToolkitInCatalog } from "@mini-rube/tool-router";
import { getSessionContext, withCookie } from "../session";
import { getConnectionStatus, disconnectToolkit } from "../connections";

// In-memory map of toolkit -> pending OAuth link. v1 had this; for a single
// user / single machine demo it's fine. Multi-user would need a per-session
// keyed map.
const pendingLinks = new Map<string, Awaited<ReturnType<typeof connectAccount>>>();

function pendingKey(sessionId: string, toolkit: string): string {
  return `${sessionId}:${toolkit.trim().toLowerCase()}`;
}

export const connectionRoutes = {
  "/api/connections": {
    async GET(req: Request) {
      const { session, setCookie } = getSessionContext(req);
      try {
        const status = await getConnectionStatus(session.userId);
        return withCookie(Response.json(status), setCookie);
      } catch {
        return withCookie(
          Response.json({ error: "Could not fetch connection status" }, { status: 503 }),
          setCookie
        );
      }
    },
  },

  "/api/connect/:toolkit": {
    async POST(req: Request & { params: { toolkit: string } }) {
      const { session, setCookie } = getSessionContext(req);
      const toolkit = req.params.toolkit.trim().toLowerCase();
      try {
        const link = await connectAccount(session.userId, toolkit);
        pendingLinks.set(pendingKey(session.id, toolkit), link);
        return withCookie(Response.json({ redirectUrl: link.redirectUrl, id: link.id, toolkit }), setCookie);
      } catch (err) {
        return withCookie(
          Response.json({ error: (err as Error).message }, { status: 500 }),
          setCookie
        );
      }
    },
  },

  "/api/disconnect/:toolkit": {
    async POST(req: Request & { params: { toolkit: string } }) {
      const { session, setCookie } = getSessionContext(req);
      const toolkit = req.params.toolkit.trim().toLowerCase();
      try {
        await disconnectToolkit(session.userId, toolkit);
        return withCookie(Response.json({ ok: true, toolkit }), setCookie);
      } catch (err) {
        return withCookie(
          Response.json({ error: (err as Error).message }, { status: 500 }),
          setCookie
        );
      }
    },
  },

  "/api/connect/:toolkit/wait": {
    async POST(req: Request & { params: { toolkit: string } }) {
      const { session, setCookie } = getSessionContext(req);
      const toolkit = req.params.toolkit.trim().toLowerCase();
      const key = pendingKey(session.id, toolkit);
      const link = pendingLinks.get(key);
      if (!link) {
        return withCookie(
          Response.json({ error: `No pending connection for ${toolkit}` }, { status: 400 }),
          setCookie
        );
      }
      try {
        await link.waitForConnection(60_000);
        pendingLinks.delete(key);
        const tools = await ensureToolkitInCatalog(toolkit);
        return withCookie(Response.json({ connected: true, toolkit, catalogCount: tools.length }), setCookie);
      } catch (err) {
        return withCookie(
          Response.json({ error: (err as Error).message }, { status: 500 }),
          setCookie
        );
      }
    },
  },
};
