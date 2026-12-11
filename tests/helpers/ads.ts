import { createVerify, generateKeyPairSync } from "node:crypto";
import { startFake, type FakeReply, type FakeRequest } from "./fake-server";

export const META_TOKEN = "EAAtestsystemusertoken";
export const META_ACCOUNT = "act_1234567890";

/** A stand-in for Meta's Graph API. Sets META_API_BASE. Audiences keep the hashes they were sent. */
export async function startFakeMeta(port = 0) {
  const state = {
    terms: true,
    audiences: new Map<string, Set<string>>(),
    descriptions: new Map<string, string>(),
    /** Runs after each batch is taken, for something to happen meanwhile. */
    onBatch: null as null | (() => Promise<void>),
    /** Answers the next request with this, whatever it is. */
    next: null as FakeReply | null,
    batches: [] as { audience: string; remove: boolean; rows: number; session: any }[],
  };
  const fake = await startFake(async (req: FakeRequest): Promise<FakeReply | undefined> => {
    if (state.next) {
      const n = state.next;
      state.next = null;
      return n;
    }
    if (req.headers.authorization !== `Bearer ${META_TOKEN}`) return { status: 400, body: { error: { message: "Invalid OAuth access token.", code: 190 } } };
    if (req.method === "GET" && req.path === `/${META_ACCOUNT}`) return { body: { id: META_ACCOUNT, name: "Tea Shop Ads", currency: "EUR", tos_accepted: state.terms ? { custom_audience_tos: 1 } : {} } };
    if (req.method === "GET" && req.path === `/${META_ACCOUNT}/customaudiences`) return { body: { data: [...state.descriptions].map(([id, description]) => ({ id, description })), paging: {} } };
    if (req.method === "POST" && req.path === `/${META_ACCOUNT}/customaudiences`) {
      if (!state.terms) return { status: 400, body: { error: { message: "Custom Audience Terms Not Accepted", code: 200, error_subcode: 1870090 } } };
      if (req.body?.subtype !== "CUSTOM" || req.body?.customer_file_source !== "USER_PROVIDED_ONLY") return { status: 400, body: { error: { message: "Bad audience", code: 100 } } };
      const id = `${23800000000 + state.audiences.size}`;
      state.audiences.set(id, new Set());
      state.descriptions.set(id, String(req.body.description ?? ""));
      return { body: { id } };
    }
    const users = /^\/(\d+)\/users$/.exec(req.path);
    if (req.method === "POST" && users) {
      const set = state.audiences.get(users[1]);
      if (!set) return { status: 400, body: { error: { message: "Unknown audience", code: 100 } } };
      const { schema, data } = req.body?.payload ?? {};
      if (schema !== "EMAIL_SHA256" || !Array.isArray(data) || data.length > 10_000) return { status: 400, body: { error: { message: "Bad payload", code: 100 } } };
      const remove = req.query.get("method") === "DELETE";
      for (const [h] of data) remove ? set.delete(h) : set.add(h);
      state.batches.push({ audience: users[1], remove, rows: data.length, session: req.body.session });
      await state.onBatch?.();
      return { body: { audience_id: users[1], session_id: req.body.session?.session_id, num_received: data.length, num_invalid_entries: 0 } };
    }
    const one = /^\/(\d+)$/.exec(req.path);
    if (req.method === "GET" && one && state.audiences.has(one[1])) {
      const n = state.audiences.get(one[1])!.size;
      return { body: { id: one[1], approximate_count_lower_bound: n, approximate_count_upper_bound: n, delivery_status: n < 100 ? { code: 300, description: "This audience is too small to show ads to." } : { code: 200, description: "Ready" }, operation_status: { code: 200 } } };
    }
  }, port);
  process.env.META_API_BASE = fake.url;
  return { ...fake, state, stop: async () => (delete process.env.META_API_BASE, fake.stop()) };
}

export const GOOGLE_CUSTOMER = "1234567890";
const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const GOOGLE_KEY = JSON.stringify({
  type: "service_account",
  project_id: "tea-shop",
  client_email: "inboxmill@tea-shop.iam.gserviceaccount.com",
  private_key: pair.privateKey.export({ type: "pkcs8", format: "pem" }),
});

