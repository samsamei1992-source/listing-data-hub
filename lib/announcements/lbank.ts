import { CollectError, HTTP_TIMEOUT_MS, getJson, obj, text } from "../collector/http";
import { excerptOf } from "./text";

/** LBank list `summary` is a stale snippet and is reused across unrelated notices. The body lives at `noticeContent.content`. */
export function lbankNoticeCode(url: string): string | null {
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host !== "lbank.com" && !host.endsWith(".lbank.com")) return null;
  const match = url.match(/\/articles\/(\d+)\b/);
  return match?.[1] ?? null;
}

export function plainLbankBody(value: string): string {
  return excerptOf(value.replace(/\[\[\/?\d+\]\]/g, ""));
}

/** The detail API puts either HTML or an https URL to the body file in `content`. */
export function lbankContentTarget(content: string): string | null {
  const trimmed = content.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) return trimmed;
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    if (host !== "lbank.com" && !host.endsWith(".lbank.com")) return null;
    return trimmed;
  } catch {
    return null;
  }
}

async function readText(url: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { "User-Agent": "token-listing-tracker/1.0", Accept: "text/html,text/plain,*/*" },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "request failed";
    throw new CollectError(`${message} (${url})`);
  }
  if (!response.ok) throw new CollectError(`HTTP ${response.status} from ${url}`);
  return response.text();
}

/** Real notice body, or null when the detail call or the body file is unreachable. */
export async function fetchLbankExcerpt(noticeCode: string): Promise<string | null> {
  const payload = await getJson(`https://ccapi.lbank.com/huamao-media-center/notice/content/${noticeCode}`);
  const content = text(obj(obj(obj(payload).data).noticeContent).content);
  const target = lbankContentTarget(content);
  if (!target) return null;
  const body = /^https?:\/\//i.test(target) ? await readText(target) : target;
  const excerpt = plainLbankBody(body);
  return excerpt || null;
}
