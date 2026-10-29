import { fetchLbankExcerpt, lbankNoticeCode } from "../lib/announcements/lbank";
import { retagStored, type RetagReport } from "../lib/announcements/store";
import { loadEnv } from "../lib/collector/env";
import { migrate } from "../lib/collector/store";
import { closePool } from "../lib/db";

loadEnv();

function hostOf(value: string | undefined): string {
  if (!value?.trim()) return "unset";
  try {
    return new URL(value).host;
  } catch {
    return "unparsed";
  }
}

function printReport(report: RetagReport) {
  console.log(`announcements: ${report.scanned}`);
  console.log(`unchanged: ${report.unchanged}`);
  console.log(`category changes: ${report.categoryChanges}`);
  console.log(`subcategory changes: ${report.subcategoryChanges}`);
  console.log(`links added: ${report.linksAdded}`);
  console.log(`links removed: ${report.linksRemoved}`);
  console.log(`confidence changes: ${report.confidenceChanges}`);
  console.log(`announcements removed: ${report.removedAnnouncements}`);
  console.log(`excerpts refreshed: ${report.excerptChanges}`);
  console.log(`excerpts unreachable: ${report.excerptUnreachable.length}`);
  for (const missed of report.excerptUnreachable.slice(0, 8)) {
    console.log(`- excerpt ${missed.title}`);
    console.log(`  ${missed.url}`);
    console.log(`  ${missed.error}`);
  }
  console.log("examples:");
  if (report.examples.length === 0) console.log("(none)");
  for (const example of report.examples) {
    console.log(`- ${example.title}`);
    console.log(`  ${example.url}`);
    console.log(`  ${example.categoryFrom} → ${example.categoryTo}`);
    if (example.removed.length) console.log(`  removed: ${example.removed.join(", ")}`);
    if (example.added.length) console.log(`  added: ${example.added.join(", ")}`);
    if (example.changed.length) console.log(`  changed: ${example.changed.join(", ")}`);
  }
}

async function main() {
  const apply = process.argv.includes("--apply");
  console.log(`[retag] ${apply ? "apply" : "dry-run"} host=${hostOf(process.env.DATABASE_URL)}`);
  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is not set");
  if (apply) await migrate();
  const report = await retagStored({
    apply,
    dropOutOfScope: false,
    fetchExcerpt: async (row) => {
      const code = lbankNoticeCode(row.url);
      if (!code) return null;
      try {
        const excerpt = await fetchLbankExcerpt(code);
        if (!excerpt) return { error: "LBank content was not reachable" };
        return { excerpt };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
  });
  printReport(report);
  if (!apply) console.log("[retag] dry-run only. Re-run with --apply to write.");
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
