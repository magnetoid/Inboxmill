// Sets a new password for an account, for when no mail provider can send a reset link.
// Usage, on the server: pnpm reset-password owner@example.com
// The new password is read from the terminal (or piped in), so it stays out of the shell history.
import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { setPasswordByEmail } from "@/lib/password";

async function main() {
  const email = process.argv[2];
  if (!email) {
    console.error("Give the account's email, for example: pnpm reset-password owner@example.com");
    process.exit(1);
  }
  const tty = process.stdin.isTTY;
  // Typed, the password is not shown on screen.
  const echo = (on: boolean) => tty && spawnSync("stty", [on ? "echo" : "-echo"], { stdio: "inherit" });
  if (tty) process.stderr.write("New password (at least 10 characters): ");
  echo(false);
  const rl = createInterface({ input: process.stdin, terminal: false });
  const password = await new Promise<string>((res) => rl.once("line", (l) => (rl.close(), res(l)))).finally(() => {
    echo(true);
    if (tty) process.stderr.write("\n");
  });
  const r = await setPasswordByEmail(email, password);
  if ("error" in r) {
    console.error(r.error);
    process.exit(1);
  }
  console.log(`New password set for ${r.name}. They are signed out everywhere and can sign in with it now.`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
