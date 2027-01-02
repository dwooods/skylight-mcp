# Skylight MCP Server

An MCP (Model Context Protocol) server for the Skylight Calendar. Lets Claude
(including Claude Duet, via the hosted mode) read and plan against your family
calendar, chores, lists, meals and rewards.

> **Unofficial.** This project is not affiliated with or endorsed by Skylight.
> Skylight has no public API; this talks to the same private endpoints their
> own apps use, discovered by observing app traffic. It can stop working or be
> blocked at any time, without notice. Use it with your own account, at your
> own risk, and keep request volume modest.
>
> Sign-in reuses the Skylight mobile app's own OAuth flow: it presents the app's
> client ID (`skylight-mobile`) and redirect, because Skylight issues no client
> of its own to third parties. Skylight's
> [Terms of Service](https://myskylight.com/tos/) prohibit access by means other
> than its supported interfaces and reverse engineering (§5.4), and let Skylight
> suspend accounts with or without cause (§16). Using this project is a risk to
> the Skylight account you sign in with, not only to the integration.
>
> Forked from [TheEagleByte/skylight-mcp](https://github.com/TheEagleByte/skylight-mcp)
> (MIT). The sign-in and credential-store design follows
> [kamilio/skylight-calendar-agent](https://github.com/kamilio/skylight-calendar-agent)
> (MIT). See `THIRD_PARTY_NOTICES.md`.

## Features

- **Calendar**: read events and connected calendars; create, update and delete events
- **Planning**: one-call week overview, overlap detection, free-slot search, bulk meal planning
- **Meals** (Plus): see, add, rename, move and delete scheduled meals; browse and edit recipes
- **Messages** (Plus): read, send now or at a set time (once or weekly), edit and delete messages on the frame
- **Chores and tasks**: read, create, update and delete chores; add to the task box
- **Lists**: read, create, update and delete lists and items
- **Family**: read profiles, devices and household info
- **Rewards** (Plus): read stars and rewards; create, update, redeem, undo and delete; give or take stars

See [What is supported](#what-is-supported) for what is tested, what is not, and
what the hosted server leaves out.

## Quick Start

You need Node 20+, a Skylight account, and an MCP client (Claude desktop, Claude
Code, or any other). Nothing to clone or build. Run the `npx` commands from any
normal folder, **not from inside a clone of this repo** (see Troubleshooting).

**Do I need the hosted server?** Probably not. The steps below give you the
*local* server: it runs on your own computer while your MCP client is open and
exposes every tool. The *hosted* server (a Cloudflare Worker) is optional. You
only need it if Claude Duet or Claude on another device has to reach Skylight
when this computer is off. It means cloning the repo, a free Cloudflare
account, `npx wrangler login`, `npm run worker:setup`, and a second sign-in,
and it exposes read and write tools plus a short list of deletes (chores, lists, list items, rewards, recipes, meal sittings, messages; not calendar events). Do the local
setup first; see
[Hosted server (Claude Duet, Claude on other devices)](#hosted-server-claude-duet-claude-on-other-devices)
if you need it later.

### 1. Run the setup

```bash
npx -y @davidwoods/skylight-mcp init
```

`init` asks for your timezone (it offers the one your computer uses), runs the
browser sign-in, finds your frame from your account, saves the frame ID and
timezone to a small settings file, runs `doctor`, and prints the lines to paste
into your MCP client. If your account has more than one frame it asks which;
if it cannot list frames it asks for the number from the address bar
(`https://ourskylight.com/my-skylight/<number>`; see
[Finding your Frame ID](#finding-your-frame-id)).

The sign-in works like this: `init` prints a Skylight URL and offers to open it:
press Enter and your browser opens it (or open the URL yourself). Sign in there. The browser bounces through
`https://ourskylight.com/welcome?code=...` and on to the home page too fast to
copy. Get the link from your browser history: `Cmd-Y` (Mac) / `Ctrl-H` (PC),
search `welcome?code`, right-click the Skylight result dated today (top of the
list; older ones are earlier sign-ins and will not work), Copy link address,
and paste it when `init` asks. Your password never touches this program; only
the resulting OAuth tokens are stored, encrypted with a key in the macOS
Keychain (plain `0600` file on Linux/Windows). macOS may ask once to allow
Keychain access. If the Keychain is unusable, `init` stops; it never falls back
to plaintext on macOS.

The settings file holds the frame ID and timezone only: no token, no host.
It lives in `~/Library/Application Support/skylight-mcp/config.json` (macOS),
`%APPDATA%\skylight-mcp\config.json` (Windows) or
`~/.config/skylight-mcp/config.json` (elsewhere), mode `0600`, and an
unrecognised key makes the server refuse to start. Environment variables
(`SKYLIGHT_FRAME_ID`, `SKYLIGHT_TIMEZONE`) override it. Run `init` again to
change either value.

### 2. Add to your MCP client

**Claude desktop** (Settings → Desktop app → Local MCP servers → Edit config; older versions: Settings → Developer → Edit Config), or any client that uses `mcp.json`:
```json
{
  "mcpServers": {
    "skylight": {
      "command": "npx",
      "args": ["-y", "@davidwoods/skylight-mcp"]
    }
  }
}
```

**Claude Code:**
```bash
claude mcp add skylight -- npx -y @davidwoods/skylight-mcp
```

Restart the client fully (Cmd-Q on Mac), then ask it "what's on the family
calendar this week?"

### 3. Check it any time

```bash
npx -y @davidwoods/skylight-mcp doctor
```

`doctor` checks Node, the frame ID, the timezone, your sign-in and one real call
to Skylight, and says what to fix. It never prints tokens or your frame ID.
Add `--offline` to skip the network call.

### What you can sync, and what this server can do

Skylight's **Sync Calendar** screen offers these. From the app's screen; the "this server" column is what changes here.

| Option in Skylight | Add it | Manage it with this server |
| --- | --- | --- |
| Calendar URL (team, school, league, iCloud published calendar) | `skylight-mcp calendars add`, or in the app | Rename, link to profiles, remove, list |
| Google, Outlook/Hotmail/Live, iCloud account, Cozi, TeamSnap | Sign in inside the Skylight app (cannot be done here) | List only |
| US Holidays, Individual Events | In the app | List only |

Calendars from a subscription link are one-way: Skylight reads them and cannot write back.

### Add a team, school or league calendar

```
npx -y @davidwoods/skylight-mcp calendars add
```

Paste the calendar's address when asked (the link ending in `.ics`, or starting with
`webcal://`). Nothing is shown as you paste, and the address never goes into your
shell history, a chat, or a log: it is a secret, because anyone with the link can
read that calendar. Skylight fetches the feed itself, names the calendar from it, and
the events appear on your frame. This is a command and deliberately not an MCP tool.
To stop syncing one, ask your assistant to remove it (`delete_source_calendar`, which
previews first), or remove it in the Skylight app. Google, Outlook, iCloud and Cozi
accounts are connected in the Skylight app, not here.

### Export your photos

```
npx -y @davidwoods/skylight-mcp photos export
```

Downloads every photo and video in your Skylight feed (Plus) to `~/Pictures/skylight-export`
(choose another folder with `--out <folder>`): the files in `files/`, a `manifest.json` (id,
date, file name; captions are not in the feed, so they come out empty), and an `index.html` gallery you can open in a browser. Read-only on
Skylight. Run it again to pick up new items: files already there are skipped, and an interrupted
run resumes. Skylight keeps display copies (about 1200x1600), not your camera originals.
This is a command and deliberately not an MCP tool. The Skylight sign-in is sent only to
Skylight's API host, never to the photo storage host.

How Skylight serves the files: each photo's download link is a CloudFront signed URL that works
for that one file only (changing the path, the size or the signature gets Access Denied, and the
storage can't be listed) and expires after about a week (observed 2026-12-18: an `Expires` on a
round boundary a few days out). After that the link is dead, but the photo is not: every read of
the feed hands out fresh links. So the command never keeps a link; each run reads the feed again
and downloads straight away, and the files it saved are yours and never expire. Until it
expires, anyone holding a link can open that photo, so the command never prints or saves one.
Don't paste them into chats or issues.

### Manual setup (without `init`)

If you would rather not use `init`, or it fails, set the two values yourself
and sign in with the lower-level commands. Find your frame ID as above; the
timezone is an IANA name such as `America/Chicago` and **must be set**: it
defaults to `America/New_York`, and event times come out wrong anywhere else.

```bash
# macOS / Linux
export SKYLIGHT_FRAME_ID=your_frame_id
export SKYLIGHT_TIMEZONE=America/New_York
# Windows PowerShell:  $env:SKYLIGHT_FRAME_ID="your_frame_id"; $env:SKYLIGHT_TIMEZONE="America/New_York"
npx -y @davidwoods/skylight-mcp auth login
npx -y @davidwoods/skylight-mcp auth complete   # then paste the welcome?code= link
```

Terminal variables are not inherited by your MCP client. Put them in the
client's `env` block instead:
`"env": {"SKYLIGHT_FRAME_ID": "your_frame_id", "SKYLIGHT_TIMEZONE": "America/New_York"}`
(Claude Code: `-e SKYLIGHT_FRAME_ID=... -e SKYLIGHT_TIMEZONE=...`).
`auth status` and `auth logout` do what they say.

### From source (contributors)

```bash
git clone https://github.com/dwooods/skylight-mcp.git
cd skylight-mcp && npm install && npm run build
node dist/index.js auth login    # same steps as above, using node dist/index.js
```

In the client config use `"command": "node", "args": ["/path/to/skylight-mcp/dist/index.js"]`.

### Windows (partly verified)

Verified on one Windows machine (Node 24): `npx` runs the package, `doctor --offline`
works, `auth login` and `auth complete` finish the real sign-in, the credential is
saved to `%APPDATA%\skylight-mcp\credential.json`, and the Claude desktop app runs the
server from the config below and reads real calendar data. **Not yet verified:**
`doctor`'s Skylight check on Windows (it was broken on every platform in 1.7.0 and is
fixed in 1.8.0), the live test suite, and `worker:setup`.

- `npx` is a `.cmd` file on Windows, so in a client config use
  `"command": "cmd", "args": ["/c", "npx", "-y", "@davidwoods/skylight-mcp"]`.
- Set variables in PowerShell like this, then run the command on the next line:
  `$env:SKYLIGHT_FRAME_ID="your_frame_id"; $env:SKYLIGHT_TIMEZONE="America/New_York"`.
- In Windows Terminal you can hold Ctrl and click the sign-in URL. In the history
  search, right-click the result dated today and choose Copy link address.
- `photos export` saves to `C:\Users\<you>\Pictures\skylight-export` by default. If
  OneDrive backs up your Pictures folder, File Explorer's Pictures is
  `C:\Users\<you>\OneDrive\Pictures`, so point it there:
  `--out "$env:USERPROFILE\OneDrive\Pictures\skylight-export"`. The command prints the
  folder it uses. Not yet run on Windows.
- The sign-in is stored **unencrypted** in `%APPDATA%\skylight-mcp\credential.json`.
  There is no Keychain equivalent wired in, and Windows ignores Unix `0600`
  permissions. Only your Windows user profile protects it.

### Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| `'skylight-mcp' is not recognized` (Windows) or `skylight-mcp: command not found` | You ran `npx` from inside a clone of this repo, so npx tried to run the local project, whose command is not linked. `cd` to any other folder and run it again. From a clone, use `node dist/index.js` instead. |
| Server fails to start, mentions configuration | No frame ID: run `init` (or `doctor` to see what is missing). An invalid settings file also stops the server; `doctor` names the problem. |
| "Not signed in" | Run `auth login` then `auth complete`. Logins expire after 10 minutes. |
| macOS Keychain error | The server refuses to fall back to plaintext. Unlock the Keychain or allow access when prompted. |
| Events show at the wrong hour | `SKYLIGHT_TIMEZONE` unset (defaults to New York). Set your zone. |
| Tools missing after an update | Fully quit and reopen the client; it caches the tool list. For a hosted connector use its "Refresh tools list". |
| Worked yesterday, fails today | Skylight has no public API and may have changed. Run `doctor`, then check the issues. |

To find out before it bites, run the [breakage canary](canary/README.md) weekly from a host scheduler (optional, Docker). It reads five things through the library entry and exits non-zero when one changes shape; your scheduler does the emailing.

### First five things to ask Claude

Once `doctor` is clean, try these in order. The first three only read. The last two show how the write guards work, so you see them before anything lands on your Skylight display.

1. **"What's on our family calendar this week?"** Reads events (`get_calendar_events`). If times are off by hours, your `SKYLIGHT_TIMEZONE` is wrong.
2. **"Give me an overview of the week and point out any conflicts."** One call that merges events, chores, meals and lists (`get_week_overview`, `find_conflicts`).
3. **"When are we all free for 90 minutes on Saturday?"** Finds gaps around the fixed events (`find_free_slots`).
4. **"Plan dinners for Monday to Thursday, but do a dry run first."** Shows what would be written and which slots are already filled (`plan_week_meals`). Nothing is written until you say so, and filled slots are never overwritten. Needs Skylight Plus.
5. **"Draft a message to everyone saying dinner is at 6, but don't send it yet."** The send tool previews the exact text and posts nothing until Claude is told to confirm. Messages show on your display, so say yes only when you mean it.

If a tool you expected is missing, see the [Troubleshooting](#troubleshooting) table, and check "What is supported" for tools that are local-only or Plus-only.

### Instructions for AI

Copy this into your AI's custom instructions or system prompt:

> You have access to the Skylight MCP server. Skylight is a smart family calendar display that shows calendars, chores, grocery lists, meals, and rewards. Use the Skylight tools to help manage family schedules and organization.
>
> Tips:
> - Call `get_family_members` before assigning chores to get member names
> - Grocery items default to the main grocery list if no list specified
> - Dates accept "today", "tomorrow", day names, or YYYY-MM-DD format
> - Some tools (rewards, meals, photos) require Skylight Plus subscription

## Prerequisites

- Node.js 20+
- A Skylight account with an active subscription
- Your Skylight Frame ID (see [Finding your Frame ID](#finding-your-frame-id))

## Authentication

Sources are tried in this order:

1. **`SKYLIGHT_TOKEN`** - an explicit token in the environment, if set.
2. **Stored OAuth credential** (recommended) - created by `skylight-mcp auth login`
   / `auth complete`. The access token is refreshed automatically; refresh tokens
   rotate and the rotated token is persisted.
3. **`SKYLIGHT_EMAIL` + `SKYLIGHT_PASSWORD`** (deprecated) - the server replays
   Skylight's web login form itself. This works but puts your password in your
   MCP client config in plaintext. Prefer the browser sign-in above.

If none is present the server fails with instructions rather than starting.

The browser sign-in is the mobile app's flow, not one Skylight offers to third
parties: the server opens Skylight's own sign-in page with the app's client ID
(`skylight-mobile`), PKCE (S256) and a state check, and you paste back the
`ourskylight.com/welcome` address it lands on. Your password never reaches this
project. Skylight could change or block this flow at any time.

Where the credential lives:

| Platform | Location | Protection |
|----------|----------|------------|
| macOS | `~/Library/Application Support/skylight-mcp/credential.enc.json` | AES-256-GCM; key in Keychain (`skylight-mcp.encryption-key`) |
| Linux / other | `$XDG_CONFIG_HOME/skylight-mcp/credential.json` (default `~/.config/skylight-mcp/`) | `0600` file in a `0700` directory, no encryption |
| Windows | `%APPDATA%\\skylight-mcp\\credential.json` | Not encrypted. Windows ignores `0600`; only your user profile's own permissions protect it. Untested, see below. |

If the Keychain is unavailable on macOS the server refuses to read or write the
credential; it never silently downgrades to plaintext.

### Finding your Frame ID

The frame ID is the household identifier. The easy way: after signing in, the
Skylight web app lands on `https://ourskylight.com/my-skylight/<number>`. That
number is your frame ID. Treat it as a secret.

The hard way, if that URL doesn't appear:

1. Use a proxy tool ([Proxyman](https://proxyman.io/), [Charles](https://www.charlesproxy.com/), or [mitmproxy](https://mitmproxy.org/))
2. Capture any API request from the Skylight app
3. Look at the URL path: `/api/frames/{frameId}/...`
4. Example: `/api/frames/abc123/chores` → frame ID is `abc123`

## Configuration

| Variable | Required | Description |
|----------|----------|-------------|
| `SKYLIGHT_TOKEN` | No | Explicit API token; overrides the stored credential |
| `SKYLIGHT_AUTH_TYPE` | No | `bearer` (default) or `basic` (only with `SKYLIGHT_TOKEN`) |
| `SKYLIGHT_EMAIL` | No (deprecated) | Fallback email/password login |
| `SKYLIGHT_PASSWORD` | No (deprecated) | Fallback email/password login |
| `SKYLIGHT_FRAME_ID` | Yes, unless saved by `init` | Your household frame ID; overrides the settings file |
| `SKYLIGHT_TIMEZONE` | No | Default timezone; overrides the settings file (default: `America/New_York`) |

### Auth Notes

- The API host is pinned to `https://app.ourskylight.com`. No environment
  variable or `.env` file can redirect requests (and the bearer token) elsewhere.
- `auth logout` deletes the local credential only; Skylight has no public way to
  revoke a session, so change your password if a credential may have leaked.
- Skylight has no official API. This uses the same OAuth client the Skylight
  app uses, and it may break or be blocked at any time.

## Hosted server (Claude Duet, Claude on other devices)

The same code also runs as a remote MCP server on Cloudflare Workers, which is
how Claude Duet (and any Claude client that can't reach your Mac) connects.
One Worker is both the OAuth authorization server Claude talks to and the MCP
resource server. Signing in is the same browser-paste flow as the CLI; your
Skylight password never reaches the Worker, and the Skylight tokens are kept
encrypted in the OAuth grant, not in a database you manage.

> [!CAUTION]
> **The hosted server can change and delete things other people own.** Whoever (or whatever) holds the
> connection can create, edit and delete anything in the connected Skylight frame, including events
> on every Google calendar connected to it, not only the shared family one. That includes another
> person's personal Google calendar if it is connected to Skylight: a delete or edit there is made at
> Google, shows on their phone, and cannot be undone from this server. Google records the change
> as made by the account that is connected to Skylight, not by you or by the AI. Deleting a repeating event
> with scope `all` removes the whole series, past and future. Claude Duet does not ask before a
> destructive tool call, and the preview step is a parameter the model sets, not something the server
> enforces. Limits that do hold: 60 changes an hour, at most 10 of them deletes, and events from
> subscribed feeds are read-only. Check which calendars your frame syncs (`get_source_calendars`)
> before you connect a client you do not supervise, and remove `delete_calendar_event` from
> `HOSTED_DESTRUCTIVE_ALLOWLIST` if that is more access than you want to give.

### Which tools the hosted server exposes, and why

The hosted server registers all **read and create/update tools**, plus these
deletes: `delete_chore`, `delete_list`, `delete_list_item`, `delete_reward`,
`delete_recipe`, `delete_meal_sitting`, `delete_task_box_item`, `delete_message` and
`delete_calendar_event` (events created in Skylight or on a Google calendar, repeating ones with an explicit scope, and occurrences edited on their own; never subscribed feeds). It does **not**
register `delete_source_calendar`, `delete_label`, `delete_completed_list_items`,
`delete_recipe_with_meals`, `delete_photos`, `delete_album` or `upload_photo`. The local (stdio) server
registers everything. This is a deliberate choice, not a limitation of the Worker:

- The hosted server is what Claude Duet drives proactively, sometimes
  unattended. Every allowlisted delete previews and deletes nothing unless
  `confirm: true`. That flag is set by the model, not by a person: the server
  cannot tell whether anyone said yes, and some clients do not prompt before a
  tool runs. The model is meant to show the exact target and wait for a yes, and
  it can be told to in its instructions, but nothing here enforces it. The
  server's hard limits are the write limiter (60 changes an hour, at most 10
  deletes) and the fixed allowlist.
- `delete_source_calendar` (removing a synced calendar) and adding a feed stay
  local-only: a feed address is a secret and a wider, rarer change than deleting
  one event.
- `upload_photo` reads a file on your computer, which the Worker cannot do.
- `delete_recipe_with_meals`, `delete_photos` and `delete_album` stay local-only:
  the delete limit counts calls, and one call of these can remove a lot at once.

The allowlist is one list, `HOSTED_DESTRUCTIVE_ALLOWLIST` in
`src/worker/mcp.ts`. Add or remove a tool name there and redeploy. To allow
every delete set `HOSTED_EFFECTS` to `["read", "write", "destructive"]` in the same
file; `upload_photo` stays local either way. Every tool's classification lives in
`src/tools/registry.ts`, so you can also carve out a profile of your own
(read-only, for example, is `["read"]`).

If you run both servers in the Claude desktop app, Claude sees two sets of
mostly duplicate tools and may use either for writes. Disable the local one
in Settings → Connectors when you do not need photo uploads or the local-only deletes, or
say "use the local Skylight server" when you do.

### Deploy (once)

You need a free Cloudflare account. From a clone of this repo:

```bash
npm install
npx wrangler login
npm run worker:setup        # add -- --dry-run first to see the steps
```

`worker:setup` creates your KV namespace, writes a gitignored
`wrangler.local.jsonc` with your real ID (the committed `wrangler.jsonc` keeps a
placeholder, so nothing account-specific can be committed), asks you for a
sign-in passphrase, deploys, sets `WORKER_URL`, deploys again and prints the
connector URL. Re-deploy later with `npm run worker:deploy:local`.

**Upgrading a Worker deployed before 1.13.1:** add the change counter to your
`wrangler.local.jsonc` (a new setup gets it automatically), then deploy:

```jsonc
"durable_objects": { "bindings": [{ "name": "WRITE_LIMITER", "class_name": "WriteLimiter" }] },
"migrations": [{ "tag": "v1-write-limiter", "new_sqlite_classes": ["WriteLimiter"] }],
```

Without it the Worker still runs, but its change limit counts in memory and
limits nothing across requests. After a deploy, make a change and look for
`"limiter":"durable"` in the Worker's logs.

Doing it by hand instead:

```bash
cp wrangler.jsonc wrangler.local.jsonc            # gitignored: your real IDs live only here
npx wrangler kv namespace create OAUTH_KV         # paste the id into wrangler.local.jsonc, not wrangler.jsonc
npx wrangler secret put SETUP_PASSPHRASE -c wrangler.local.jsonc   # 12+ chars; required to link an account
npm run worker:deploy:local                       # prints the Worker's URL
npx wrangler secret put WORKER_URL -c wrangler.local.jsonc   # paste that URL (origin only, no path)
npm run worker:deploy:local
```

`WORKER_URL` must be exactly the public origin of the Worker; every token is
bound to it. It is a secret rather than a `vars` entry so the server's
address is not published with the source.

### Connect from Claude

In Claude (or Duet) → Settings → Connectors → Add custom connector:

- Name: `Skylight`
- URL: `https://skylight-mcp.<your-subdomain>.workers.dev/mcp`

Claude opens the consent page. Enter the setup passphrase, your frame ID and
timezone, then follow the two-step Skylight sign-in and paste the redirect
URL. Connectors are shared across your Claude account, so Duet sees it too.

The server also serves `/setup` (these steps, for the host it runs on) and
`/version` (just the version number, handy for confirming a redeploy took).

### What is stored where

| Thing | Where | Protection |
|---|---|---|
| Skylight access + refresh tokens | OAuth grant props in `OAUTH_KV` | Encrypted by workers-oauth-provider; the key is derived from the token Claude holds, so KV alone is not enough |
| PKCE verifier during sign-in | Upstream transaction in `OAUTH_KV` | Bound to your browser by a `__Host-` cookie; single use; 10-minute TTL |
| Setup passphrase | Worker secret | Never in the repo or `wrangler.jsonc` |
| Nothing else | | The Worker has no database and no logs of tokens |

To revoke: remove the connector in Claude (revokes the grant), or
`npx wrangler kv key list --binding OAUTH_KV` and delete, or change your
Skylight password.

## What is supported

Status vocabulary, used honestly:

- **Live-tested**: run against a real Skylight frame by this project, with the result checked by reading back.
- **Inherited**: came from the upstream project and works there, but this project has not re-run it live.
- **Mocked only**: covered by this project's mocked tests; not yet run against real data.

Skylight has no public API. Everything below can break when Skylight ships a
web release, which happens without notice. The web app version and API version
last captured are recorded in the repository's build log.

| Area | What works | Hosted server (Claude Duet) | Status |
|------|------------|------------------------------|--------|
| Calendar | Read events and source calendars; create (with profiles), update, delete events | All, delete included (preview first; never subscribed feed events). Removing a synced calendar or a label is local only | Read, create, update and delete live-tested, including repeating events (edit scopes one and all; delete scopes one, future and all), all-day series and a one-off event written to a Google calendar. Not yet live: a series written to Google |
| Planning | Week overview, conflicts, free slots, bulk meal plan | All four | All four live-tested (conflicts and free slots as reads; the bulk meal plan through the hosted server) |
| Meals (Plus) | Read categories and meals, with who each meal is for and how it repeats; create, rename, move, delete one-off meals; repeating meals with Skylight's repeat options (every N day, week, month or year; weekdays; day of the month or nth weekday; an end date), and a series' rule changed with scope `all` | All, delete included | Live-tested through the MCP tools and the library, except the full repeat options (since 1.28.0), which are live-tested through the library, through the MCP tools on the local server and through the hosted connector (2026-11-20: one throwaway series created, its end moved and then deleted with scope `all`), and for monthly rules on the 31st, on the 5th Monday, on the 29th across a leap February and every 2 months (2026-11-22, library) |
| Recipes (Plus) | Read, create, update, delete recipes, alone or with the meals planned from them; put chosen ingredients on the grocery list (Skylight picks them out of the text) | All but deleting a recipe with its meals | Reads live-tested through the hosted server. Deleting with planned meals was run live on 2027-01-01. The other writes and the grocery step passed a live check through the library (2026-12-22); of the tools, only `add_recipe_to_grocery_list` has been run live (2026-12-22) |
| Messages | Read; post to everyone or to named profiles, now, at a set time, or weekly until a date (silent by default); edit text, sender and time; delete | All four, delete included | Reading, posting now, editing a message to everyone and deleting live-tested. Weekly messages at a set time and editing one sent to a named profile passed live through the library (2026-12-22); the MCP tools themselves have not been run live for them, nor has moving a message to another time |
| Chores and routines | Read (routines marked, Up for Grabs included); create one-off, Up for Grabs, daily, weekly and monthly chores (on a date or a weekday such as the 4th Friday), chores due again N days after they are done, and weekly routines; change title, stars, date, time, person or a routine's schedule; mark a day done or not done, naming who did an Up for Grabs chore; skip a day and undo it; delete one day, this and later days, or all | All, delete included | Read, one-off create and one-off delete live-tested. The same requests passed live through the library (2026-12-22), except changing a chore's person, monthly repeats on a date, and undoing an Up for Grabs chore; the MCP tools themselves have not been run live for them |
| Task box | List items; add a task; delete a template by id | Yes, delete included | List and delete live-tested; add passed live through the library (2026-12-22) |
| Lists | Read lists and items; create, update, hide and delete lists; add, rename, check off, section and delete items; clear completed items; organize a shopping list into sections | All but clearing completed items | Reads live-tested. Creating, updating and deleting passed live through the library (2026-12-22). Clearing completed items, organizing, and the MCP tools themselves have not been run live |
| Family and devices | Profiles with IDs, avatars, colours, household info, devices | Yes | Profiles live-tested; the rest inherited |
| Rewards (Plus) | Read stars (by profile) and rewards; create, update, redeem, unredeem, delete; give or take stars | All, delete included | Stars read, create and delete live-tested. Update, redeem, unredeem, and giving and taking stars passed live through the library (2026-12-22); the MCP tools themselves have not been run live for them |
| Photos (Plus) | List photos (day, caption, id) and albums; upload a JPEG; change captions; create, rename, fill, empty and delete albums; delete photos. Export all photos and videos to a folder with the `photos export` command (not an MCP tool) | All but uploading and deleting | Export live-tested (2026-12-18). Upload, captions, albums and deletes passed a live check through the library (2027-01-01); the MCP tools themselves have not been run live |

### Not supported

Nothing here is hidden behind a flag. It is either unavailable from Skylight or not yet captured.

- **Messages**: sending to specific devices, repeats other than weekly until a date, moving a repeating message or changing its end, changing who a message is for, voice notes, and read-aloud (the option exists on `send_message` but was not tested live). Deleting works but the app has no delete button.
- **Calendar**: a countdown on a repeating event (the app does not offer it) or on a Google calendar (not captured); location and all-day changes on a whole series; notes on one day of a series, or on a Google series.
- **Rewards**: a star balance below zero (Skylight allows it; refused here), and changing who a reward is for.
- **Meals**: changing a meal's repeat rule with scope `one` or `future`, making a one-off repeat, or turning a series into a one-off (refused; only scope `all` was captured), changing the rule of a series that uses rule parts the app cannot set (refused), an occurrence count (the app has none: give an end date), deleting a meal that was edited on its own after being in a series through the MCP tools (refused; the library can), saving a meal to the recipe box from the edit form, assigning a meal to a label or anything but a profile (`profiles` takes profile names only; the typed argument was run live on 2026-11-13 for create, rename, unassign and the planner, and later that day for weekly and multi-profile meals; not run: scope `one` on an assigned repeating meal, which detaches it and cannot then be deleted here), assigning every profile at once (Skylight has no "everyone" option, so name them), and Skylight's own "Plan Meals" feature.
- **Task box**: editing or completing tasks, and saving a routine template to it.
- **Chores**: changing a routine's person, removing a chore's time, moving a repeating chore to another day, repeating an Up for Grabs chore, skipping a day of a routine or deleting only one day of it, editing or skipping a chore that comes back after it is done, and repeats other than those listed above (a fixed every other day, a 5th weekday, or weeks, months, an end date or "immediately" counted from the day it is done). Un-completing a routine cannot reduce its `longest_streak`.
- **Lists**: reordering items and ordering groceries.
- **Recipes**: pictures, and importing a recipe from a link.
- **Profiles**: creating or editing them. Read-only.
- **Settings, account, notifications, sleep schedule, device navigation**: none of these are exposed.
- **Photos**: uploading anything but a JPEG (videos, PNG and HEIC were not captured), uploading through the hosted server, seeing the pictures (the tools give ids, days and captions, never a link), listing what is in an album, and hiding an album from the slideshow. Photos another account sent may not be deletable; the app offers only your own. Exporting is a CLI command, `skylight-mcp photos export`, which saves Skylight's display copies, not originals.
- **Accounts with more than one frame**: the server is pinned to one frame ID.
- **Calendar feeds**: adding one is a CLI command, `skylight-mcp calendars add` (or, for an app that imports the library, `calendar.addFeed`), and deliberately not an MCP tool, because the feed address is a secret and a tool argument would put it in the chat transcript. You paste it into a hidden prompt; only the calendar's name and host are printed. A link with a user name or password in it, or one that only works on a home or office network (localhost, a private IP, `.local`), is refused before anything is sent (since 1.33.0): Skylight fetches feeds from its own servers. Linking a feed to a label (profiles can be linked), changing which calendar new events are saved to, and adding Google, Outlook, iCloud or Cozi accounts (browser sign-in in the Skylight app) are not supported.
- **Credentials**: sign-in, sign-out and token access are CLI commands (`skylight-mcp auth ...`) and are deliberately not MCP tools.

### Keeping this honest

Every tool must appear in the tables below with the effect it really has, and a
test fails if one is missing or mislabelled. When you add, change or remove a
tool, update this section in the same change.

## Available Tools

Effects: **read** changes nothing; **write** creates or edits and can be edited
again; **destructive** cannot be undone from the API. The hosted server registers
read and write tools plus a fixed list of deletes, each preview-first (see "Which tools the hosted server exposes, and why"); `delete_source_calendar`, `delete_label`, `delete_completed_list_items`, `delete_recipe_with_meals`, `delete_photos`, `delete_album` and `upload_photo` exist on the local server alone.

Every tool refuses an argument it does not know and names it, so a misspelt argument is an error, never a call that quietly ran with defaults.

### Planning Tools

Built for "what does the week look like and what is for dinner" questions.
One call returns calendar, chores/tasks, meals and lists, merged per day.

| Tool | Effect | Description |
|------|--------|-------------|
| `get_week_overview` | read | Per-day events, chores/tasks (status, assignee, points), meals (every meal in a slot, with who it is for), overdue chores, conflicts and list summaries in one compact call. Omits owner emails and calendar IDs. |
| `find_conflicts` | read | Timed events that overlap in a date range. All-day events never conflict. A subscribed feed that lists the same event twice (same start, end and title apart from a trailing note such as "Arrive 20 minutes early") is reported separately as a duplicate, not a conflict. |
| `find_free_slots` | read | Gaps of at least N minutes inside a daily window (default 08:00 to 21:00). |
| `plan_week_meals` | write | Fill several meal slots at once. `dryRun` previews; occupied slots are skipped, never overwritten; all entries are validated before anything is written, and the text is checked: a placeholder such as `(plan doc URL)` refuses a real write, while an over-long name, a dessert over two words, non-ASCII characters or a cooking step in a note are reported as warnings that never block; optional grocery push for recipes. Entries can carry `note` and `description` (the app's "Instructions or ingredients" field), attached after the meal is created. |

Times are computed in the frame's time zone, including DST changes.

### Message Tools

Messages are the notes shown on the frame (Skylight's web app calls them "nudges").

| Tool | Effect | Description |
|------|--------|-------------|
| `get_messages` | read | Messages in a date range with time, text, recipients and sender. Never returns the presigned audio URLs. |
| `send_message` | write | Post a message to the frame on all devices, now or at `sendAt` (local time, up to a year ahead; a past time is refused, because Skylight accepts one and files the message where nobody sees it). `repeatWeeklyUntil` shows it every week up to and including that date. Previews by default and posts only with `confirm: true`. Read aloud is **off** unless asked for. `to` names the profiles to send to (see `get_family_members`); omit it for everyone. Optional sender profile. Up to 300 characters. The app has no delete button, but `delete_message` removes one. |
| `update_message` | write | Edit the text of a message, and optionally its sender or its time (`sendAt`). Works on messages shown on all devices, to everyone or to named profiles. A weekly message changes on every day it shows and cannot be moved. Give `date` for a message more than 31 days from today. |
| `delete_message` | destructive | Delete a message. The app has no delete button; this uses `DELETE /nudges/{id}`, documented by other Skylight clients and verified on a real frame. A repeating message goes with all its repeats. Give `date` for a message more than 31 days from today. Available on both the local and hosted servers. Previews unless `confirm: true`, then reads back and reports success only if the message is gone. |

### Calendar Tools

| Tool | Effect | Description |
|------|--------|-------------|
| `get_calendar_events` | read | Events for a date range, both days included, with anything still going on from before. Since 1.38.1 a range that starts on a holiday shows it (Skylight itself leaves a repeating all-day event out there); not yet run live |
| `get_source_calendars` | read | Connected calendar sources (Google, iCloud, etc.), with each one's role and whether it is editable. Private feed addresses are hidden: only the host is shown |
| `delete_source_calendar` | destructive | Stop syncing a subscribed calendar feed (a team, school or league schedule). Preview first, then `confirm: true`. Its events leave the family calendar and wall display until it is added again. Feeds only (`kind: webcal`); account calendars are refused. Local server only. |
| `update_source_calendar_profiles` | write | Link a subscribed calendar feed to family profiles, or unlink it (the "Link profiles" checkboxes). Preview first, then `confirm: true`; it sends the complete set so the calendar's label is kept, then reads it back. Feeds only (`kind: webcal`); a calendar can never be left with no profile or label. |
| `rename_source_calendar` | write | Rename a subscribed calendar feed as it appears in Skylight (feeds are named from the feed itself, often at length). Preview first, then `confirm: true`; reads it back and checks the linked profiles did not change. Feeds only (`kind: webcal`). |
| `create_calendar_event` | write | Add an event. `profiles` assigns it to named family members. Local times are sent with the frame's UTC offset. `repeat` makes a series: daily or weekly (ends by `until` or `count`, at most 104 occurrences), monthly (`monthlyOn` `date`, e.g. the 15th, or `weekday`, e.g. the 3rd Tuesday) or yearly (on the start's date); monthly and yearly may have no end. Skylight skips a month without the day (the 29th to 31st) or a 5th weekday, and years without Feb 29; the preview names the skipped months or years as a WARNING. Monthly and yearly verified live through the tool on 2026-11-16 (monthly on the 31st and yearly all-day on Skylight's calendar; monthly 3rd Tuesday on a Google calendar, checked in Google); a series is only previewed until `confirm: true`, goes to the calendar the event would (see `calendar` below), and is refused for multi-profile. An all-day series (`allDay: true`, one day per occurrence, `endsAt` the day after `startsAt`) is allowed (verified live 2026-11-09 on Skylight's own calendar). `calendar` chooses where it goes. Omitted, the event goes to the household's default calendar for new events (the one the Skylight app preselects, read from the calendar list; often a linked Google calendar), and with no default Google calendar it goes to Skylight's own as before. A name picks another linked Google calendar; `"skylight"` picks Skylight's own calendar (shows on Skylight only, not written to Google). Any event that goes to a Google calendar, the default included, shows for everyone who shares it and is previewed until `confirm: true`; the default is verified live (2026-11-16: a confirmed create and a delete through Duet, checked in Google; the no-default fallback, a read-only default and two defaults are mocked only); it refuses a read-only calendar and one whose account cannot be determined (the account is read from the calendar's own record, falling back to an existing event on it within 90 days). A one-off event written to a named Google calendar is verified live (2026-11-09), and so is a monthly series (2026-11-16). `dinner: true` makes a free-tier "Dinner plan" instead (Skylight's stand-in for Meals on an account without Plus: an all-day event of kind `meal`, tagged "Dinner Plan" by Skylight; date only, no profiles, calendar or repeat); shape captured from the web app; the same request body verified live on a free account 2026-11-10 (create, read back, delete), the tool call itself not yet. `countdown: true` shows a countdown to the event: one-off events with `calendar: "skylight"` only. |
| `update_calendar_event` | write | Change an event, including who it is assigned to (`profiles`). For a repeating event give the occurrence's `date` and a `scope`: `one` (that occurrence only, which becomes its own event) or `all` (the whole series; overwrites earlier single-occurrence edits). On a series you can change the title, the assignment and the time of day (`startsAt` and `endsAt` together, on the occurrence's date); the time change is verified live for both scopes (`one` detaches that occurrence as its own event; ids change, so re-read before the next call). Notes (`description`) can be changed with scope `all` on Skylight's own calendar; location and all-day stay refused. `countdown` turns a countdown on or off on a one-off event on Skylight's own calendar (give its `date`). There is no `future` scope: Skylight's API refuses it. Events on a Google calendar change at Google too. |
| `delete_calendar_event` | destructive | Delete one event, or part of a repeating one. Needs the event's `date`; preview first, then `confirm: true`. A repeating event needs a `scope`: `one`, `future` (this and later occurrences) or `all` (the whole series); the preview says which. Events on a Google calendar are deleted at Google too, for everyone who shares it. An occurrence that was edited on its own is its own event: deleted without a scope, the rest of the series stays (request captured and checked in Skylight and Google 2026-11-16). Refuses subscribed-feed events, non-editable events, a repeating event with no scope, and a scope on a one-off or split-off event. Reads the day back to confirm it is gone. Also on the hosted server. |

### Chore Tools

| Tool | Effect | Description |
|------|--------|-------------|
| `get_chores` | read | Chores with their ids, with optional filters (date, assignee, status). Skipped chores show only under status `all`. |
| `create_chore` | write | Create a chore for one family member, or `upForGrabs` for anyone. Optional stars, notes, emoji, and `repeat` (`daily`, `weekly` on the start's weekday, `monthly` on its day of the month, or `monthly_weekday` on its weekday and place in the month, such as the 4th Friday) with an optional last day; or `repeatAfterDays`, due again that many days after it is done. Several weekdays: `create_routine`, or one weekly chore per weekday |
| `update_chore` | write | Change title and stars on any chore, the time and person of any chore that is not a routine, the date of a one-off, or a routine's weekly schedule (`days` + `timeOfDay`; needs `acknowledgeReset: true` because it can reset streak history). On a repeating chore the change applies from that day on and, except on its first day, gets a new id, which the reply names. A time cannot be removed, an Up for Grabs chore cannot be given to a person, and a chore that comes back after it is done cannot be edited. Completion goes through `complete_chore`. |
| `create_routine` | write | Create a weekly routine (morning, afternoon or evening) for one or more profiles, via `create_multiple`. Optional habit tracking and stars. Weekly schedules only. |
| `complete_chore` | write | Mark a chore, or one day of a repeating chore or routine, done, or undo it. Previews unless `confirm: true`; awards real stars and streaks on the family display. An Up for Grabs chore needs `doneBy`, the profile name of who did it; Skylight's chore list does not show that afterwards. Skipped days are refused: undo the skip first. |
| `skip_chore` | write | Skip one day of a repeating chore (not a routine). `undo: true` takes the skip back. Previews unless `confirm: true`. |
| `delete_chore` | destructive | Delete a chore. Reads it first to see whether it repeats, because the id does not tell. Previews unless `confirm: true`. Repeating chores and routines need `scope`: `one` (that day; not for routines), `future` (this day and later) or `all` (whole series), sent as `apply_to`. One that comes back after it is done takes no scope and goes completely. Reads back to confirm. Available on the hosted server too. |

### Task Tools

| Tool | Effect | Description |
|------|--------|-------------|
| `get_task_box` | read | List the task box: reusable chore and routine templates (no assignee or date) |
| `create_task` | write | Add a template to the task box |
| `delete_task_box_item` | destructive | Delete one Task Box template by ID (shown by `get_task_box`). Previews unless `confirm: true`; the preview lists same-name scheduled chores as "link unverified" (a template and a scheduled chore are separate records, and nothing is matched by name). Reads the Task Box back to confirm it is gone. |

### List Tools

| Tool | Effect | Description |
|------|--------|-------------|
| `get_lists` | read | All lists, with type, item count and whether a list is hidden on the display |
| `get_list_items` | read | Items in one list, with the ids `update_list_item` and `delete_list_item` need |
| `create_list` | write | Create a shopping, to-do or other list, with an optional color, `hidden` to keep it off the display |
| `update_list` | write | Rename a list, change its type or color, or hide it on the display (`hidden`). Other settings are kept. By name, the name must match exactly. |
| `create_list_item` | write | Add an item |
| `update_list_item` | write | Check an item off, uncheck it, rename it, or move it to another section |
| `delete_list` | destructive | Delete a list and everything on it. Previews unless `confirm: true`; the preview names the items. By name, the name must match exactly. Available on the hosted server too. |
| `delete_list_item` | destructive | Delete an item. Previews unless `confirm: true`. Available on the hosted server too. |
| `delete_completed_list_items` | destructive | Delete every checked-off item (the app's Clear Completed). The preview names them; `confirm: true` needs their ids back, so nothing checked off since is deleted. Local server only. |
| `organize_grocery_list` | write | Have Skylight sort a shopping list into sections (the app's Organize button). Previews unless `confirm: true`; no undo. Not run live yet. |

### Family Tools

| Tool | Effect | Description |
|------|--------|-------------|
| `get_family_members` | read | Family member profiles, with the IDs and names that `to` and `profiles` use |
| `get_frame_info` | read | Household/frame information |
| `get_devices` | read | Skylight devices |
| `get_labels` | read | Calendar labels (team, school year, holiday feed: the groupings that are not family members), each with its count of upcoming events and whether a synced calendar still writes to it, so unused ones are easy to spot |
| `delete_label` | destructive | Delete one calendar label, or merge it into another with `mergeInto` (its events move, none are removed; captured, not yet run live on a label with events). The iOS app can do both; the web app neither. Preview first, then `confirm: true`; the preview lists the upcoming events that carry only this label, because those are removed with it, while events that also have a profile or another label stay and lose it. Refuses, even with confirm, a profile (family member) and a label a synced calendar still writes to (that would unsync the calendar). Confirms by reading the label list back. Local server only |
| `get_avatars` | read | Available profile avatars |
| `get_colors` | read | Available profile colours |

### Meal Tools

Meals and recipes need Skylight Plus.

| Tool | Effect | Description |
|------|--------|-------------|
| `get_meal_categories` | read | Breakfast, Lunch, Dinner, Snack and their IDs |
| `get_meal_sittings` | read | Scheduled meals in a date range, with sitting IDs and who each is for (`for: name, name`; none printed means unassigned); `details: true` also prints notes and instructions |
| `create_meal_sitting` | write | Schedule a meal on a date (free text or a saved recipe). `repeat: "weekly"` repeats it every week on that weekday; `repeat: { every: "day" \| "week" \| "month" \| "year", interval?, weekdays?, monthlyOn?, until? }` takes Skylight's other repeat options (since 1.28.0; run live 2026-11-20 through the local server), and the reply lists the first dates, the last one when there is an end, and the months a 29th to 31st or a 5th weekday skips. `profiles` names who it is for (exact profile names; an unknown name changes nothing); one meal per person can share a day and category. Run live 2026-11-13: assigned create, weekly plus profiles, and `plan_week_meals` with one meal per person. |
| `update_meal_sitting` | write | Rename, re-categorise, or set the note or the instructions (`description`) of a meal, by sitting ID and its current date; one-offs can also be moved. `profiles` replaces who it is for (`[]` unassigns; omitted keeps it). Repeating meals need `scope` (`one`, `future`, `all`), are preview-first and need `confirm: true`; they cannot be moved. `one` and `future` return a new sitting ID. `repeat` (same shape as on create) replaces a series' rule with scope `all` only, for example to change or add its end date; the rule is taken from the series' start and checked on reading back (since 1.28.0; run live 2026-11-20 through the local server). Run live 2026-11-13 (hosted Worker): `profiles` on a whole series (`all`) and on a split (`future`, which gave later dates a different person and a new ID). `one` with `profiles` not run live. |
| `delete_meal_sitting` | destructive | Delete a meal. For a repeating meal, `scope` is `one` (default), `future` or `all` (whole series). Previews unless `confirm: true`; reports success only when Skylight confirms the removal. A meal edited on its own after being in a series is refused. |
| `get_recipes` / `get_recipe` | read | Browse saved recipes |
| `create_recipe` / `update_recipe` | write | Add a recipe (under Dinner unless `mealCategoryId` names another category, by name or ID), or change its name, text or category. A new text replaces the old one; what is left out stays |
| `delete_recipe` | destructive | Delete a recipe. Meals planned from it are not deleted with it. Previews, naming the recipe, unless `confirm: true` |
| `delete_recipe_with_meals` | destructive | Delete a recipe and every meal planned from it. Previews the days unless `confirm: true`. Local server only |
| `add_recipe_to_grocery_list` | write | Put a recipe's ingredients on the household's grocery list. Skylight picks the items out of the text, which takes a few seconds. Previews them with a `draftId` unless `confirm: true`; `skip` leaves items out by name. Adding a recipe twice lists its items twice |

### Reward Tools

Rewards need Skylight Plus.

| Tool | Effect | Description |
|------|--------|-------------|
| `get_rewards` | read | Available rewards |
| `get_reward_points` | read | Star balance per person |
| `create_reward` | write | Add a reward for one family member (assignee required) |
| `update_reward` | write | Change a reward's name, description, cost, emoji or whether it comes back after redeeming |
| `redeem_reward` | write | Redeem a reward, spending the stars of the person it is for. Refused with too few stars, or when `assignee` names someone else. A reward that comes back does so under a new ID |
| `unredeem_reward` | write | Undo a redemption from the last 30 days and give the stars back |
| `adjust_stars` | write | Give one person stars, or take some away (-1000 to 1000, never below zero), and read the new balance back. Each call counts, so check the balance before repeating one |
| `delete_reward` | destructive | Delete a reward. Previews unless `confirm: true`. Also on the hosted server. |

### Photo Tools

Needs Skylight Plus. `upload_photo`, `delete_photos` and `delete_album` are on the local server only. No tool returns a link to a picture.

| Tool | Effect | Description |
|------|--------|-------------|
| `get_photos` | read | Photos and videos on the frame: id, kind, day added, caption. About 30 a page, one request for each (Skylight's feed has no captions) |
| `get_albums` | read | Albums with their ids and sizes |
| `upload_photo` | write | Put a JPEG from this computer on the frame, by full path, with an optional caption. Up to 25 MB, sent as it is (place and camera data included). Previews unless `confirm: true` |
| `update_photo_caption` | write | Change or clear a caption. Previews the old and new one unless `confirm: true` |
| `create_album` | write | Create an empty album |
| `update_album` | write | Rename an album, put photos in it, or take them out (they stay on the frame) |
| `delete_album` | destructive | Delete an album; its photos stay. Previews unless `confirm: true` |
| `delete_photos` | destructive | Permanently delete up to 20 photos or videos from the frame and every album. Previews each by day and caption unless `confirm: true` |

## Use as a library (experimental)

The package root is a small library for apps such as a family display. It is **experimental**: breaking changes are allowed in minor versions, and are documented in the changelog, until a real app has used it for a while. The CLI and the MCP servers are unchanged (`skylight-mcp` runs `dist/index.js`).

```ts
import { createSkylight } from "@davidwoods/skylight-mcp";

const skylight = createSkylight({
  frameId: "your_frame_id",
  timezone: "America/Los_Angeles",
  credential: yourCredentialStore, // or { token: "..." } for a fixed token that does not refresh
});

const events = await skylight.calendar.events({ from: "2026-11-09", to: "2026-11-15" });
```

Read methods: `calendar.events`, `calendar.sources`, `profiles.list`, `labels.list`, `chores.list`, `meals.sittings`, `meals.recipes`, `meals.recipe`, `meals.categories`, `lists.list`, `lists.items`, `rewards.list`, `rewards.balances`, `taskBox.list`, `messages.list`, `photos.list`, `photos.albums`. They return plain objects, never raw Skylight records: no emails, event uids, calendar or account ids, or subscription feed addresses (a feed shows only its host; an email-shaped calendar label is replaced). Event ids are opaque: a repeating event's occurrence ids change after a time edit, so do not store or compare them. Writes: events (`calendar.previewCreate`, `create`, `previewUpdate`, `update`, `previewDelete`, `delete`, see "Writing events" below) and meals (`meals.previewCreate`, `create`, `previewUpdate`, `update`, `previewDelete`, `delete`, see "Writing meals" below), and subscribed calendar feeds (`calendar.previewAddFeed`, `addFeed`, `previewRemoveFeed`, `removeFeed`, `previewSetFeedPeople`, `setFeedPeople`, see "Calendar feeds" below; since 1.30.0), and chores, lists, rewards, Task Box templates and messages (see "Writing chores, lists, rewards, Task Box and messages" below; since 1.35.0, lists since 1.36.0; photos and albums since 1.39.0). `calendar.sources()` gives each feed's `people` (profile names linked to it).

Behaviour an importer should plan for:
- `meals.sittings` returns, per sitting, `description` (the app's "Instructions or ingredients", often a recipe link plus steps) and `note`, each exactly as stored with line breaks kept and `null` when empty; `profiles` and `profileIds` (who the meal is for; empty when unassigned; an email-shaped profile name becomes `Calendar`, an id with no name reads `Someone`); `detached` (an occurrence edited on its own: its own sitting with its own id, still marked as repeating, with no link back to the series); `repeat` (since 1.28.0: `null` for a one-off or a detached day, the rule's parts for a series as `{ every, interval, weekdays?, monthlyOn?, until }` with `until` inclusive or `null`, or `{ every: "other" }` for a rule using parts the app cannot set); and `version`, a fingerprint of the title, category, recipe, description, note, people and repeat rule (not of the other days of a series). Skylight gives meals no update stamp, so `version` is the only stale check there is. `description` and `note` are text a person wrote: links in them are returned as text, never fetched, and a link or address pasted there is not redacted. The meal read now asks Skylight for the people with `include=profiles` under API version 2026-10-15, as the app does.
- `calendar.events` returns every event that touches the days asked for, both included. Since 1.38.1 that holds for a holiday on the first day too: Skylight leaves a repeating all-day event out of a search that starts on its last day, so the library asks from a day earlier and drops what was over. An importer that did the same itself can keep doing it or stop.
- `chores.list` takes one day (`{ date }`) or a range (`{ from, to }`, both included, at most 31 days), plus an optional `profile`. A repeating chore appears once per day it falls on, and each item's `date` is that day. The range is not yet verified against live Skylight.
- One `createSkylight` client holds one sign-in and caches what it read from your store, including "nothing stored". After `completeLogin` writes a new credential, or after any `AuthenticationError`, make a new client.
- Profile and label names and colours are cached for up to 5 minutes per client (one read of Skylight's categories serves `profiles.list`, `labels.list` and the names on events), so a renamed profile or label can show its old name or colour for up to 5 minutes.
- Colouring an event the way Skylight does: it uses every category on the event. `labels.list()` returns `{ id, label, color }[]` for every category that is not a profile (a feed, the holidays calendar, a team), including labels no event uses; `profiles.list()` returns the same shape for people. An event's `profileIds` and `labelIds` hold the ids of its `profiles` and `labels` (same order), so look colours up by id. Names are not unique: two labels can share one, and an email-shaped name is replaced by `Calendar` (in the lists and on events alike), so match by id, not by name.
- `color` is the string Skylight stores, or `null`. Seen live: six-digit hex with a leading `#`, in either case (`#2178AF`, `#fdb305`), including colours outside the app's palette. The library does not normalise it, so match case-insensitively and validate it before using it as a style.
- If a refreshed credential cannot be written to your store, the call fails with `CredentialSaveError` (an `AuthenticationError`, `code` `CREDENTIAL_SAVE_FAILED`). Refresh tokens rotate, so the old one in your store is already spent: treat it as signed out and sign in again. The error never includes your store's own message.
- The library writes no per-request log lines. Errors and warnings still go to `console.error`.

What is not there, on purpose: label writes, links to pictures, account-calendar management (Google and other sign-in calendars stay in the Skylight app), and any function that takes a URL, with one exception: `calendar.previewAddFeed` and `calendar.addFeed` take a subscribed calendar's address (since 1.30.0, see "Calendar feeds" below). Sign-in lives in the separate setup entry below, which accepts exactly one address: the Skylight redirect you paste. There is no host or fetch option; the API host is fixed in code and an unknown option is refused. Only the package root and `/setup` are importable (deep imports such as `dist/api/client.js` fail). The library holds a live sign-in, so it stops accidents and token leaks, not a malicious importer. Verified read-only against a real frame on 2026-11-09 (chores and list items were empty that day).

### Writing events (experimental)

```ts
const entry = { title: "Dentist", start: "2026-12-03T15:00", end: "2026-12-03T16:00", profileIds: ["123"], calendar: "456" };
const preview = await skylight.calendar.previewCreate(entry); // changes nothing; show it, get a yes
const event = await skylight.calendar.create(entry);          // same arguments; returns the stored event

// later, from a read: id, the date it was read on, and its version
const ref = { id: event.id, date: "2026-12-03", version: event.version };
await skylight.calendar.previewUpdate({ ...ref, changes: { title: "Dentist (moved)" } });
await skylight.calendar.update({ ...ref, changes: { title: "Dentist (moved)" } });   // returns the event under its id after the change
await skylight.calendar.delete({ ...ref, scope: "one" });                           // scope only for a repeating event
```

- Two functions, identical arguments. Both run the same check against fresh reads (profiles, labels, calendars), so the preview cannot drift from the write. `create` checks again, writes once, then reads the event back and resolves only when the read-back shows every field as asked.
- `calendar` is required: `"skylight"` for Skylight's own calendar (shows on Skylight only), or the `id` of a calendar from `calendar.sources()` whose `writable` is true: a Google calendar this account can edit. Skylight writes the event through to Google, where everyone who shares that calendar sees it, with that calendar's default reminders. The calendar's address and account are looked up inside the call and never returned.
- Names and the default (since 1.29.0): `sources()` returns a label as Skylight has it, except an email-shaped (or missing) label, which becomes "Google calendar" for a Google calendar and "Calendar" for any other kind, and `calendar.previewCreate` names the target the same way. Nothing is numbered: two calendars can share a placeholder, so key on `id`. To get Skylight's own label unchanged, an address included, pass `labels: "as-is"` to `createSkylight`: it applies to `sources()` and the preview's `calendar.label` only (never the calendar's source id or account, and event and profile labels stay masked), and your app then owns where an address is shown. `skylightDefault` is true on the calendar the Skylight app preselects for new events (none marked means "No calendar", i.e. `"skylight"`); it can be set on a calendar that is not `writable`, so check both before offering it.
- Times are wall-clock in the frame's time zone: `start` and `end` as `YYYY-MM-DDTHH:MM`, no offset or `Z`. A time the clocks skip is refused; an ambiguous time (the repeated hour) is read as the earlier one. All day: `allDay: true`, `start` as `YYYY-MM-DD`, `end` left out (one day). The preview shows the times as they will be sent (ISO with the frame's offset).
- Optional: `location` (500 characters), `notes` (5,000), `profileIds` (from `profiles.list()`), `labelIds` (from `labels.list()`; a label a synced calendar writes to is refused, Skylight assigns it itself). Title: one line, 200 characters. These limits are the library's; Skylight's own are not known.
- Repeating: `repeat: { every: "day" | "week" | "month" | "year", interval?, weekdays?, monthlyOn?: "date" | "weekday", until?: "YYYY-MM-DD", count? }`. Daily and weekly need an end (`until` or `count`; `count` counts occurrences, at most 120, so Mon, Wed and Fri use three a week; `until` at most 731 days after the start); monthly and yearly may be open-ended (a birthday, a bill). Weekly repeats on the start's weekday, or on `weekdays` (since 1.32.0: `["MO", "WE", "FR"]`, Sunday-first, no day twice, and it must include the start's weekday, else `invalid_repeat`; the preview's rule and dates cover every day, e.g. "every week on Mon, Wed and Fri"; the shape the Skylight web app sends, captured 2026-12-06; run live 2026-12-06 on Skylight's own calendar for create and every update and delete scope, and 2026-12-07 on a Google-synced calendar through Mantel for create, the `repeat` read-back and delete scope `all`; not run live on Google: update scopes, delete `one` and `future`, `count`, an interval above 1); monthly on the start's day (`"date"`, e.g. the 15th) or its weekday (`"weekday"`, e.g. the 3rd Tuesday, as the Skylight app offers); yearly on the start's date. The preview's `repeat` gives the rule in words, the first dates and what is skipped, and `warnings` says so in a sentence: Skylight skips months without the day (a series on the 31st has no February, April, June, September or November occurrence) and years without Feb 29; nothing is moved. Show the warning with the preview. Multi-day all-day events are not supported yet.
- Update and delete take `{ id, date, version }` from a read. `version` is a fingerprint of the event's fields (including notes and the rule); if the event changed since that read, the call is refused with `stale` and nothing is written. Skylight has no conditional write, so a change landing between the library's re-read and its write is not caught.
- Reads (since 1.32.0): every event has `repeat`, the stored rule's parts as `{ every, interval, weekdays?, monthlyOn?, until }` (same shape as meals; `weekdays` Sunday-first on weekly rules; `until` the last local date an occurrence can start, or `null`), `{ every: "other" }` for a rule the library does not model (a COUNT, for example), or `null` for a one-off or an occurrence edited on its own. It reads rules made anywhere: the Skylight app, Google, this library.
- A repeating event's occurrence needs `scope`: update `"one"` (it becomes its own event with a new id) or `"all"`; Skylight refuses "this and following" for an edit. Delete `"one"`, `"future"` (this and every later one) or `"all"` (the whole series, including occurrences edited on their own). A one-off event, or an occurrence already edited on its own (`detached: true`), takes no scope. A missing or wrong scope is refused, never guessed.
- On a series, update changes only the title, people, labels, the time of day (start and end on the same date) and, since 1.37.0, the notes (scope `"all"`, Skylight's own calendar only); location and all-day on a series are refused as not verified. A one-off event can change any field. People and labels not mentioned stay as they are, including the label Skylight puts on a Google calendar's events.
- Countdown (since 1.37.0): events carry `countdown`; `countdown: true` on `create`, and `changes.countdown` on `update`, work on a one-off event with `calendar: "skylight"` only (`unsupported` otherwise; the app greys it out on a repeating event).
- `update` resolves with the event as read back under its id after the change: an occurrence's id embeds its start time, so a time edit changes it, and a scope-`"one"` edit makes a new event. `delete` resolves `{ deleted: true, id, scope }` once the event is gone from that date.
- Verified live on 2026-11-16 on Skylight's calendar and a linked Google calendar: monthly (by date and by weekday), weekly and yearly series; scope-one and whole-series edits; deletes with every scope; deleting an occurrence edited on its own; a stale version refused. All test events deleted afterwards.
- More codes: `invalid_repeat`, `not_found` (no event with that id on that date), `stale`, `not_editable` (a subscribed calendar or an event Skylight locks), `scope_required`, `scope_not_allowed`.
- Errors are plain `Error`s with `name` `"SkylightWriteError"` and a `code`; check `name` and `code`, not `instanceof` (the root exports no classes). Input: `bad_input`, `invalid_title`, `invalid_time`, `end_before_start`, `unknown_profile`, `unknown_label`, `label_not_assignable` (each with `ids`), `unknown_calendar`, `calendar_not_writable`, `unsupported`. Around the write: `read_failed` (a read before the write failed, in a preview or a commit: nothing was written, safe to retry; since 1.27.1), `skylight_refused` (Skylight said no, with `status`; nothing was written), `outcome_unknown` (a network or server error after sending; since 1.27.1 the library then reads back by itself, and resolves normally if the write shows up as exactly one new or changed record, so `outcome_unknown` now means it did not show within about 2 seconds: probably not written, but read before retrying), `not_confirmed` (accepted, with `eventId`, but the read-back did not show it as asked within about 2 seconds, or the read-back itself failed; Skylight's list can lag, so read before retrying). Messages are the library's own; Skylight's response text is never included, for reads made inside a preview or commit too. A create that resolves after an `outcome_unknown` self-check costs one extra read (the commit notes what was already on the day before writing, so an identical record already there is not taken for the new one). A sign-in failure stays an `AuthenticationError`.
- After `create` resolves, a read of that day through the library shows the event (the read-back used the same list). On a Google calendar Skylight adds that calendar's own label to the event, and (seen live) writes it to Google during the create call itself; the library does not check Google.
- Verified on a real frame on 2026-11-16: a create on Skylight's calendar with a profile, and a create on a linked Google calendar that then showed in Google Calendar with the same title and times. Both test events were deleted afterwards.
- Nothing de-duplicates: two `create` calls make two events. Debounce taps in your app.

### Writing meals (experimental)

Meals need Skylight Plus. Every meal write is a preview/commit pair that shares one plan, like an event write: the preview changes nothing and returns exactly what the commit would write; the commit re-runs every check against a fresh read (including `version`), writes, reads back, and resolves with the meal as Skylight stored it. Errors are `SkylightWriteError` with a stable `code`; Skylight's response text is never passed through. Skylight gives meals no update stamp, so `version` (from `meals.sittings()`) is a fingerprint of the fields shown and the rule; a change that lands between the commit's re-read and its write is not caught.

```js
const preview = await sky.meals.previewCreate({ title: "Tacos", date: "2027-03-01", category: categoryId, note: "Meatless night." });
const meal = await sky.meals.create({ title: "Tacos", date: "2027-03-01", category: categoryId, note: "Meatless night." });
await sky.meals.update({ id: meal.id, date: "2027-03-01", version: meal.version, changes: { description: "Brown the beef." } });
await sky.meals.delete({ id: meal.id, date: "2027-03-01", version: meal.version });
```

- **Create**: `{ title, date, category, description?, note?, profileIds?, repeat? }`. `category` is an id from `meals.categories()`, `profileIds` come from `profiles.list()`, `repeat` is `"weekly"` (every week on the weekday of `date`, no end) or, since 1.28.0, `{ every: "day" | "week" | "month" | "year", interval?: 1-99, weekdays?: ["MO", ...] (week only; must include the weekday of `date`), monthlyOn?: "date" | "weekday" (month only; both taken from `date`), until?: "YYYY-MM-DD" (inclusive) }`, the options of Skylight's Plan Meal form. There is no count. The preview gives `repeat` as that object (also for `"weekly"`), `occurrences` (`first`: up to 5 dates; `last`: the last date when there is an end), and `notices` (`{ code: "skips_months", months }` for a 29th to 31st or a 5th weekday: the months of the first year that have no such day; the dates for a 31st and a 5th Monday were checked against what Skylight stores); the read-back compares the stored rule part by part, because Skylight rewrites the end date when it stores it. A bad rule is `invalid_repeat`. `changes.repeat` on update replaces a series' rule with scope `"all"` only; other scopes, a one-off, a detached day, `null` and a series whose rule is `{ every: "other" }` are `unsupported`, an unchanged rule is `bad_input`, and the read-back looks at the series' start, since a new end can drop the day you edited. `description` is the app's "Instructions or ingredients". Text keeps its line breaks, is trimmed at the ends, and is at most 5000 characters; a title is at most 200 characters on one line.
- **Update**: `{ id, date, version, scope?, changes }` where `changes` holds any of `title`, `category`, `description`, `note`, `profileIds` and, for a one-off meal, `date`; anything left out stays. An empty string clears `description` or `note`; `profileIds: []` unassigns.
- **Delete**: `{ id, date, version, scope? }`, resolves with `{ deleted: true, id, scope }` after the date reads back without the meal.
- **Which scope**: a one-off meal takes no scope (`scope_not_allowed` otherwise). A repeating meal needs one (`scope_required`): `"one"` (that day only), `"future"` (that day and every later one) or `"all"` (the whole series). An occurrence that was edited on its own (`detached: true` on the read) takes no scope either, because it is already a meal of its own.
- **Ids change**: with scope `"one"` the day becomes a new meal under a new id, `detached: true`, still marked as repeating, with no link back to the series; with `"future"` the later days get a new id; with `"all"` the id stays. The commit resolves with the meal under its id after the change; do not keep the old id for the changed days.
- **Refused as `unsupported`**: moving an occurrence of a repeating meal, or of a detached meal, to another day; editing a whole series whose start date cannot be found (a guess would delete earlier days).
- **Other codes**: `bad_input`, `invalid_title`, `invalid_repeat`, `unknown_profile` and `unknown_meal_category` (both with `ids`), `not_found`, `stale`, `read_failed`, `skylight_refused`, `outcome_unknown`, `not_confirmed` (with the id Skylight gave); they mean the same as for events, including the self-check after `outcome_unknown`. A text field holding a placeholder such as `(recipe URL needed)` is `bad_input`; warnings such as a long name or a cooking step in a note are returned in the preview and never block.
- **Live status (2026-11-19 to 2026-11-22)**: run on a real frame through the library: a one-off (create with `description` and `note`, edit, a stale `version` refused, delete) and a repeating series (scope `one`, `future` and `all` edits, a detached day edited and deleted, deletes at each scope), each read back with the other days checked untouched. The read-back uses the library's own read, not a second client. Added 2026-11-20: the `profiles` read on an assigned meal and `profileIds` on create and update (13 of 13), and the repeat options (every N day, week, month or year; an end date moved earlier and removed with scope `all`; 17 of 17). Added 2026-11-22: a rule on the 31st (Jan 31 to Jun 30) and on the 5th Monday (Mar 29 to Aug 31), where the days Skylight stored matched the preview's; also a rule on the 29th from Jan 2027 to Mar 2028 (no Feb 29 in 2027, Feb 29 in 2028) and every 2 months on the 15th, with the same result. Not run live: yearly on Feb 29, and an interval above 1 on a day or year rule.

### Writing chores, lists, rewards, Task Box and messages (experimental, since 1.35.0)

The same contract as events and meals: every write is a preview/commit pair with identical arguments and one shared plan, `version` comes from the matching read, and errors are `SkylightWriteError` with the same codes. A preview has an `effect` sentence to show the person. There is no `confirm` flag: your app's own yes is the gate, and a message is on every device the moment `create` runs. Rewards and messages need Skylight Plus.

```js
const [chore] = await sky.chores.create({ title: "Sweep", date: "2027-03-01", profileIds: ["123"], points: 2 });
await sky.chores.delete({ id: chore.id, date: chore.date, version: chore.version });
const routine = (await sky.chores.list({ date: "2027-03-01" })).find((c) => c.routine);
await sky.chores.setDone({ id: routine.id, date: routine.date, version: routine.version, done: true });
await sky.messages.create({ text: "Shoes on", profileIds: ["123"] });
```

- **Chores**: `create` `{ title, date, time?, profileIds | upForGrabs, points?, emoji?, description?, repeat? }`, where `repeat` is `{ every: "day" | "week" | "month", until? }` (on `date`'s weekday or day of the month; since 1.39.0 `on: "weekday"` with `"month"` takes `date`'s weekday and place instead, such as the 4th Friday, 1st to 28th only) and `until` is the last day, or, since 1.39.0, `{ afterDays }`: due again that many days after it is done; `createRoutine` `{ title, date, profileIds, days, timeOfDay, trackHabit?, points?, emoji? }` makes a weekly routine with no end. Both resolve with one chore per person, in the order given. `setDone` `{ id, date, version, done }` works on any chore except a skipped day or an Up for Grabs chore that repeats (`unsupported`); an Up for Grabs chore also needs `doneBy`, the profile id of who did it (since 1.39.0). Skylight's list does not show it afterwards: `profile` stays `null`, so keep it yourself if you need it. `skip` and, since 1.39.0, `unskip` `{ id, date, version }` work on a chore that repeats on a schedule and is not a routine. `update` takes `{ id, date, version }` with `title`, `points`, `time` or `profileId` (neither on a routine, and no `profileId` on an Up for Grabs chore) or, for a one-off, `newDate`; a repeating chore changes from that day on and, except on its first day, comes back with a **new id**, so always keep the id `update` returns. `delete` needs `scope: "one" | "future" | "all"` on a repeating chore (`scope_required`; no `one` for a routine) and takes none on a one-off.
- **Decide whether a chore repeats from its `recurring` field, never from its id.** A routine's id is `{series}-{date}-{HHMM}`, a repeating chore's is `{series}-{date}`, and a repeating chore's first day has a plain number, like a one-off. `chores.list` items carry `version`, `skipped`, `description` and `emoji`. A skipped day has `done: false`, so check `skipped` too before showing it as due. Since 1.39.0 `renews` is `{ every, unit }` for a chore that comes back after it is done: `recurring` is false, a delete takes no `scope` and removes all of it, and its id changes when it is marked done, so keep the chore `setDone` resolves with.
- **Lists** (since 1.36.0): `create` `{ label, kind, color?, hidden? }` (`kind` is `"shopping"`, `"to_do"` or `"other"`), `update` `{ id, version, label?, kind?, color?, hidden? }`, `createItem` `{ listId, label, section? }`, `updateItem` `{ listId, id, version, label?, done?, section? }`. Moving an item to a section goes on its own, not together with `label` or `done`, because the app sends it as a separate request. `lists.list` and `lists.items` entries now carry `version`, and lists `hidden`. `delete` `{ id, version }` removes a list and everything on it; `deleteItems` `{ listId, items: [{ id, version }] }` removes 1 to 200 items in one request, all or nothing (for Clear Completed, pass the `done` ones).
- **Rewards**: `list()` gives the open ones as `{ id, title, points, profile, profileId, respawns, description, emoji, redeemedAt, version }`, and `list({ redeemedSince })` the redeemed ones from that day on instead. `balances` gives each person's stars (`balance`, `lifetime`). `create` takes `{ title, points, profileIds, respawns?, description?, emoji? }` and makes one reward per person, `delete` `{ id, version }`. Since 1.37.0: `update` `{ id, version, title?, points?, respawns?, description?, emoji? }`; `redeem` and `unredeem` `{ id, version }` (`redeem` returns the redeemed reward, whose `version` is the one `unredeem` needs; a reward that comes back does so under a new id); `adjustStars` `{ profileId, by, balance }`, where `balance` is the balance the person was shown: Skylight adds what it is sent, so a repeated call would count twice, and the check makes the second one `stale`. Too few stars is `not_enough_stars`.
- **Task Box**: `list`, `create` `{ title, emoji?, routine?, points? }`, `delete` `{ id, version }`. Templates have no person and no date.
- **Messages**: `list({ from, to })` (at most 31 days), `create` `{ text, profileIds?, fromProfileId?, readAloud?, sendAt?, repeatWeeklyUntil? }` (300 characters, our limit; `profileIds` left out means everyone, and an empty list is refused rather than read as everyone; `sendAt` is a local `YYYY-MM-DDTHH:MM` in the future, and `repeatWeeklyUntil` the last date it may show), `update` `{ id, version, date?, text, fromProfileId?, sendAt? }` for a message on every device, once or weekly until a date (others are `unsupported`; a weekly one changes on every day it shows and takes no `sendAt`), `delete` `{ id, version, date? }`. Without `date` (the day it shows), update and delete reach messages within 31 days of today. Every showing of a repeating message has the same id. A recording's audio link is never returned.
- **Recipes** (since 1.38.0, under `meals`; Plus): `recipes()` gives `{ id, title, categoryId, version }`, and `recipe(id)` adds `description` and the category's name. `createRecipe` `{ title, category, description? }`, `updateRecipe` `{ id, version, title?, category?, description? }` (an empty `description` clears it) and `deleteRecipe` `{ id, version }` (meals planned from it stay; since 1.39.0 `withMeals: true` deletes them too, and the preview lists them in `meals`), each with its preview (`previewCreateRecipe` and so on). `category` is an id from `meals.categories()`.
- **Recipe to grocery list** (since 1.38.0): `previewRecipeGroceries` `{ id, version }` has Skylight pick the items out of the recipe's text and returns `{ draftId, version, list, items: [{ id, label, section, onList }] }`. Show them with checkboxes, then `addRecipeGroceries` `{ draftId, version, itemIds }` puts the chosen ones on the list and returns them. This is the one preview that is not a pure read: the picked items wait in Skylight as drafts that no list shows. It takes a second or more; after about 20 it gives up with `draft_not_ready`. `no_items` means Skylight found no ingredients, or they were all added already. The preview asks Skylight a second time by itself before saying so. Skylight has wrongly found nothing in a recipe that had ingredients (twice, 2026-12-22, cause unknown), so offer a "try again" (a new preview) rather than calling the recipe empty. `onList` means an open item of that name is there already, and adding makes a second one.
- **Live status (2026-12-22)**: `node scripts/library-household-live-check.mjs --list` passed on a real frame: chores, routines, lists, rewards and Task Box templates, each read back and undone. Not run live: changing a chore's person, monthly repeats, and writing messages through the library (add `--message` to send one, which shows on every device). For 1.37.0 the same day, with `--later-message --event`: reward edit, redeem and undo, stars, a weekly message in the evening (created, edited from its second day, deleted), a countdown turned on and off, and notes on a whole series. Not run live: moving a message with `sendAt`, and editing a weekly message that has already started.

### Photos (experimental, since 1.39.0)

Needs Skylight Plus. All of it has run against a real frame through the library (2027-01-01).

```js
const { photos, next } = await sky.photos.list();                       // about 30; pass { page: next } for more
await sky.photos.upload({ data: jpegBytes, caption: "Beach" });         // a Uint8Array, never a path or a link
await sky.photos.setCaption({ id, version, caption: "Beach day" });     // an empty string clears it
const album = await sky.photos.createAlbum({ title: "Summer" });
await sky.photos.updateAlbum({ id: album.id, version: album.version, addPhotoIds: [id] });
```

- Every write has its preview (`previewUpload`, `previewSetCaption`, `previewDelete`, `previewCreateAlbum`, `previewUpdateAlbum`, `previewDeleteAlbum`) and the usual contract.
- `list` gives `{ id, kind, addedAt, caption, version }`, with one request for each photo on the page because Skylight's feed has no captions, so do not call it on a timer; and `albums` `{ id, title, editable, inSlideshow, photos, videos, version }`. **No function returns a link to a picture**: Skylight's are signed and open the photo for anyone who has one.
- `upload` takes a JPEG up to 25 MB and sends it as given: strip place and camera data first if you do not want it on Skylight. `upload_failed` means nothing reached the frame. The bytes go to Skylight's own Amazon S3 storage, signed with short-lived credentials that Skylight gives for that upload; your Skylight sign-in is never sent there.
- `delete` `{ id, version }` removes one photo for good, from the frame and every album. `deleteAlbum` leaves the photos. An album Skylight keeps itself is `not_editable`.
- `updateAlbum` reads back the title only: Skylight's list gives sizes, not contents, so compare `photos` before and after. If it stops halfway it throws `outcome_unknown`.

### Calendar feeds (experimental, since 1.30.0)

A subscribed calendar (a school, team, league or holiday link) is added by its address. That address works like a password: anyone holding it can read the calendar. So the library takes it in exactly two functions and sends it to exactly one place, the body of Skylight's add call on the pinned host. It is never returned (a feed shows only its scheme and host), never logged, and never put in an error message, whatever Skylight answers. Skylight fetches the feed itself; the library never contacts the feed's host.

```js
const p = await sky.calendar.previewAddFeed(address, { people: ["Alex"] }); // { action, host, people, alreadySynced, existing }: reads only
const f = await sky.calendar.addFeed(address, { people: ["Alex"] });        // { status: "added" | "already_synced", id, name, host, people }
await sky.calendar.previewSetFeedPeople(f.id, ["Alex", "Sam"]);             // { feed, people, changes }
await sky.calendar.setFeedPeople(f.id, ["Alex", "Sam"]);                    // the feed as read back
await sky.calendar.previewRemoveFeed(f.id);                                 // { feed, effect }
await sky.calendar.removeFeed(f.id);                                        // { removed: true, id } once it reads back gone
```

- Preview and commit take identical arguments and run one check against fresh reads. `people` are profile names from `profiles.list()`, matched exactly (case-insensitive); an unknown or ambiguous name is `unknown_profile`, never guessed.
- **Add**: Skylight reads the feed, names the calendar from it and makes a label for it. The library then finds the new calendar in `calendar.sources()`, links the people (keeping that label, since Skylight replaces the whole set), and reads back. `people` may be left out: the feed then shows under its own label only.
- **Already synced**: Skylight matches feeds on the exact text, so on its own it adds the `webcal://` form of a link already synced over `https://` as a second calendar (seen live, 2026-11-03). The library treats the `webcal://`, `webcals://`, `https://` and `http://` forms of one link as one feed (the host's case ignored, the rest compared exactly): the preview says `alreadySynced: true` and names the feed in `existing` (`{ id, name, host, people }`, since 1.31.0; `null` when not synced), and `addFeed` resolves `status: "already_synced"` with the existing feed and adds nothing. Its people are left as they were; change them with `setFeedPeople`. The comparison happens inside the library against Skylight's stored copy, which is never returned. If Skylight itself answers "already synced" for a link the library did not match, `id` and `name` are null.
- **Remove**: feeds only. An account calendar is `not_a_feed`, and the calendar new events are saved to is refused (`unsupported`). The feed's events and its label leave the calendar and the wall; the feed itself is not changed.
- **People**: `setFeedPeople(id, people)` replaces the linked profiles. `people` is never empty (`bad_input`; to stop a feed, remove it). The feed's own label is kept. Asking for the people it already has writes nothing.
- **Codes**: `invalid_feed_address` (the message says why and never repeats the address; since 1.33.0 `addressReason` names why, to map to your own words: `not_text`, `empty`, `spaces`, `scheme`, `pasted_twice`, `not_a_url`, `credentials` for a `user:pass@` link, or `local_address` for a host only a home or office network can reach, such as localhost, a one-word name, `.local` or a private IP; nothing is read or sent for any of these), `feed_rejected` (Skylight could not read it as a calendar, `status` 422; nothing added), `not_a_feed`, `not_found`, `unknown_profile`, `bad_input`, `unsupported`, plus the usual `read_failed`, `skylight_refused`, `outcome_unknown` (after its own read-back, as for events) and `not_confirmed` (with the calendar id in `feedId` when known, since 1.31.0, and in `eventId` as before). An add whose people did not link is `not_confirmed` with the new id in `feedId`: the feed exists, so call `setFeedPeople`, not `addFeed` again.
- **Live status (2026-12-04)**: run on a real frame with `scripts/library-feeds-live-check.mjs` and a public holidays feed, 21 of 21 checks: add with one person, the `webcal://` form after the `https://` one returned `already_synced` (same id, no second calendar), people changed and read back, remove read back gone, no address in any output. The feed's events were readable within 2 seconds of the add (Skylight imports them during the add call; a large feed or slow host was not tried). Not run live: the error paths.
- **Unreachable feeds (captured 2026-12-11, web app)**: a host that never resolves and a host that answers with a 404 page both get the same 422 from Skylight, and no calendar is created, so both are `feed_rejected`. Skylight doesn't tell the two apart, so neither can the library. A local-network host is refused by the library before sending.
- **No sync status**: Skylight's calendar list has no status, last-sync or error field for a feed, and its app shows none (captured 2026-12-11), so the library can't report one.
- **Not known**: what happens with a host that hangs (timeout), how often it re-fetches a feed, and any limit on feeds per frame (seven have been synced at once). Unit-tested against a faked Skylight; the live check is `node scripts/library-feeds-live-check.mjs` (asks for a public test feed's address in a hidden prompt, adds it, tries the other scheme form, changes people, removes it, prints no address). The underlying calls (`calendars add`, link, unlink, remove) were run live through the CLI and the MCP tools on 2026-11-03.

### Signing in from your own app (setup entry, experimental)

An app that keeps its own credential store signs in with the same browser-paste flow as the CLI, through a separate entry. Call it from a setup page only, and protect that page yourself.

```ts
import { beginLogin, completeLogin, loginStatus } from "@davidwoods/skylight-mcp/setup";

const { loginUrl } = await beginLogin({ pending });          // show loginUrl; the person signs in at Skylight
await completeLogin({ pending, credential, redirectUrl });   // the https://ourskylight.com/welcome?code=... address they paste
await loginStatus({ credential });                           // { signedIn, expired, expiresAt }
```

- `pending` is your store for the ten-minute pending sign-in: `save(value)` and an atomic `take()` (read and delete in one step). `credential` is the same store you give `createSkylight`.
- Nothing secret is returned: the credential is written straight into your store. PKCE (S256) and the state check are always on, and a pending sign-in works once.
- The pasted address must be the Skylight redirect (`https://ourskylight.com/welcome`); anything else is refused before any request and is never echoed in an error. There is no host or fetch option.
- Give each app its own sign-in. Refresh tokens rotate, so two apps sharing one credential break each other. A new sign-in did not interrupt two other sessions on the same account: both kept reading in the minutes after it (2026-11-09) and again about 36 hours later, after at least one token refresh each (2026-11-11), with a further sign-in in between. This is one account observed on two days, not a guarantee from Skylight.
- Verified against live Skylight under Node on 2026-11-09, and inside the Workers runtime (`nodejs_compat`) against a stubbed token endpoint. Not yet run with a Durable Object store.

## Skylight API calls used

All calls go to `https://app.ourskylight.com/api` (pinned in code). `{f}` is the frame ID. "Live" means run against a real frame by this project; everything else came from upstream and has not been re-run. Messages and meal edit/delete send `Skylight-Api-Version: 2026-10-15`, the version the web app sends; other calls use the client default.

| Function | Calls |
|----------|-------|
| Calendar | `GET/POST /frames/{f}/calendar_events` (live), `PUT /calendar_events/{id}`, `DELETE /calendar_events/{id}` (live), `GET /frames/{f}/source_calendars` (live), `PUT /source_calendars/{id}` (the name shown), `PUT /source_calendars/{id}/source_calendar_categorizations` (whose calendar it is), `DELETE /source_calendars/{id}`, `POST /frames/{f}/webcal_accounts` (add a feed; command line and library only) |
| Messages | `GET /frames/{f}/nudges?after&before`, `POST /nudges` (everyone or `category_ids`), `PATCH /nudges/{id}`, `DELETE /nudges/{id}` (all live) |
| Meals | `GET /meals/categories`, `GET/POST /meals/sittings`, `PATCH/DELETE /meals/sittings/{id}/instances/{date}` (all live) |
| Recipes | `GET/POST /meals/recipes`, `GET/PATCH/DELETE /meals/recipes/{id}` (a delete sends `?apply_to_sittings=`, `true` to take the planned meals too), `POST /meals/recipes/{id}/add_to_grocery_list`, `GET /auto_creation_intents/{id}` and its `/created_list_items`, `POST /auto_creation_intents/{id}/created_list_items/bulk_approve`. All captured from the web app |
| Profiles and family | `GET /frames/{f}/categories` (live), `DELETE /categories/{id}` (delete a label; `?reassign_to_category_id=` merges it into another), `GET /frames` (setup), `GET /frames/{f}`, `GET /frames/{f}/devices`, `GET /api/avatars`, `GET /api/colors` |
| Chores and routines | `GET /frames/{f}/chores` (live; `include_up_for_grabs`), `POST /chores/create_multiple`, `PUT /chores/{id}` (flat, changed fields only; re-keys a repeating chore), `DELETE /chores/{id}` (one-off) or `?apply_to=one\|future\|all` (repeating), `PUT /chores/{series id}/completions` (`status` `complete`/`pending`/`skipped`; `instance_date` for a repeating chore, plus `instance_time` for a routine; `category_id` for who did an Up for Grabs chore; `pending` also undoes a skip). A chore due again after it is done is created with `renewal_interval` and `renewal_unit`. All captured from the web app |
| Task box | `GET /frames/{f}/task_box/items` (live), `POST /frames/{f}/task_box/items`, `DELETE /frames/{f}/task_box/items/{id}` (live) |
| Lists | `GET/POST /lists`, `GET/PUT/DELETE /lists/{id}`, `POST /lists/{id}/list_items`, `PUT /lists/{id}/list_items/{itemId}`, `PUT /lists/{id}/list_items/bulk_update_section`, `DELETE /lists/{id}/list_items/bulk_destroy` (one item or many), `POST /frames/{f}/auto_creation_intents` and `GET /auto_creation_intents/{id}` (organize a grocery list into sections) |
| Rewards | `GET/POST /rewards`, `PATCH/DELETE /rewards/{id}`, `POST /rewards/{id}/redeem`, `POST /rewards/{id}/unredeem` (both without a body), `GET/POST /reward_points` |
| Photos | `GET/POST /frames/{f}/albums`, `PATCH/DELETE /albums/{id}`, `POST /albums/add_to` and `/remove_from`, `GET /messages/{id}` (the caption), `PUT /messages/{id}/caption`, `DELETE /messages/destroy_multiple` (captured 2027-01-01), `GET /frames/{f}/messages?page_token=` (the photo feed, cursor-paged from `__START__` by `meta.next_page_token`; captured from the web app 2026-12-18; used by `photos export` and the photo tools). Upload: `GET /messages/cloud_upload_credentials`, a signed `PUT` to Skylight's S3 bucket (the one call to another host, without the sign-in), `POST /messages/uploads` |

The planning tools make no calls of their own; they combine the calendar, chore, meal and list calls above.

## Example Queries

Once configured, you can ask Claude things like:

- "What's on my calendar today?"
- "What chores do I need to do this week?"
- "Add 'take out trash' to my chores for tomorrow"
- "What's on the grocery list?"
- "Add milk to my task list"
- "Who are the family members on Skylight?"
- "How many reward points does each person have?"

## Development

```bash
# Run in development mode (with hot reload)
npm run dev

# Build
npm run build

# Run tests
npm test

# Type check
npm run typecheck
```

### Live tests

`npm test` uses mocked network calls and is what CI runs. A separate, opt-in
suite runs the real tools against your own Skylight frame to catch drift in
Skylight's API: read smoke checks, response-shape contract checks, and a
create/edit/move/delete round trip on a throwaway meal. It does nothing unless
you set `SKYLIGHT_LIVE=1`, never sends messages, and cleans up after itself.
Each test is one file in `tests/live/`, so adding or removing one is adding or
deleting a file. See [tests/live/README.md](tests/live/README.md).

```bash
SKYLIGHT_FRAME_ID=your_frame_id SKYLIGHT_TIMEZONE=America/Los_Angeles \
SKYLIGHT_LIVE=1 npm run test:live
```

Each new terminal starts without these variables; if one is missing the suite
says which and prints the full command. To keep them, add the `export` lines to
`~/.zshrc` (or `~/.bashrc`). On Windows PowerShell use `setx` and open a new window.

Set `SKYLIGHT_TIMEZONE` to your frame's zone. It defaults to `America/New_York`,
which shifts every date window the suite asks for if your frame is elsewhere.
Sign in first with `skylight-mcp auth login`.

## API Documentation

This MCP server is built on top of the reverse-engineered Skylight API. The API endpoints were documented using the [skylight-api](https://github.com/TheEagleByte/skylight-api) project, which converts browser network traffic (HAR files) into an OpenAPI specification.

**API Resources:**
- [Interactive API Docs (Swagger UI)](https://theeaglebyte.github.io/skylight-api/swagger.html)
- [API Reference (ReDoc)](https://theeaglebyte.github.io/skylight-api/redoc.html)
- [OpenAPI Specification](https://theeaglebyte.github.io/skylight-api/openapi/openapi.yaml)

If you discover new API endpoints or find issues with the current documentation, please contribute to the [skylight-api](https://github.com/TheEagleByte/skylight-api) repository.

## Contributing

Contributions are welcome! Here's how you can help:

1. **Fork the repository** and create a feature branch
2. **Make your changes** with clear, descriptive commits
3. **Run tests** (`npm test`) and linting (`npm run lint`) before submitting
4. **Open a pull request** with a description of your changes

### Development Setup

```bash
git clone https://github.com/dwooods/skylight-mcp.git
cd skylight-mcp
npm install
npm run dev  # Start with hot reload
```

### Areas for Contribution

- Adding support for new Skylight API endpoints
- Improving error handling and edge cases
- Enhancing documentation
- Writing additional tests

## Issues & Support

See [SUPPORT.md](SUPPORT.md) for what to run first and what must never be pasted into an issue.

- **Bug reports and feature requests**: [open an issue](https://github.com/dwooods/skylight-mcp/issues/new/choose) and pick a template.
- **Security problems**: use private vulnerability reporting, not a public issue (see SUPPORT.md).

## License

MIT

## Disclaimer

This is an unofficial integration, not affiliated with or endorsed by Skylight. The Skylight API is reverse-engineered from observed app and web traffic and may change without notice. Sign-in reuses the mobile app's OAuth client. Skylight's [Terms of Service](https://myskylight.com/tos/) prohibit unsupported access and reverse engineering (§5.4) and allow account suspension (§16); you take that risk for the account you use. This project only exposes features your Skylight subscription includes. Use at your own risk.
