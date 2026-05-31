import { createOrTouchSession, type Session } from "./state";

const COOKIE_NAME = "rube_sid";
const COOKIE_RE = new RegExp(`${COOKIE_NAME}=([A-Za-z0-9_-]+)`);
const COOKIE_MAX_AGE = 60 * 60 * 24 * 7;

export type SessionContext = {
  session: Session;
  /** Non-null when a new cookie must be set on the response. */
  setCookie: string | null;
};

export function getSessionContext(req: Request): SessionContext {
  const incoming = req.headers.get("cookie")?.match(COOKIE_RE)?.[1];
  const session = createOrTouchSession(incoming);
  const setCookie =
    incoming === session.id
      ? null
      : `${COOKIE_NAME}=${session.id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}`;
  return { session, setCookie };
}

export function withCookie(response: Response, setCookie: string | null): Response {
  if (!setCookie) return response;
  const headers = new Headers(response.headers);
  headers.append("Set-Cookie", setCookie);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
