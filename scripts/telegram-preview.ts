import { loadEnv } from "../lib/collector/env";
import { closePool } from "../lib/db";
import { postTelegramQueue, previewTelegram } from "../lib/telegram/post";

loadEnv();

async function main() {
  const send = process.argv.includes("--send");
  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is not set");
  const preview = await previewTelegram();
  console.log(`[telegram] ${preview.mode}: ${preview.note}`);
  console.log(`would post: ${preview.count}`);
  for (const message of preview.messages) {
    console.log("---");
    console.log(message.publishedAt ?? "no time");
    console.log(message.text);
  }
  if (!send) {
    console.log("[telegram] dry-run only. Re-run with --send to post.");
    return;
  }
  const result = await postTelegramQueue();
  console.log(`[telegram] send ${JSON.stringify(result)}`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
