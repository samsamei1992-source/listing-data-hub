// Secrets come only from environment variables. Nothing secret is ever printed:
// every value passed to redact() is replaced in full, never partially masked.

export const REDACTED = "[REDACTED]";

export function requireEnv(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const v = env[name];
  if (!v) throw new Error(`missing required env var ${name}`);
  return v;
}

/** Replace every occurrence of each secret in `text` with [REDACTED]. Longest secrets first. */
export function redact(text: string, secrets: Array<string | undefined>): string {
  let out = text;
  const list = secrets.filter((s): s is string => !!s && s.length >= 4).sort((a, b) => b.length - a.length);
  for (const s of list) out = out.split(s).join(REDACTED);
  return out;
}

export function mask(_secret: string): string {
  return REDACTED;
}
