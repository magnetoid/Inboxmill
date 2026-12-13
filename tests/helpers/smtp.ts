import { SMTPServer } from "smtp-server";
import { simpleParser } from "mailparser";
import type { AddressInfo } from "node:net";

export type ReceivedMail = { to: string; subject: string; html: string; headers: Record<string, string> };

/** A local SMTP server for tests. Accepts any login. */
export async function startFakeSmtp(opts: { rejectRecipients?: string[]; failNext?: number; rejectLogin?: boolean; dropOnData?: number; port?: number } = {}) {
  let dropOnData = opts.dropOnData ?? 0;
  const counts = { connections: 0 };
  const messages: ReceivedMail[] = [];
  let failNext = opts.failNext ?? 0;
  const server = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    logger: false,
    allowInsecureAuth: true,
    onConnect(_session, cb) {
      counts.connections++;
      cb();
    },
    onAuth(auth, _session, cb) {
      if (opts.rejectLogin) return cb(new Error("Invalid login"));
      cb(null, { user: auth.username ?? "anyone" });
    },
    onRcptTo(address, _session, cb) {
      if (opts.rejectRecipients?.includes(address.address.toLowerCase())) {
        const err = new Error("Mailbox unavailable") as Error & { responseCode: number };
        err.responseCode = 550;
        return cb(err);
      }
      cb();
    },
    onData(stream, session, cb) {
      if (dropOnData > 0) {
        // The line goes dead after the message was transmitted: nobody knows if it was accepted.
        dropOnData--;
        stream.resume();
        return stream.on("end", () => {
          for (const c of server.connections) (c as unknown as { _socket: { destroy(): void } })._socket.destroy();
        });
      }
      if (failNext > 0) {
        failNext--;
        stream.resume();
        const err = new Error("Try again later") as Error & { responseCode: number };
        err.responseCode = 451;
        return stream.on("end", () => cb(err));
      }
      simpleParser(stream).then((m) => {
        const headers: Record<string, string> = {};
        for (const [k, v] of m.headers) headers[k] = typeof v === "string" ? v : JSON.stringify(v);
        for (const l of m.headerLines) headers[l.key] = l.line.slice(l.line.indexOf(":") + 1).trim();
        messages.push({ to: session.envelope.rcptTo.map((r) => r.address).join(","), subject: m.subject ?? "", html: typeof m.html === "string" ? m.html : "", headers });
        cb();
      }, cb);
    },
  });
  await new Promise<void>((res) => server.listen(opts.port ?? 0, "127.0.0.1", res));
  const port = (server.server.address() as AddressInfo).port;
  return { port, messages, counts, stop: () => new Promise<void>((res) => server.close(() => res())) };
}
