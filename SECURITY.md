# Security & credential handling

This server signs in to Skylight through your browser (`skylight-mcp auth
login`) and stores the resulting OAuth tokens locally, or, in the deprecated
fallback, logs in with your email and password. Treat all of the following as
secrets and never commit them:

- The credential store (`credential.enc.json` / `credential.json`) and the
  `pending-login.json` file; see README > Authentication for locations
- `SKYLIGHT_EMAIL`, `SKYLIGHT_PASSWORD`, `SKYLIGHT_TOKEN`
- Your Skylight **frame ID** (identifies your household)
- Anything captured from app traffic: HAR files, proxy dumps, bearer tokens,
  calendar IDs, or real family member names/emails
- Calendar **feed addresses** (the `webcal://` or `.ics` links behind subscribed
  calendars, such as a published iCloud calendar or a team schedule). Anyone
  holding the link can read that calendar. Every tool that prints raw
  attributes passes them through one shared redactor, so only the host is shown;
  do not paste the full address anywhere. An opt-in live test (`LIVE_TAGS=security`) runs every
  read tool against your real account and reports only tool name, kind and count of anything
  shaped like a secret. Links in text a person wrote (descriptions, notes, locations) are kept by
  design, so a feed address pasted into an event description is not redacted
  `skylight-mcp calendars add` takes a new address through a hidden prompt only. It is
  refused as an argument, never sent to a tool, and removed from any error text.

## Where credentials belong

- **Preferred:** nowhere in your config. `auth login` keeps tokens in the
  per-user credential store (macOS: AES-256-GCM, key in Keychain; elsewhere a
  `0600` file). The server refuses to fall back to plaintext if the Keychain is
  unavailable, and it only ever sends the token to `app.ourskylight.com`.
- **Local use (fallback):** in your MCP client config's `env` block, or an untracked `.env`
  file. `.env` and variants are git-ignored; only `.env.example` (placeholders
  only) is tracked.
- **Settings file:** `skylight-mcp init` saves `frameId` and `timezone` (no secret) to `config.json` in the per-user config directory, mode `0600`. Its schema is strict: any other key, including a host or URL, makes the server refuse to start, so the file cannot redirect where a token is sent. The file is read only by local entry points, never by the Worker bundle.
- **Never** hard-code credentials in source, tests, docs, or commit messages.
- Use a **unique password** for your Skylight account so a leak can't reach
  anything else.

## Guardrails in this repo

1. `.gitignore` excludes `.env*` (except `.env.example`), HAR captures, key
   files, token/state files, and the generated API types file.
2. `.githooks/pre-commit` blocks commits containing secret-looking content.
   Enable it once per clone: `git config core.hooksPath .githooks`
   (also runs `gitleaks` automatically if it is installed).
3. `.github/workflows/secret-scan.yml` runs gitleaks on every push and PR.
4. Before making the repo public, enable GitHub **secret scanning** and
   **push protection** (Settings → Code security). Both are on by default
   for public repos.

## Photo upload (local server and library)

Uploading is the one action that sends a request to a host other than Skylight's API: the file goes to
Skylight's own storage bucket on Amazon S3, the way the web app does it.

- The Skylight sign-in is never sent to S3. The request there is made on its own, signed with storage
  credentials that Skylight issues for a short time.
- Those credentials stay in memory for one upload. They are never logged, returned or put in an error.
- The host is always `{bucket}.s3.{region}.amazonaws.com`. Bucket, region and folder come from Skylight and
  are checked against a strict pattern first; anything else is refused. No redirect is followed.
- `upload_photo` exists only on the local server. It reads one file, by full path, and only if the name ends
  in .jpg or .jpeg and the contents are a JPEG, so it cannot be used to send another kind of file. Like every
  tool it runs when the model calls it: the preview and `confirm: true` are what ask for your yes.
- The file is sent unchanged, including any place and camera data in it.
- Captions come from Skylight's record of one photo, which also holds the sender's email address and a download
  token. Only the kind, day and caption are taken from it.
