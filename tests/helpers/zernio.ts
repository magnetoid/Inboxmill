import { startFake, type FakeReply, type FakeRequest } from "./fake-server";

export const ZERNIO_KEY = "sk_test_zernio_key";
export const zAccount = (id: string, platform: string, more: object = {}) => ({ id, platform, profileId: "p1", username: `${platform}user`, displayName: `Shop on ${platform}`, profilePicture: null, profileUrl: null, status: "connected", parentAccountId: null, ...more });

type Leg = { status: string; platformPostUrl?: string | null; error?: { message: string; category: string | null } | null };

/** A stand-in for Zernio's API v2. Sets ZERNIO_API_BASE; `stop` takes it away again. */
export async function startFakeZernio(port = 0) {
  const state = {
    /** The answer to the next request, whatever it is. */
    next: null as FakeReply | null,
    /** The answer to the next POST /posts for this account id. */
    refuse: {} as Record<string, FakeReply>,
    profiles: [{ id: "p1", name: "Default", isDefault: true }] as Record<string, unknown>[],
    accounts: [] as ReturnType<typeof zAccount>[],
    connection: null as Record<string, unknown> | null,
    /** Fixed answers by "METHOD /path", for everything else. */
    routes: {} as Record<string, FakeReply>,
    posts: [] as { id: string; key: string; body: any; leg: Leg }[],
    /** How a new post fares. */
    leg: { status: "published", platformPostUrl: "https://example.com/post/1" } as Leg,
    /** Runs before a request is answered, for something to happen meanwhile. */
    meanwhile: null as null | ((req: FakeRequest) => Promise<void>),
  };
  const page = (data: unknown[]) => ({ body: { data, pagination: { nextCursor: null, hasMore: false } } });
  const view = (p: (typeof state.posts)[number]) => ({ id: p.id, status: p.leg.status, platforms: [{ accountId: p.body.platforms[0].accountId, publishedAt: null, platformPostUrl: null, error: null, ...p.leg }] });
  const fake = await startFake((req: FakeRequest) => {
    const go = state.meanwhile;
    if (!go) return answer(req);
    state.meanwhile = null;
    return go(req).then(() => answer(req));
  }, port);
  function answer(req: FakeRequest): FakeReply | undefined {
    if (req.headers.authorization !== `Bearer ${ZERNIO_KEY}`) return { status: 401, body: { error: { code: "unauthorized", message: "Invalid API key" } } };
    if (state.next) {
      const r = state.next;
      state.next = null;
      return r;
    }
    const at = `${req.method} ${req.path}`;
    if (state.routes[at]) return state.routes[at];
    if (at === "GET /profiles") return page(state.profiles);
    if (at === "GET /accounts") return page(state.accounts.filter((a) => !req.query.get("profileId") || a.profileId === req.query.get("profileId")));
    if (at === "POST /connections") return { status: 201, body: (state.connection = { id: "c1", options: null, error: null, ...(state.connection ?? { status: "awaiting_authorization", authUrl: "https://network.example/login" }) }) };
    if (at === "GET /connections/c1") return { body: state.connection };
    if (at === "POST /connections/c1/complete") return { body: (state.connection = { ...state.connection, status: "connected" }) };
    if (at === "POST /posts") {
      const account = req.body.platforms[0].accountId;
      if (state.refuse[account]) {
        const r = state.refuse[account];
        delete state.refuse[account];
        return r;
      }
      const key = String(req.headers["idempotency-key"]);
      let p = state.posts.find((x) => x.key === key);
      if (p && JSON.stringify(p.body) !== JSON.stringify(req.body)) return { status: 422, body: { error: { code: "idempotency_key_reused", message: "Another body" } } };
      if (!p) state.posts.push((p = { id: `z${state.posts.length + 1}`, key, body: req.body, leg: { ...state.leg } }));
      return { status: 202, body: view(p), headers: { location: `/v2/jobs/job_post_${p.id}` } };
    }
    const p = req.method === "GET" && state.posts.find((x) => req.path === `/posts/${x.id}`);
    if (p) return { body: view(p) };
  }
  process.env.ZERNIO_API_BASE = fake.url;
  return {
    ...fake,
    state,
    stop: async () => {
      delete process.env.ZERNIO_API_BASE;
      await fake.stop();
    },
  };
}