/** A stand-in for Google's token endpoint and Data Manager API. Sets both base URLs. */
export async function startFakeGoogle() {
  const state = {
    /** The service account was added as a user on the Google Ads account. */
    allowed: true,
    lists: new Map<string, Set<string>>(),
    descriptions: new Map<string, string>(),
    calls: [] as { verb: string; list: string; rows: number; body: any; requestId: string }[],
    /** How the next upload or removal turns out once Google works on it: it is taken either way. */
    outcome: "SUCCESS" as "SUCCESS" | "FAILED" | "PARTIAL_SUCCESS" | "PROCESSING",
    statuses: new Map<string, string>(),
    /** Work held back while PROCESSING, done when the status is set to SUCCESS. */
    held: new Map<string, () => void>(),
    tokens: 0,
  };
  const TOKEN = "ya29.fake";
  const acct = `/accountTypes/GOOGLE_ADS/accounts/${GOOGLE_CUSTOMER}`;
  const fake = await startFake((req: FakeRequest): FakeReply | undefined => {
    if (req.method === "POST" && req.path === "/token") {
      const form = new URLSearchParams(req.raw.toString());
      const [h, c, s] = String(form.get("assertion")).split(".");
      const good = form.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" && createVerify("RSA-SHA256").update(`${h}.${c}`).verify(pair.publicKey, Buffer.from(s ?? "", "base64url"));
      const claims = good ? JSON.parse(Buffer.from(c, "base64url").toString()) : {};
      if (!good || claims.scope !== "https://www.googleapis.com/auth/datamanager") return { status: 400, body: { error: "invalid_grant" } };
      state.tokens++;
      return { body: { access_token: TOKEN, expires_in: 3599, token_type: "Bearer" } };
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return { status: 401, body: { error: { message: "Unauthenticated", status: "UNAUTHENTICATED" } } };
    if (!state.allowed) return { status: 403, body: { error: { message: "The caller does not have permission", status: "PERMISSION_DENIED" } } };
    if (req.method === "GET" && req.path === `${acct}/userLists`) return { body: { userLists: [...state.descriptions].map(([id, description]) => ({ name: `${acct}/userLists/${id}`, id, description })) } };
    if (req.method === "POST" && req.path === `${acct}/userLists`) {
      if (req.body?.ingestedUserListInfo?.uploadKeyTypes?.[0] !== "CONTACT_ID") return { status: 400, body: { error: { message: "uploadKeyTypes is required", status: "INVALID_ARGUMENT" } } };
      const id = `${9000 + state.lists.size}`;
      state.lists.set(id, new Set());
      state.descriptions.set(id, String(req.body.description ?? ""));
      return { body: { name: `${acct}/userLists/${id}`, id, displayName: req.body.displayName } };
    }
    const verb = /^\/audienceMembers:(ingest|remove)$/.exec(req.path)?.[1];
    if (req.method === "POST" && verb) {
      const d = req.body?.destinations?.[0];
      const list = state.lists.get(String(d?.productDestinationId));
      if (!list || d?.operatingAccount?.accountType !== "GOOGLE_ADS" || d?.operatingAccount?.accountId !== GOOGLE_CUSTOMER) return { status: 400, body: { error: { message: "Bad destination", status: "INVALID_ARGUMENT" } } };
      const members = req.body.audienceMembers ?? [];
      if (members.length > 10_000 || req.body.encoding !== "HEX") return { status: 400, body: { error: { message: "Bad members", status: "INVALID_ARGUMENT" } } };
      if (verb === "ingest" && req.body.termsOfService?.customerMatchTermsOfServiceStatus !== "ACCEPTED") return { status: 400, body: { error: { message: "Terms", status: "INVALID_ARGUMENT" } } };
      const requestId = `r${state.calls.length + 1}`;
      const apply = () => {
        for (const m of members) for (const u of m.userData.userIdentifiers) verb === "ingest" ? list.add(u.emailAddress) : list.delete(u.emailAddress);
      };
      if (state.outcome === "SUCCESS") apply();
      if (state.outcome === "PROCESSING") state.held.set(requestId, apply);
      state.statuses.set(requestId, state.outcome);
      state.outcome = "SUCCESS";
      state.calls.push({ verb, list: d.productDestinationId, rows: members.length, body: req.body, requestId });
      return { body: { requestId } };
    }
    if (req.method === "GET" && req.path === "/requestStatus:retrieve") {
      const id = String(req.query.get("requestId"));
      if (!state.statuses.has(id)) return { status: 404, body: { error: { message: "Request not found", status: "NOT_FOUND" } } };
      return { body: { requestStatusPerDestination: [{ requestStatus: state.statuses.get(id), audienceMembersIngestionStatus: { userDataIngestionStatus: { recordCount: "1" } } }] } };
    }
    const one = new RegExp(`^${acct}/userLists/(\\d+)$`).exec(req.path);
    if (req.method === "GET" && one && state.lists.has(one[1])) {
      const n = state.lists.get(one[1])!.size;
      return { body: { id: one[1], membershipStatus: "OPEN", sizeInfo: { searchNetworkMembersCount: String(n), displayNetworkMembersCount: String(n) }, ingestedUserListInfo: { contactIdInfo: { matchRatePercentage: 60 } } } };
    }
  });
  process.env.GOOGLE_DATAMANAGER_API_BASE = fake.url;
  process.env.GOOGLE_OAUTH_TOKEN_URL = `${fake.url}/token`;
  return { ...fake, state, stop: async () => (delete process.env.GOOGLE_DATAMANAGER_API_BASE, delete process.env.GOOGLE_OAUTH_TOKEN_URL, fake.stop()) };
}
