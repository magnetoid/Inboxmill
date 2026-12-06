import { startWorker } from "./run";
import { closeDb } from "@/db";

async function main() {
  const stop = await startWorker();
  console.log("Inboxmill worker is running.");
  const shutdown = async () => {
    console.log("Worker stopping.");
    await stop();
    await closeDb();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
