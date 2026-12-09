# Ad audiences

An ad audience sends the subscribed people a saved filter matches to your own ad account, so you can show
them ads, leave them out of ads, or build lookalikes from them in the ad network. Inboxmill keeps it in
step every night: whoever unsubscribes, bounces, is deleted or stops matching is taken out, and whoever
joins is added.

## What is sent

Only the email address, and only hashed (SHA-256) before it leaves Inboxmill. The networks match the hash
against their own users; they never get the address itself, a name or anything else. Only contacts who are
**subscribed** and not suppressed are sent.

Be sure your privacy notice says you share hashed emails with ad networks, and that you have a lawful basis
for it where you sell.

## Meta (Facebook and Instagram)

1. In Meta Business Settings, open **Users → System users**, add a system user, and give it access to your
   ad account.
2. Make a token for it with the `ads_management` permission.
3. Accept the Custom Audience terms for the ad account (Meta asks the first time you make a customer-list
   audience in Ads Manager).
4. In Inboxmill, **Settings → Connections → Meta ads**: paste the ad account ID (`act_…`) and the token.

The audience appears in Ads Manager under **Audiences** as a Custom Audience. Meta can take some hours to
match it, and shows ads only to audiences of at least 100 people it can match.

## Google Ads

Google closed its old Customer Match upload to new apps in 2026, so Inboxmill uses Google's **Data Manager
API** with a service account. You need no developer token and no app review.

1. In Google Cloud, make a project (or use one), and turn on the **Data Manager API**.
2. Make a service account in it and a **JSON key** for that account.
3. In Google Ads, **Admin → Access and security**, add the service account's email as a user with Standard
   access.
4. In Inboxmill, **Settings → Connections → Google Ads**: paste the customer ID (`123-456-7890`) and the whole
   JSON key.

Inboxmill makes a Customer Match list in the account. Google shows its size after it has matched at least
100 people, and needs a few thousand for Search.

## Making one

Open **Ad audiences**, press **New ad audience**, and pick the network, the saved filter and a name. It is
sent at once and then every night after 03:00 UTC. **Sync now** sends the changes without waiting.

- The filter is copied when the audience is made. If you change the saved filter later, the audience keeps
  sending who it matched before, and says so; press **Use the saved filter as it is now** to take the change.
- **Pause** stops the nightly syncs; the list stays as it is in the ad account.
- **Delete** stops Inboxmill keeping it in step. The list stays in the ad account; delete it there if you want
  it gone.
- If a sync fails (a token expired, terms not accepted), the audience keeps its place, shows why, and tries
  again the next night. Nothing sent before is lost or sent twice.

## Agents

An agent can list ad audiences and suggest one (`request_ad_audience`). A suggestion shows on the Ad audiences
page with what would be sent, and nothing is sent until you approve it. Revoking the agent's key declines what
it asked for.
