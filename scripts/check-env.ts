// Run by scripts/start.sh before anything else: a wrong setting stops the start with the reason, not the first visitor.
// The same check every request makes, so an install that works is never refused here.
import { getEnv } from "../lib/env";

try {
  const { APP_URL } = getEnv();
  // Passes the check as an address, but links in emails would not open. Only said, not refused.
  if (!/^https?:\/\//i.test(APP_URL)) console.warn(`APP_URL is "${APP_URL}". It should start with https:// or http://, or links in emails will not open.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
