import { getSessionContext, withCookie } from "../session";
import { getSessionState } from "../state";

/**
 * Read-only views over the session state. The web frontend polls these
 * for whatever the SSE stream isn't actively pushing (initial load,
 * page-refresh restore).
 */
export const stateViewRoutes = {
  "/api/tool-calls": {
    GET(req: Request) {
      const { session, setCookie } = getSessionContext(req);
      const s = getSessionState(session.id);
      return withCookie(
        Response.json({
          calls: s?.toolCalls ?? [],
          activity: s?.activity ?? null,
        }),
        setCookie
      );
    },
  },

  "/api/route-trace": {
    GET(req: Request) {
      const { session, setCookie } = getSessionContext(req);
      const s = getSessionState(session.id);
      return withCookie(Response.json({ trace: s?.lastRoutingTrace ?? null }), setCookie);
    },
  },

  "/api/artifacts": {
    GET(req: Request) {
      const { session, setCookie } = getSessionContext(req);
      const s = getSessionState(session.id);
      return withCookie(Response.json({ artifacts: s?.artifacts ?? [] }), setCookie);
    },
  },
};
