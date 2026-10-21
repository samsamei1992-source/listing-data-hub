export function plainText(value: string): string {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, code: string) => {
      const number = Number(code);
      return Number.isFinite(number) ? String.fromCodePoint(number) : " ";
    })
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&apos;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function excerptOf(value: string, limit = 480): string {
  const text = plainText(value);
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function msTime(value: unknown): Date | null {
  const stamp = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(stamp) || stamp <= 0) return null;
  const millis = stamp < 1e12 ? stamp * 1000 : stamp;
  const date = new Date(millis);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function isoTime(value: unknown): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function metaContent(html: string, key: string): string {
  const pattern = new RegExp(
    `<meta[^>]+(?:property|name)=["']${key}["'][^>]+content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${key}["']`,
    "i",
  );
  const match = html.match(pattern);
  return plainText(match?.[1] || match?.[2] || "");
}
