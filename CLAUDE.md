# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

MCP server enabling AI assistants to interact with the Skylight family calendar API (calendar, chores, lists, tasks, rewards, meals, photos).

Base API URL: `https://app.ourskylight.com`

## Commands

```bash
npm install
npm run build          # Compile TypeScript
npm run dev            # Development with hot reload (tsx watch)
npm test               # Run vitest tests
npm test -- dates      # Run single test file (matches filename)
npm run test:coverage  # Tests with coverage
npm run lint           # ESLint
npm run typecheck      # tsc --noEmit
npm run generate:types # Generate TypeScript types from OpenAPI spec
```

## Architecture

**Two-tier tool system**:
1. `api/endpoints/*.ts` (11 modules) - Low-level HTTP wrappers for each API resource
2. `tools/*.ts` (9 modules) - MCP tool definitions with Zod parameter validation

**Tool Registration**: Each domain exports `registerXxxTools(server)` called from `server.ts`. Plus-only tools are conditionally registered based on subscription status.

**Key files**:
- `config.ts` - Zod-validated env config supporting two auth methods
- `api/client.ts` - HTTP client with Bearer/Basic auth, auto-login, subscription status tracking
- `api/auth.ts` - Browser-style OAuth login flow for email/password authentication
- `api/generated-types.ts` - Auto-generated types from OpenAPI spec
- `utils/dates.ts` - Parses "today", "tomorrow", day names, YYYY-MM-DD

## Authentication

Two methods supported (validated via Zod refinement in `config.ts`):

1. **Email/Password** (recommended): Set `SKYLIGHT_EMAIL` and `SKYLIGHT_PASSWORD`. Server reproduces the Skylight web OAuth flow (`/oauth/authorize` -> login form -> `/auth/session` -> `/oauth/token`) and then uses the returned bearer token for API requests.
2. **Manual Token**: Set `SKYLIGHT_TOKEN` and optionally `SKYLIGHT_AUTH_TYPE` (bearer/basic).

Both require `SKYLIGHT_FRAME_ID` (household identifier from API URLs like `/api/frames/{frameId}/chores`).

**Note**: Email/password auth now resolves to a bearer token. Manual token auth still supports either `bearer` or `basic`.

## Plus Subscription

Some features require a Skylight Plus subscription. The server detects subscription status from the login response (`subscription_status: "plus"`). Plus-only tools are not registered for non-Plus users.

**Plus-only domains**: Rewards, Meals, Photos. Subscription status is inferred after login from live API access.

## MCP Tools (35+ total)

### Base Tools (Always Available)

| Category | Tools |
|----------|-------|
| Calendar | `get_calendar_events`, `get_source_calendars`, `create_calendar_event`, `update_calendar_event`, `delete_calendar_event` |
| Chores | `get_chores`, `create_chore`, `create_routine`, `update_chore`, `complete_chore`, `skip_chore`, `delete_chore` |
| Lists | `get_lists`, `get_list_items`, `create_list`, `update_list`, `delete_list`, `create_list_item`, `update_list_item`, `delete_list_item` |
| Tasks | `create_task` |
| Family | `get_family_members`, `get_frame_info`, `get_devices` |
| Misc | `get_avatars`, `get_colors` |

### Plus-Only Tools

| Category | Tools |
|----------|-------|
| Rewards | `get_rewards`, `get_reward_points`, `create_reward`, `update_reward`, `delete_reward`, `redeem_reward`, `unredeem_reward`, `adjust_stars` |
| Meals | `get_meal_categories`, `get_recipes`, `get_recipe`, `create_recipe`, `update_recipe`, `delete_recipe`, `delete_recipe_with_meals` (local only), `add_recipe_to_grocery_list`, `get_meal_sittings`, `create_meal_sitting` |
| Photos | `get_photos`, `get_albums`, `upload_photo` (local only), `update_photo_caption`, `create_album`, `update_album`, `delete_album` and `delete_photos` (local only) |

## Technical Details

- **Runtime**: Node.js 18+
- **Module System**: ESM (`"type": "module"`)
- **TypeScript**: ES2022 target, NodeNext module resolution, strict mode
- **API Format**: JSON:API patterns (type, id, attributes, relationships)
- **Timezone**: Defaults to America/New_York, configurable via `SKYLIGHT_TIMEZONE`
- **Type Generation**: Uses `openapi-typescript` to generate types from `skylight-api` OpenAPI spec

## Versioning & Releases

Releases are manual. There is no tag-triggered workflow: `.github/workflows` holds only CI and the secret scan.

**Release Process**:
1. Bump the version in four places: `package.json`, `package-lock.json` (lines 3 and 9), and the `VERSION` constant in `src/worker/index.ts`. Move the CHANGELOG's Unreleased entries under a `## [X.Y.Z] - date` heading.
2. Merge the release PR first (CI runs lint, type checks and tests on it).
3. The maintainer then runs `npm publish` from the clone on main (2FA is interactive) and, when tools or tool text changed, `npm run worker:deploy:local` for the hosted Worker.
4. Verify: `doctor` from the published package (from outside the clone, no `SKYLIGHT_` variables set) and the Worker's `/version`.

## API Quirks

- **Calendar date_max is exclusive**: When querying calendar events, `date_max` is treated as exclusive. The code adds 1 day to include events on the end date.
- **Calendar date_min drops all-day repeats**: A repeating all-day event is left out when `date_min` is its own last day (a one-day search missed New Year's Day). `getCalendarEvents` asks from 1 day earlier and drops what was over, so read events through it, never through the endpoint directly.
- **Auth format**: Managed email/password auth now uses OAuth and bearer tokens. Manual token auth may still use bearer or basic depending on the captured token.

- **A chore that comes back after it is done is not "recurring"**: Skylight stores `recurring: false` with `renewal_interval` and `renewal_unit`. Its id is plain until it is done, then `{series}-{date}`. Decide from `choreInstance`, never from the id. A delete takes no scope and removes all of it.
- **Photo upload is the one call that leaves the API host**: `photo-upload.ts` builds the S3 host from a checked bucket and region. Never send the sign-in there, and never log or return the storage credentials or a signed picture link.

## README support matrix

Any change that adds, removes, renames or re-classifies a tool, or changes what a tool can and cannot do
(new limits, hosted vs local availability, live-test status), must update the "What is supported" and
"Available Tools" sections of README.md in the same change. `tests/readme.test.ts` fails if a tool in
`TOOL_EFFECTS` is missing from the README or its effect differs.
