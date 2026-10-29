// Session client for the network_currency back office: GET the page that holds the form with the
// session, take its hidden csrfmiddlewaretoken, keep Set-Cookie updates in memory, POST form-urlencoded
// with Origin=base and Referer=the page the form was read from, never follow redirects.
// Cookie names are not assumed. Every cookie value and CSRF token is added to the live secrets list.
import type { AdminEnv, HttpResult } from "./admin.js";
import { REDACTED } from "./redact.js";

export class NcClient {
  private jar = new Map<string, string>();
  constructor(
    readonly env: AdminEnv,
    private log: (s: string) => void,
    private secrets: string[],
  ) {
    for (const part of env.cookie.split(";")) {
      const eq = part.indexOf("=");
      if (eq > 0) this.jar.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim());
    }
  }

  url(p: string, q?: Record<string, string | number>): string {
    const u = new URL(p, this.env.base);
    for (const [k, v] of Object.entries(q ?? {})) u.searchParams.set(k, String(v));
    return u.toString();
  }

  addSecret(v: string) {
    if (v) this.secrets.push(v);
  }

  private cookieHeader(): string {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  /** Applies Set-Cookie headers like a browser would (only name/value and deletion matter here). */
  private absorb(setCookies: string[]) {
    for (const sc of setCookies) {
      const [pair = "", ...attrs] = sc.split(";");
      const eq = pair.indexOf("=");
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      let value = pair.slice(eq + 1).trim();
      if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
      const a = attrs.map((x) => x.trim().toLowerCase());
      const expired = a.some((x) => x === "max-age=0" || (x.startsWith("expires=") && Date.parse(x.slice(8)) < Date.now()));
      if (!value || expired) this.jar.delete(name);
      else {
        this.jar.set(name, value);
        if (name !== "messages") this.addSecret(value); // the flash cookie is decoded for the report, not secret
      }
    }
  }

  private headers(referer?: string): Record<string, string> {
    const h: Record<string, string> = { Cookie: this.cookieHeader(), Accept: "text/html", "User-Agent": "listing-cli" };
    if (referer) Object.assign(h, { "Content-Type": "application/x-www-form-urlencoded", Origin: this.env.base, Referer: referer });
    return h;
  }

  async get(p: string, q?: Record<string, string | number>): Promise<HttpResult> {
    const url = this.url(p, q);
    const res = await fetch(url, { redirect: "manual", headers: this.headers(), signal: AbortSignal.timeout(30_000) });
    const r = await read(res);
    this.absorb(r.setCookies);
    this.log(`GET ${url} -> ${r.status}${r.location ? ` (Location: ${r.location})` : ""}`);
    return r;
  }

  /** One POST, never retried, never redirected. Network errors and timeouts are thrown to the caller. */
  async post(p: string, body: URLSearchParams, formPage: string = p): Promise<HttpResult> {
    const url = this.url(p);
    const referer = this.url(formPage);
    let r: HttpResult;
    try {
      const res = await fetch(url, { method: "POST", redirect: "manual", headers: this.headers(referer), body: body.toString(), signal: AbortSignal.timeout(30_000) });
      r = await read(res);
    } catch (e) {
      this.log(`POST ${url} -> no response (${(e as Error).name}: ${(e as Error).message})`);
      throw e;
    }
    this.absorb(r.setCookies);
    this.log(`POST ${url} -> ${r.status}${r.location ? ` (Location: ${r.location})` : ""}`);
    return r;
  }

  /** The exact POST (URL, headers, body) with every cookie value and the CSRF token replaced. */
  describePost(p: string, body: URLSearchParams, formPage: string = p): string {
    const url = this.url(p);
    const h = this.headers(this.url(formPage));
    h.Cookie = [...this.jar.keys()].map((k) => `${k}=${REDACTED}`).join("; ");
    const b = new URLSearchParams(body);
    if (b.has("csrfmiddlewaretoken")) b.set("csrfmiddlewaretoken", REDACTED);
    const bodyText = b.toString().split(encodeURIComponent(REDACTED)).join(REDACTED);
    return [`POST ${url}`, ...Object.entries(h).map(([k, v]) => `  ${k}: ${v}`), `  body: ${bodyText}`].join("\n");
  }
}

async function read(res: Response): Promise<HttpResult> {
  return { status: res.status, location: res.headers.get("location"), text: await res.text(), setCookies: res.headers.getSetCookie() };
}
