# P13: workspaces

One Inboxmill install can hold several workspaces, for example one per shop or brand. Each workspace has its own contacts, campaigns, flows, forms, connections, media and reports. People sign in once and switch between the workspaces they belong to.

## Decisions

- **One Postgres database per workspace.** A workspace's data never shares a table with another's, so no query can leak across workspaces by forgetting a filter.
- **The current database stays as it is.** It becomes both the control database and the default workspace. The live instance needs no data move, and every link already sent keeps working.
- **Each workspace (team or brand) has its own base URL.** By default that is a subdomain. With `APP_URL=https://mail.example.com`:
  - the default workspace stays at `mail.example.com`;
  - a workspace with the slug `tea-shop` lives at `tea-shop.mail.example.com`.
  - Every public link (tracking, unsubscribe, preference centre, webhooks, the site script, forms, media, the MCP and REST endpoints) uses the workspace's own base URL.
  - Deploy needs a wildcard DNS record (`*.mail.example.com`) and a wildcard certificate.
- **A workspace can use a domain of its own**, for example `https://mail.teashop.com`. Its links then carry the brand's domain instead of the install's.
  - The owner or an admin of that workspace sets the domain in Settings. Inboxmill shows the DNS record to add: a CNAME to the workspace's own subdomain. That proves which workspace the domain is for, not only that it reaches this install.
  - Inboxmill checks the record with a DNS lookup and switches the workspace's base URL over only once the record is in place.
  - The subdomain keeps working after the switch, so links already sent stay valid.
  - TLS for the custom domain comes from the proxy in front of Inboxmill (Coolify or Caddy issue a certificate per domain). Inboxmill does not issue certificates itself.

## Control database

New tables, in the current database:

- `workspaces`: `id`, `slug` (unique, `^[a-z0-9](-?[a-z0-9])*$`, 3 to 40 characters, not reserved), `name`, `database` (the Postgres database name, `inboxmill_ws_<slug>`), `custom_domain` (unique, nullable), `domain_status` (`none`, `checking`, `active`), `status` (`creating`, `ready`, `failed`), `created_by`, `created_at`.
  - The default workspace has no row. It is the control database itself.
- `workspace_members`: `workspace_id`, `user_id`, `role` (owner, admin, editor, viewer), `created_at`; primary key (`workspace_id`, `user_id`).
  - In the default workspace, `user.role` stays the role, as in P12.
- Accounts and sessions are only ever read from the control database.
- Invitations are kept in the control database too, with a `workspace_id` (empty for the default workspace). Their inviter is an account, and accounts live there.
  - An invitation link works only at the address of the workspace it is for.
  - Someone without an account makes one. An account made from an invitation to another workspace gets `user.role = 'none'`: no place in the default workspace.
  - Someone with an account signs in as the invited address and presses Join.

## Picking the database

- `db` (in `db/index.ts`) stays the one import everywhere. It picks its pool when a query runs:
  1. A workspace set with `runInWorkspace(ws, fn)`. The worker and scripts set this through `AsyncLocalStorage`.
  2. Otherwise, inside a Next request (page, server action, route handler), the request's `Host` header, read through `next/headers`. The host matches a workspace by its subdomain or by its active custom domain.
  3. Otherwise, the control database.
- Auth tables always go to the control database. `lib/auth.ts` gets its own `controlDb`.
- An unknown subdomain answers 404 (in `proxy.ts`, before any page runs). It never falls back to the default workspace.
  - A custom domain that is saved but not proven yet takes nothing over: the host keeps reaching what it reached before.
  - A domain a workspace used before keeps reaching it (`former_domains`), so links already sent still open after a change.
  - A host that is neither (for example a health check by IP) reaches the default workspace, as before workspaces.
- Pools are made per workspace on first use and kept, with a small `max` each.

The `db` stand-in awaits the workspace in `query` and `connect`, the only two pool methods Drizzle calls. The lookup is kept per request, keyed by the request's headers object.

## Access

- `requireUser(permission)` reads the role for the current workspace:
  - the default workspace uses `user.role`;
  - any other workspace uses `workspace_members.role`. No membership means "not in this workspace", answered with a 404 page.
- Each address keeps its own sign-in: people sign in once per workspace they open, with the same account.
  - A cookie shared across subdomains was dropped, because browsers reject it on a workspace's own domain.
  - A one-click hand-over between workspaces is a possible follow-up.
- Signed in but not a member: `/no-access` lists the workspaces the person does belong to.

## Making and switching

- The owner of the default workspace (the install's owner) makes workspaces. Their admins can too.
- Making a workspace:
  1. insert the row as `creating`;
  2. `CREATE DATABASE`;
  3. run the migrations;
  4. add the maker as the new workspace's owner;
  5. mark it `ready`.
  - If any step fails, the row is marked `failed`, the message says why, and the workspace can be removed.
- The sidebar shows a workspace switcher when a person belongs to more than one. It links to the other workspace's host.
- Settings → Workspaces (owner and admins of the default workspace) lists the workspaces and makes new ones. Deleting a workspace is out of scope.

## Worker and migrations

- `pnpm db:migrate` migrates the control database, then every `ready` workspace.
- `db:migrate` logs a workspace it cannot migrate and goes on, so one broken workspace does not stop the rest from starting.
- One worker process serves every workspace:
  - It runs one pg-boss per workspace database and starts a new one when a workspace becomes ready (checked every minute).
  - Each job runs inside `runInWorkspace`.
  - The minute round runs per workspace.

## Base URL

- `publicUrl(path)` (in `lib/public-ref.ts`) builds every outside link from the current workspace's base URL, in this order:
  1. its active custom domain;
  2. its subdomain;
  3. for the default workspace, `APP_URL`.
- Links stored at outside services (provider webhooks, the Zernio callback, shop webhooks) are registered with the base URL that is current when they are set up.
  - Switching a workspace to a custom domain does not re-register them. They keep working through the subdomain.
  - Settings says so, and offers to reconnect.

## Deploy

- The Postgres user in `DATABASE_URL` must be allowed to create databases (`CREATEDB`).
- A wildcard DNS record and a wildcard certificate for `*.<APP_URL host>` are needed, and the proxy must pass the `Host` header through.

## Media

Files of a workspace other than the default go under `MEDIA_DIR/<slug>/`. The default workspace keeps today's paths.

## Out of scope

- Deleting a workspace.
- Moving data between workspaces.
- Per-workspace billing (P15 is dropped).
