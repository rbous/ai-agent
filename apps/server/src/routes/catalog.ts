import { rebuildCatalog, routeTools } from "@mini-rube/tool-router";
import { getConnectedToolkits } from "../connections";
import { getSessionContext, withCookie } from "../session";

export const catalogRoutes = {
  "/api/tools/reindex": {
    async POST(req: Request) {
      const { setCookie } = getSessionContext(req);
      try {
        const tools = await rebuildCatalog();
        return withCookie(Response.json({ ok: true, count: tools.length }), setCookie);
      } catch (err) {
        return withCookie(
          Response.json({ error: (err as Error).message }, { status: 500 }),
          setCookie
        );
      }
    },
  },

  "/api/route-debug": {
    async POST(req: Request) {
      const { session, setCookie } = getSessionContext(req);
      try {
        const body = (await req.json()) as { message?: unknown };
        const message = typeof body.message === "string" ? body.message : "";
        if (!message) {
          return withCookie(Response.json({ error: "message required" }, { status: 400 }), setCookie);
        }
        const connectedToolkits = await getConnectedToolkits(session.userId);
        const result = await routeTools({ message, connectedToolkits });
        return withCookie(Response.json(result), setCookie);
      } catch (err) {
        return withCookie(
          Response.json({ error: (err as Error).message }, { status: 500 }),
          setCookie
        );
      }
    },
  },
};
