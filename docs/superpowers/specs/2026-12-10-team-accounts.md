# P12: team accounts

Inboxmill has had exactly one account, the owner. P12 lets the owner invite other people, gives each person a role, lets anyone reset a forgotten password, and shows who did what.

## Roles and permissions

| Permission | What it covers | owner | admin | editor | viewer |
| --- | --- | --- | --- | --- | --- |
| `view` | every page, reading only | ✓ | ✓ | ✓ | ✓ |
| `edit` | drafts of campaigns, flows, forms, posts; contacts, filters, topics, media, templates, imports, test emails | ✓ | ✓ | ✓ | |
| `send` | anything that reaches people or spends money: start, schedule, pause or stop a campaign; turn a flow or form live; publish or reply on social; boosts; ad audiences; approve or decline what agents ask for | ✓ | ✓ | | |
| `manage` | Settings (connections, mail, domains, shop, keys, webhooks, Janus, brand), contact export, the team, the activity log | ✓ | ✓ | | |

- There is exactly one owner. The database holds that with a partial unique index on `role = 'owner'`.
- An admin can do everything except change or remove the owner, or make someone owner.
- Nobody can change their own role or remove themselves.

## Data

- `user.role` is `text not null default 'viewer'`. The migration sets the one existing account to `owner`, so the live instance keeps working without a data move.
- The `user_only_one` index is dropped and replaced by `user_one_owner` (unique, only where `role = 'owner'`).
- New table `invitations`: `id`, `email`, `role` (admin, editor, viewer), `token_hash` (unique), `invited_by` (user id), `expires_at` (7 days), `accepted_at`, `revoked_at`, `created_at`.
  - Only the SHA-256 of the token is stored. The link is shown once and also emailed through the active mail provider when one is connected.

## Sign-up

- The public sign-up endpoint stops creating accounts. Accounts are made only by Inboxmill's own server code, in one of two ways:
  - **setup** makes the first account, the owner;
  - **accepting an invitation** at `/invite/[token]`: the person gives a name and a password, and the email is fixed by the invitation.
- The code says which of the two it is doing through an `AsyncLocalStorage` value. Better Auth's `user.create.before` hook refuses any create without one.
- The `after` hook does two things:
  - It sets the role. If the invitation was taken at the same moment, or the owner slot is already filled, it deletes the new account and refuses.
  - It marks the invitation accepted, with a conditional update.

## Checks

- `requireUser(permission)` in `lib/session.ts`:
  - It returns `{ id, email, name, role }`.
  - With no session, it redirects to sign-in (or to setup on a fresh install).
  - It throws `NotAllowed` when the role lacks the permission.
- `requireOwner` is removed. Every call site gets the permission from the table above.
- Pages need `view`. The Settings page shows its panels only with `manage`; everyone else sees just the Team list.
- Route handlers check the same way: export needs `manage`, media upload `edit`, Janus chat `edit`.
- The client gets `can(permission)` from a `RoleProvider` in the app layout. It hides buttons the person cannot use. The server checks stay the real guard.
- The MCP `send_test` tool sends to the owner (`role = 'owner'`), not to the oldest account.

## Passwords

- **Forgot password:** `/forgot-password` → Better Auth `requestPasswordReset` → `sendResetPassword` sends the link through the active mail provider. With no provider, it says to ask the owner, or to run the script.
  - The page always gives the same answer, so nobody can find out which addresses have accounts.
- **New password:** `/reset-password?token=…` sets it, and revokes the person's other sessions.
- **Without email:** `pnpm tsx scripts/reset-password.ts <email>` reads a new password from stdin and sets it directly, using Better Auth's own hash.

## Activity log

- These actions are recorded through `recordAudit`:
  - `member.invited`, `member.joined`, `member.role`, `member.removed`, `invitation.revoked`, `password.reset`;
  - everything that was already recorded.
- Settings → Activity (`manage` only) shows the latest 200 entries: when, who (the person's name, the agent key's name, or "Inboxmill"), what, and the summary.

## Out of scope

- Transferring ownership.
- SSO.
- Per-person notification settings.
- Two-factor sign-in.
