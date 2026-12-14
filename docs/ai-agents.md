# Let an AI agent work in Inboxmill

<img src="screenshots/settings-request-review.png" alt="An agent's request waiting for the owner's approval" width="820" />

Inboxmill has a built-in [MCP](https://modelcontextprotocol.io) server, so an AI agent such as Claude Code can work in it the way you do in the screens.

**What an agent can do**

- Read: contacts, tags, saved filters and how they grow, moves between customer groups, flows, campaigns, previews and reports, and from a connected shop its numbers, products, orders, where its [sales](reports.md) come from, what sells, what a customer is worth, and [reviews](reviews.md) (never the shop's keys, and never the address of a buyer who is not a contact).
- Prepare (if the key allows it): add or update one contact at a time (with a phone number, and SMS or WhatsApp consent only when it states the person agreed), set tags, unsubscribe someone, save filters, write and change draft campaigns (email, SMS or WhatsApp, with a topic or an A/B test of the subject), send a test email to you, pause a campaign that is sending, cancel a schedule, and build or change flows, signup forms and landing pages that are not live (it can pause flows and forms, only you turn anything on). Prizes and quizzes in a form are yours to set up.
- Check a filter before saving it: Inboxmill says it in plain words, with the real names of what it refers to, and counts the people. A filter that a live or paused flow or a scheduled campaign runs on cannot be changed by an agent; it saves a new one instead.
- Ask for a connection change (mail provider, Twilio, shop). It waits in Settings until you approve or decline it; at most three requests per key wait at a time.
- Ask for a send. The campaign then waits under **Campaigns → Waiting for approval** and cannot be changed by anyone until you answer.
- Suggest an answer to a [product review](reviews.md). It waits under **Reviews** until you approve it. An agent cannot publish a review or turn one down.
- Suggest an ad audience: a saved filter sent to Meta or Google Ads as hashed emails. It waits on the **Ad audiences** page and nothing is sent until you approve it.

**What an agent cannot do**

- Send to real people. Every send needs your approval, and you approve the exact people: the recipient list is fixed at the moment you approve.
- Delete anything, import a file, re-subscribe someone, resume a paused campaign, or change settings, keys or the mail provider.
- Add a new person without stating that they agreed to get email. The contact's page shows which key added them.

**Connect an agent**

1. Settings → **Agent and API access** → **Create a key**. Give it a name and choose **Read only** or **Read and prepare**.
2. Copy the key. It is shown once; Inboxmill stores only a fingerprint of it.
3. Give the agent the address `https://your-address/api/mcp` and the key as a bearer token. For Claude Code:

```bash
claude mcp add --transport http inboxmill https://your-address/api/mcp --header "Authorization: Bearer <key>"
```

Any MCP client that can send a request header works the same way. Clients that only accept OAuth sign-in are not supported.

The same key also works with the [REST API](api.md), for systems that do not speak MCP.

**Keeping watch**

- Settings → Agent and API access → **Activity** lists every call each key made in the last 90 days.
- **Revoke** stops a key at once. Sends it asked for that you have not approved go back to drafts.
- Each key may make 120 requests a minute.
- Use HTTPS: the key travels in every request.

---

[Back to the README](../README.md)
