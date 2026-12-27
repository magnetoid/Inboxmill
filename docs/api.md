# REST API and webhooks

Your own systems can work with Inboxmill in two directions:

- **The REST API** lets them read and prepare things: add contacts, record what people did, write draft campaigns.
- **Webhooks** tell them when something happens: someone subscribes, unsubscribes or bounces, fills in a form, or a campaign finishes.

The REST API can do exactly what an [AI agent](ai-agents.md) can, with the same keys and the same limits. Nothing sends, posts or spends money without your approval in Inboxmill.

## The REST API

**1. Make a key.** Settings → **Agent and API access** → **Create a key**. Choose **Read only** or **Read and prepare**. Copy the key: it is shown once.

**2. Send it with every request** as a bearer token:

```bash
curl https://your-address/api/v1/contacts?query=ana \
  -H "Authorization: Bearer imk_…"
```

**3. Find the endpoints** in the description at `https://your-address/api/v1/openapi.json`. It needs no key, and tools such as Postman, Insomnia or Swagger UI can read it.

### Endpoints

| Area | Endpoints |
|---|---|
| Account | `GET /overview`, `GET /setup`, `GET /domains` |
| Contacts | `GET /contacts` (`query`, `filter`, `page`), `POST /contacts`, `GET` and `PATCH /contacts/{id}`, `PUT /contacts/{id}/tags`, `POST /contacts/{id}/unsubscribe`, `GET /contacts/{id}/events`, `GET /tags`, `GET /fields`, `GET` and `POST /filters`, `POST /filters/count` |
| Events | `POST /events` |
| Campaigns | `GET` and `POST /campaigns`, `GET` and `PATCH /campaigns/{id}`, `GET /campaigns/{id}/preview`, `GET /campaigns/{id}/report`, `GET /campaigns/{id}/survey`, `POST /campaigns/{id}/duplicate`, `POST /campaigns/{id}/test`, `POST` and `DELETE /campaigns/{id}/send-request`, `POST /campaigns/{id}/pause`, `POST /campaigns/{id}/cancel-schedule`, `GET /templates`, `GET` and `POST /saved-blocks` |
| Shop | `GET /shop`, `GET /shop/sales` (`days`), `GET /shop/product-report` (`days`), `GET /shop/customer-value`, `GET /products`, `GET /orders` |
| Flows and forms | `GET` and `POST /flows`, `GET` and `PATCH /flows/{id}`, `POST /flows/{id}/pause`, the same for `/forms`, `GET` and `POST /landing-pages`, `GET` and `PATCH /landing-pages/{id}` |
| Social | `GET /social/channels`, `GET` and `POST /social/posts`, `GET` and `PATCH /social/posts/{post_id}`, `POST` and `DELETE /social/posts/{post_id}/request`, `GET /social/inbox`, `POST /social/inbox/{item_id}/reply-request`, `GET /social/report`, `GET /media` |
| Anything else | `POST /tools/{name}` calls any agent tool by its name, with its input as the body |

`GET` requests take their input in the query string; the others take a JSON body. A filter in the query string is written as JSON.

### Adding a contact

```bash
curl -X POST https://your-address/api/v1/contacts \
  -H "Authorization: Bearer imk_…" -H "Content-Type: application/json" \
  -d '{"email": "ana@example.com", "first_name": "Ana", "tags": ["trial"], "consent": true}'
```

A new person needs `"consent": true`, which states that they agreed to get email from you. Adding an address that exists updates the name, fields and tags, and never changes whether the person is subscribed.

`phone` with `"sms_consent": true` or `"whatsapp_consent": true` records that the person agreed to texts on that number. For a number whose owner took that back, for example by replying STOP, the answer is `422` and nothing is changed: only the person, on a signup form, or the owner, on the contact's page, can turn texts on again. `false` takes the agreement back, for everyone with that number.

### Recording what someone did

```bash
curl -X POST https://your-address/api/v1/events \
  -H "Authorization: Bearer imk_…" -H "Content-Type: application/json" \
  -d '{"email": "ana@example.com", "name": "Started trial", "properties": {"plan": "pro"}}'
```

