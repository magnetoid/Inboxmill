# P10: Ads audiences

An ad audience is a saved filter kept in step with a list in an ad account, so the owner can show ads
to the people who already read their emails, or leave them out.

## Services (checked against the docs on 2026-12-09)

- **Meta** (Marketing API, Graph v27.0). The owner brings a system-user token with `ads_management`
  and the ad account id. Create: `POST /act_{id}/customaudiences` with `subtype=CUSTOM`,
  `customer_file_source=USER_PROVIDED_ONLY`. Add: `POST /{audience}/users`; remove:
  `DELETE /{audience}/users`; both with `payload={schema:"EMAIL_SHA256", data:[[hash]...]}`,
  10,000 rows a request. Size: `approximate_count_lower_bound` / `_upper_bound`, `operation_status`,
  `delivery_status`. Terms not accepted: error 200, subcode 1870090.
- **Google** (Data Manager API v1). Google Ads' own OfflineUserDataJobService is closed to new
  developer tokens since 2026-04-01, so Inboxmill uses the Data Manager API with a service account
  (no developer token, no user sign-in). The owner adds the service account's email as a user on the
  Google Ads account. Token: JWT bearer grant at `oauth2.googleapis.com/token`, scope
  `https://www.googleapis.com/auth/datamanager`. Create: `POST /v1/accountTypes/GOOGLE_ADS/accounts/{cid}/userLists`
  (`ingestedUserListInfo {uploadKeyTypes:[CONTACT_ID], contactIdInfo {dataSourceType: DATA_SOURCE_TYPE_FIRST_PARTY}}`).
  Add: `POST /v1/audienceMembers:ingest`; remove: `POST /v1/audienceMembers:remove`; both 10,000 members,
  `encoding: HEX`, `consent` granted, `termsOfService.customerMatchTermsOfServiceStatus: ACCEPTED`.
  Size: `GET /v1/{name}` → `sizeInfo.searchNetworkMembersCount` / `displayNetworkMembersCount`,
  `ingestedUserListInfo.contactIdInfo.matchRatePercentage`. An optional manager account goes in
  `loginAccount` (body) and the `login-account` header.

## Who is sent

Only contacts who are `subscribed`, matched by the audience's filter. Emails are normalised and
hashed (SHA-256, lower-case hex) before they leave: trimmed and lower-cased; for Google also Gmail dots
and `+tags` removed. Nothing else is sent.

## Rules

- Each audience is approved by the owner. One the owner makes in Inboxmill is approved by making it.
  One an agent asks for waits in `approvals` (kind `ad_audience`) and nothing is sent until the owner
  says yes to the name, the ad account and the filter they saw.
- The filter is copied onto the audience when it is approved. Changing the saved filter later does not
  change who is sent; the owner can take the saved filter's new version with one click (an owner action).
- Inboxmill remembers the hashes it sent (`audience_members`). Each sync sends who is new and
  removes who left (unsubscribed, bounced, deleted, no longer matching). Diffs, not replace: the same
  for both services, and small after the first night.
- Google works on a batch after taking it (up to 24 hours). Each member keeps the request id of its batch;
  the next sync asks `GET /v1/requestStatus:retrieve?requestId=…`. A failed addition is forgotten and sent again;
  a removal stays marked until Google says it is done, and a failed one is sent again. A request with no answer
  after two days is sent again (sending twice does no harm).
- Google forgets a member after at most 540 days, so members are sent again every 30 days.
- A batch the network took is written down before a pause is heeded, so who leaves while paused is taken out.
- Syncs run nightly (first round after 03:00 UTC) and when the owner presses "Sync now". Pausing stops
  syncs; deleting stops them and leaves the list in the ad account (said so on screen).
- An audience under 100 people is still sent, with a note that the networks need more to show ads.
- A failure keeps the audience, records the error and tries again the next night.

## Not in this phase

Phone numbers and names, lookalikes, Google OAuth sign-in for owners without a service account,
TikTok/LinkedIn.