- The photo tools and the library never return a link to a picture. Skylight's links are signed and open the
  photo for anyone who has one.

## Photo export (CLI)

`skylight-mcp photos export` reads the photo feed through the same pinned-host client as every
other call, then downloads each item from the signed link Skylight returns. Those downloads go
out with no Authorization header and no cookies (the link is the permission), and only over
https. The links are CloudFront canned-policy signatures: one exact file each, about a week's
validity, no listing. They are treated as secrets while valid: they are never printed, logged, or
written to `manifest.json` or `index.html`, and an error that contains a link has it replaced
before it is shown. File names are built from Skylight's numeric id and a date, never from
server text. The gallery page carries a Content-Security-Policy that allows no scripts and no
remote loads, and captions are HTML-escaped. It is not an MCP tool, not on the hosted Worker and
not in the library entry.

## Library entry (experimental)

The package root (`dist/lib.js`) is the only importable module; `exports` lists nothing else. What an importer can rely on, each checked by `tests/library-importer.test.ts` against the packed package:
- The API host is pinned in code. There is no host, base URL or fetch option, and an unknown option is refused. Every request carries the token to `app.ourskylight.com` only.
- Results are plain objects built field by field. Event uids, owner and invited emails, calendar and account ids, subscription feed addresses and email-shaped calendar labels never appear in them by default. One opt-in exception: an importer that passes `labels: "as-is"` to `createSkylight` gets a source calendar's own label unchanged, an address included, in `calendar.sources()` and the create preview's `calendar.label` only. It never adds the calendar's source id or account, it is off unless asked for, and the importer then owns where the address is shown. This holds for profile and label names too: `profiles.list`, `labels.list` and the names on events share one redaction (an email-shaped name becomes `Calendar`).
- A meal's `description` and `note`, like an event's notes and location, are text a person wrote and are returned as stored: a link or feed address pasted there is not redacted (the same by-design rule as for the MCP tools). An importer should show them as plain escaped text and never fetch or open a link in them. Meal profile names share the email-shaped-name redaction with `profiles.list`. Meal writes (`meals.create`, `update`, `delete`) take only typed fields: no URL, no feed address and no raw JSON; ids go into request paths only after being checked as numeric, dates as real calendar dates; Skylight's response text is never returned in an error; each commit re-reads the meal, refuses on a changed `version`, and reads back after writing.
- Exactly two functions on the package root accept an address: `calendar.previewAddFeed` and `calendar.addFeed`, which take a subscribed calendar's address (since 1.30.0; an exception David approved on 2026-12-04 for Mantel's "Add a calendar" page). The address is sent to one place only, the body of Skylight's add call on the pinned host, so the feed's host is never contacted by the library and no option can redirect it. It is never returned (a feed shows only its scheme and host), never logged, and never in an error: refusals use fixed sentences that do not repeat it, and Skylight's response text (which can echo it) is never passed through. Matching a link against feeds already synced (any of its `webcal://`, `webcals://`, `https://` or `http://` forms counts as the same feed) is done in memory against Skylight's stored copy, which is never returned either. `tests/library-importer.test.ts` ("library calendar feeds") checks every return value, thrown error and log line for the address, and every request for it outside that one body, and the checks were mutation-tested. Before anything is sent, the address is checked locally (since 1.33.0 also refusing a `user:pass@` link, so an account password is never handed to Skylight, which stores and echoes the link, and refusing hosts only a local network can reach, so the library never asks Skylight's servers to fetch a private or loopback address); a refusal carries `addressReason`, a fixed name that contains no part of the address. Residual risk: the importer holds the address before calling, and its own logs, forms and storage are its responsibility. The other feed functions (`previewRemoveFeed`/`removeFeed`, `previewSetFeedPeople`/`setFeedPeople`) take a calendar id only and refuse account calendars.
- No other function on the package root accepts a URL, and none manages an account calendar, deletes a label, or logs in. Since 1.35.0 the root also writes chores (one-off create, weekly routine create, marking a day done, delete), rewards and Task Box templates (create, delete) and messages (create, update, delete); since 1.36.0 also chore edits and skips, and lists and their items (create, update, delete; deleting a list takes everything on it, and `lists.deleteItems` takes up to 200 named items, all or nothing); since 1.37.0 also reward edits, redeeming and star balances (never below zero), and messages at a set time or every week. A chore's scope is decided from what Skylight says about the chore, never from the shape of its id. A message shows on every device as soon as `messages.create` runs and cannot be unseen, and an empty recipient list is refused rather than sent to everyone. These take typed fields only, ids are checked as numeric before they reach a path, a message's signed audio link is never returned, and `tests/library-household.test.ts` checks them against a stateful stand-in for Skylight. The label delete stays out because an importer may run on a Worker, where the MCP server does not offer it either. The other writes are calendar events (`calendar.previewCreate`/`create`, `previewUpdate`/`update`, `previewDelete`/`delete`) and meals (`meals.previewCreate`/`create`, `previewUpdate`/`update`, `previewDelete`/`delete`, Skylight Plus). All of these can delete, each only through a preview/commit pair that re-checks a `version` against a fresh read. Unlike the hosted MCP server there is no allowlist or `confirm` flag here: an importer decides when to commit, so its own user-facing yes is the gate. The meal writes also reach a meal that was edited on its own (a detached occurrence), which the MCP tools still refuse. Calendar-event writes: typed fields only, unknown fields refused, sent through the same pinned client. Update and delete take an event id, its date and a version from a read; a subscribed (feed) event or one Skylight marks not editable is refused, and a repeating event needs an explicit scope. A Google calendar is chosen by its `calendar.sources()` id; its address and account id are read inside the call, sent only to Skylight and never returned or put in an error. Write errors use the library's own wording and never include Skylight's response text (the HTTP client's error message carries it, so every write error is mapped). The included calendar-account records (which hold an email) are never read.
- Importing the module starts nothing and does not read `process.argv`.
- A refreshed credential that cannot be saved ends the call with `CredentialSaveError` and is dropped from memory, so no session runs on a token a restart could not recover. Neither the error nor the log line includes the store's own error text, which could contain the credential. This applies to the local server too: a Keychain write failure during refresh now fails the request and asks for a new sign-in.
- The setup entry (`/setup`) is the only other importable module. It signs in with the browser-paste flow (PKCE S256, state check, a pending sign-in that works once and for ten minutes) and writes the credential straight into the importer's store: no function returns a token, the verifier or the code. It accepts exactly one address, the pasted Skylight redirect (pinned web origin, path `/welcome`, no user info, no other port); anything else is refused before any request and never echoed. Errors use the library's own wording, never Skylight's response text. It is not an MCP tool and is not reachable from either MCP server.
Limit: an importer holds a live bearer token and can do whatever the token allows. These guards stop accidents and token leakage, not a malicious importer. The setup entry cannot know who calls it: an app must protect its own setup page.

## Hosted server (Cloudflare Workers)

> [!CAUTION]
> **Access this server grants.** A connected hosted client can create, edit and delete anything in the
> Skylight frame, including events on every Google calendar synced to it (the shared family calendar
> and any family member's personal calendar alike). Those changes are made at Google, for the calendar's
> owner and everyone who shares it, and cannot be undone from here. Google attributes them to the
> account connected to Skylight, so they look like that person's own edits. The server cannot tell a shared
> calendar from a personal one unless you configure it to. Treat the connection like write access to
> all of those calendars.

- `.dev.vars` (local secrets for `wrangler dev`) and `.wrangler/` are
  git-ignored and blocked by the pre-commit hook.
- `SETUP_PASSPHRASE` is a Worker secret (`wrangler secret put`), never a
  `vars` entry in `wrangler.jsonc`.
- The Worker stores Skylight tokens only inside OAuth grant props, which
  workers-oauth-provider encrypts; it keeps no plaintext credential anywhere.
- The hosted tool set excludes `upload_photo` and every `delete_*` tool except an explicit
  allowlist (`HOSTED_DESTRUCTIVE_ALLOWLIST` in `src/worker/mcp.ts`). Each allowlisted delete is
  preview-first and needs `confirm: true`. `delete_source_calendar` and `delete_label` are local-only.
- **Calendar deletes reach other people.** `delete_calendar_event` can delete events synced from a
  Google calendar, and any scope of a repeating event (`one`, `future` or `all`, which removes the
  whole series). A delete there is also made at Google, for everyone who shares that calendar, and
  cannot be undone from this server. The only gates are the preview, `confirm: true` (a parameter
  the calling model sets; the server does not require a separate preview call first, and some
  clients, Claude Duet included, do not ask a person before a destructive tool call) and the
  10-deletes-an-hour limit. Subscribed-feed events are read-only and always refused. If that
  trade-off is wrong for you, remove `delete_calendar_event` from `HOSTED_DESTRUCTIVE_ALLOWLIST`.
- **Change limit and log.** Every non-read tool call counts against a limit of 60 changes and 10
  deletes per hour (previews and failures included). Over the limit the call is refused and nothing
  is changed. Each attempt logs one line to stderr: tool name, effect, outcome, the running count
  and where it is counted (`limiter`), never arguments, text or ids. On the hosted Worker the count
  lives in a Durable Object (`WRITE_LIMITER`, one per Skylight frame), so it persists across
  requests and restarts and is exact under concurrent calls. If the Durable Object cannot be
  reached, the change is refused: a safety control that is down does not become permission.
  Limits of this control: it is a backstop against a runaway loop, not an authentication control
  and not a billing quota. A Worker deployed with a config from before 1.13.1 has no
  `WRITE_LIMITER` binding; it still runs, but counts in memory, which does not limit across
  requests (version 1.13.0 shipped that way and the limit never applied on the Worker). Such a
  Worker says `"limiter":"memory"` in every log line. Check for `"limiter":"durable"` and a count
  that rises (1, 2, 3) after you deploy. Cloudflare logs must be enabled to keep the lines.
- The setup passphrase form has no attempt limit in code. Use a long random passphrase (20+
  characters from a password manager; the code enforces 12 as a floor). A Cloudflare WAF
  rate-limiting rule does not help here: those rules belong to a zone you own, and the Worker is
  served from `workers.dev` with no zone. Options if you need an attempt limit: a Workers
  rate-limiting binding called from the passphrase step (code change, approximate and per
  location), or a custom domain on your own zone plus a WAF rule. Not built: the passphrase only
  lets someone link their own Skylight account through your Worker, and does not expose your data.
- Anyone who finds the URL can reach the consent page but cannot link an
  account without the passphrase, and a linked account only ever grants
  access to the Skylight account whose sign-in was pasted.

## Breakage canary (container)

`canary/` and the `Dockerfile` hold a one-shot read-only check meant to be run from a host
scheduler (`docker exec ... --once`). Security properties, each with a test where code can show it:

- It signs in with its own credential (`skylight-mcp auth login` inside the container). On Linux
  that is the file store: an unencrypted 0600 file, so the folder it lives on must be private,
  and the sign-in is the full Skylight login, not a read-only one. Use a dedicated sign-in so it
  can be revoked on its own, and never share a credential between apps (refresh tokens rotate).
- The only host that receives the token is the pinned Skylight origin; a test records every
  request and checks that.
- Output is a fixed vocabulary (check ids and reason words). Nothing Skylight returns is copied
  into it, and no credential is printed.
- Only the library's read methods are used. The container opens no ports, sends no network
  traffic of its own, and registers no tools. Alerting is the host scheduler's job.

## Generated API types

`src/api/generated-types.ts` is produced from an OpenAPI spec that was built
from real traffic captures, and the generator can embed real sample values
(emails, calendar IDs). It is not used at runtime, is git-ignored, and must
not be committed. If you regenerate it, keep it local.

## If a secret is committed

1. **Rotate it immediately** (change your Skylight password; tokens expire on
   re-login).
2. Remove it from history (`git filter-repo`) — deleting it in a new commit is
   not enough, especially once the repo is public.
3. Force-push and ask collaborators to re-clone.