Events show on the contact, start any live [flow](flows.md) that starts on that event name (the name is matched without regard to case), and go to webhooks that want `event.tracked`. An address that is not a contact yet is kept with the event, and the event joins the contact when you add them; the API never creates a contact this way. Events are kept for 180 days. `occurred_at` (with a time zone) records something that happened earlier.

### Answers and errors

A request that worked answers `200` with JSON. Anything else answers with `{"error": "…"}` in plain words:

| Status | Means |
|---|---|
| 400 | The input is not right; the message says which field |
| 401 | No key, a wrong key, or a revoked key |
| 403 | The key is read only |
| 404 | No such endpoint, or nothing with that id |
| 405 | The endpoint takes another method; the `Allow` header says which |
| 422 | Inboxmill refused, for example a new contact without consent |
| 429 | More than 120 requests in a minute; wait as long as `Retry-After` says |

Every call shows under **Activity** next to the key, marked `api:`.

## Webhooks

Settings → **Webhooks** → **Add a webhook**. Give an `https://` address on the public internet and choose the events to send. Inboxmill then shows a signing secret; you can see it again, or make a new one, from the webhook's page.

| Event | When |
|---|---|
| `contact.subscribed` | Someone is subscribed: added with consent, confirmed a signup, or re-subscribed by you. Not sent for each row of a CSV import. |
| `contact.unsubscribed` | Someone unsubscribed, or was unsubscribed. Not sent for each row of a CSV import. |
| `contact.bounced` | Email to someone bounced for good. Not sent for each row of a CSV import. |
| `contact.complained` | Someone reported an email as spam. Not sent for each row of a CSV import. |
| `form.submitted` | Someone signed up through one of your forms. `must_confirm` says whether they still have to confirm by email |
| `campaign.sent` | A campaign finished sending, with how many went out and how many failed |
| `review.written` | Someone wrote or changed a [review](reviews.md) of a product, with the stars, the words and whether it waits for you |
| `wishlist.added` | A contact put a product on their [wish list](customer-page.md) |
| `event.tracked` | An event came in through the API |
| `flow.step` | Someone reached a **Webhook** step of a flow. Goes only to the address that step names, whatever events that address has ticked. `data` has the contact with fields and tags, the flow, the step, and the order or event the flow is about |

Each delivery is a `POST` with a JSON body:

```json
{
  "id": "evt_6f1c…",
  "type": "contact.unsubscribed",
  "created_at": "2027-03-01T09:00:00.000Z",
  "data": { "contact": { "id": "…", "email": "ana@example.com", "first_name": "Ana", "last_name": null, "status": "unsubscribed", "source": null, "created_at": "…" } }
}
```

and these headers:

| Header | Holds |
|---|---|
| `Inboxmill-Event` | The event type |
| `Inboxmill-Event-Id` | The event's id, the same as `id` in the body |
| `Inboxmill-Delivery-Id` | This delivery's id |
| `Inboxmill-Signature` | `t=<unix time>,v1=<signature>` |

**Check the signature** before you trust a delivery. It is the HMAC-SHA256, in hex, of the time, a dot and the raw body, made with your signing secret:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function isFromInboxmill(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // older than five minutes
  const want = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return want.length === v1.length && timingSafeEqual(Buffer.from(want), Buffer.from(v1));
}
```

**Answer with any `2xx` status** within 10 seconds. Anything else, a redirect, or no answer counts as a failure, and Inboxmill tries again after 1 minute, 5 minutes, 30 minutes, 2, 6, 12 and 24 hours. After eight tries it gives up; the webhook's page lists the latest deliveries and has **Send again** for one that was given up.

**The same event can arrive twice**, for example when your server took the delivery but its answer was lost. Use the event `id` to ignore a repeat. Events do not always arrive in the order they happened: use `created_at` when order matters.

**Pause** a webhook to hold its events while your side is down; they go out when you start it again. **Send a test** sends a `ping` event, even while it is paused.

**Private addresses** (`localhost`, your local network, a cloud's metadata address) are refused, both when you save them and on every delivery. For a test on your own machine, start Inboxmill with `WEBHOOK_ALLOW_PRIVATE=1`. It covers shops and blogs too, for every workspace. Set it on a public server only if a shop or service of yours can be reached only by a private address.

---

[Back to the README](../README.md)
