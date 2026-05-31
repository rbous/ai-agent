import { getSessionContext, withCookie } from "../session";
import { getJobHandle, getSessionState } from "../state";

export const jobRoutes = {
  "/api/jobs": {
    GET(req: Request) {
      const { session, setCookie } = getSessionContext(req);
      const s = getSessionState(session.id);
      // Join the artifact (e.g. created sheet) onto its job so a client that
      // polls after the turn's SSE closed still gets the destination link.
      const jobs = s
        ? [...s.jobs.values()].map((j) => {
            const artifact = s.artifacts.find((a) => a.jobId === j.id);
            return artifact
              ? { ...j, artifact: { type: artifact.type, name: artifact.name, url: artifact.url } }
              : j;
          })
        : [];
      return withCookie(Response.json({ jobs }), setCookie);
    },
  },

  "/api/jobs/:id": {
    GET(req: Request & { params: { id: string } }) {
      const { session, setCookie } = getSessionContext(req);
      const s = getSessionState(session.id);
      const job = s?.jobs.get(req.params.id);
      if (!job) {
        return withCookie(Response.json({ error: "job not found" }, { status: 404 }), setCookie);
      }
      return withCookie(Response.json({ job }), setCookie);
    },
  },

  "/api/jobs/:id/cancel": {
    POST(req: Request & { params: { id: string } }) {
      const { setCookie } = getSessionContext(req);
      const handle = getJobHandle(req.params.id);
      if (!handle) {
        return withCookie(Response.json({ ok: false, error: "job not found" }, { status: 404 }), setCookie);
      }
      handle.cancel();
      return withCookie(Response.json({ ok: true }), setCookie);
    },
  },

  "/api/jobs/:id/confirm": {
    async POST(req: Request & { params: { id: string } }) {
      const { setCookie } = getSessionContext(req);
      const handle = getJobHandle(req.params.id);
      if (!handle) {
        return withCookie(Response.json({ ok: false, error: "job not found" }, { status: 404 }), setCookie);
      }
      const ok = await handle.confirmCanary();
      return withCookie(Response.json({ ok }), setCookie);
    },
  },
};
