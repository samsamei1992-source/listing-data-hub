// failed-unknown: the write may or may not have happened (5xx, timeout, connection loss).
export type Status = "created" | "skipped" | "failed" | "failed-unknown" | "would-create";
export type Row = { token: string; step: string; status: Status; detail: string };

/** Plain-text table. Multi-line details are rendered on continuation lines. */
export function formatTable(rows: Row[]): string {
  const head: Row = { token: "TOKEN", step: "STEP", status: "STATUS" as Status, detail: "DETAIL" };
  const all = [head, ...rows];
  const w = {
    token: Math.max(...all.map((r) => r.token.length)),
    step: Math.max(...all.map((r) => r.step.length)),
    status: Math.max(...all.map((r) => r.status.length)),
  };
  const pad = (s: string, n: number) => s.padEnd(n);
  const lines: string[] = [];
  for (const r of all) {
    const [first, ...rest] = r.detail.split("\n");
    const prefix = `${pad(r.token, w.token)}  ${pad(r.step, w.step)}  ${pad(r.status, w.status)}  `;
    lines.push(prefix + (first ?? ""));
    for (const l of rest) lines.push(" ".repeat(prefix.length) + l);
  }
  return lines.join("\n");
}
