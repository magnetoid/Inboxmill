import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/health/route";
import { closePools, poolFor } from "@/db/pools";
import { proxy } from "@/proxy";

afterEach(() => vi.restoreAllMocks());
afterAll(closePools);

describe("health check", () => {
  it("says ok while the database answers, and is never cached", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("says 503 and nothing about why when the database is away", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(poolFor(null), "query").mockImplementation((() => Promise.reject(new Error("password authentication failed for user inboxmill"))) as never);
    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.text()).toBe("unavailable");
    expect(log).toHaveBeenCalledOnce();
  });

  it("does not wait for a database that never answers", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(poolFor(null), "query").mockImplementation((() => new Promise(() => {})) as never);
    const from = Date.now();
    expect((await GET()).status).toBe(503);
    // Docker gives up after five seconds, wget after four.
    expect(Date.now() - from).toBeLessThan(3900);
  });

  it("is reached without a session and before anything is looked up about the host", async () => {
    const asked = vi.spyOn(poolFor(null), "query");
    for (const host of ["127.0.0.1:3000", "nobody.localhost:3999"]) {
      const res = await proxy(new NextRequest("http://127.0.0.1:3000/api/health", { headers: { host } }));
      expect(res.headers.get("x-middleware-next")).toBe("1");
    }
    expect(asked).not.toHaveBeenCalled();
    // Only that one address.
    const other = await proxy(new NextRequest("http://127.0.0.1:3000/api/health/more", { headers: { host: "127.0.0.1:3000" } }));
    expect(other.headers.get("location")).toMatch(/\/sign-in$/);
  });
});
