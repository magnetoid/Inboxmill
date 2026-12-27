import { startWorker } from "./run";
import { closeDb } from "@/db";

async function main() {
  const stop = await startWorker();
  console.log("Inboxmill worker is running.");
  const shutdown = async () => {
    console.log("Worker stopping.");
    // A job that does not end in time is taken up again later. Docker Compose stops the process by force after 30 seconds.
    setTimeout(() => {
      console.error("A job took too long to end. Stopping anyway.");
      process.exit(1);
    }, 25_000).unref();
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
