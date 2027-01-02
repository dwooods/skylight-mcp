# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- Refreshed the lockfile, which clears six dependency alerts (`cross-spawn`, `hono`, `vite`, `js-yaml`). None was reachable through this project, and new installs from npm already got the fixed versions.

## [1.39.0] - 2027-01-01

Built from a web app capture of 2027-01-01. Run live the same day: undoing a skip, both new repeats, deleting a recipe with its planned meals, uploading and deleting a photo, captions and albums. Two things only the live runs showed: Skylight's photo feed leaves captions out, so they are read photo by photo; and its chore list does not say who did an Up for Grabs chore, so that is checked against Skylight's answer instead. Completing one and undoing it both passed live. These ran through the library; of the MCP tools, only `delete_recipe_with_meals` was run live.

### Added
- **Photos.** `get_photos`, `update_photo_caption`, `create_album` and `update_album`, also on the hosted server. `upload_photo` (a JPEG from this computer), `delete_photos` and `delete_album` on the local server only. Library: `photos.*`, each write a preview/commit pair, with the new error code `upload_failed`. No link to a picture is ever returned.
- **Up for Grabs chores can be completed.** `complete_chore` takes `doneBy`, who did it; library `setDone` the same, as a profile id. Skylight's chore list does not show afterwards who did it (`profile` stays null). Undoing puts the chore back up for grabs.
- **A skip can be undone.** `skip_chore` with `undo: true`; library `chores.unskip`.
- **Two more chore repeats.** The same weekday every month, such as the 4th Friday (`repeat: "monthly_weekday"`; library `on: "weekday"`), and due again N days after it is done (`repeatAfterDays`; library `repeat: { afterDays }`).
- **Delete a recipe together with the meals planned from it.** `delete_recipe_with_meals` on the local server; library `deleteRecipe` with `withMeals: true`. The preview names the days.

### Changed
- The hosted server now has the photo tools that read, caption and arrange. Before, it had none.
- `chores.list` items carry `renews`, and chore versions are computed differently: read again before changing a chore read with an older version of the library.

### Fixed
- `get_albums` called every album "Untitled Album". It now shows the real titles and sizes, and leaves out the thumbnail links.
- A chore that comes back after it is done was treated as a repeating one once it had been done, so completing it again and deleting it sent requests the app does not send. It is now recognised.
- The hosted sign-in page said the server cannot delete anything. It now lists what it can delete.

## [1.38.1] - 2027-01-01

Mocked tests only: this version has not been run against a real frame. What Skylight does, and the same way around it, was seen live in another app on 2027-01-01.

### Fixed
- **A search that starts on a holiday's own day now shows the holiday.** Skylight leaves a repeating all-day event (a holiday, a birthday) out when the search starts on its last day, so "what's on January 1?" missed New Year's Day. Every event read now asks Skylight from a day earlier and drops what was already over. This covers `get_calendar_events`, `get_week_overview`, `find_conflicts`, `find_free_slots`, the label counts, and the library's `calendar.events`. Updating or deleting such an event looks it up by its day, so that lookup is fixed too. A repeating all-day event that lasts several days is covered on its last day; its middle days have not been checked against Skylight.
- On a computer set to a timezone east of UTC, event searches left out the last day asked for, so a one-day search came back empty.

## [1.38.0] - 2026-12-22

Built from two web app captures of recipes and the grocery list (2026-12-22). The library functions passed `scripts/library-recipes-live-check.mjs --groceries` on a real frame (2026-12-22). Of the MCP tools, only `add_recipe_to_grocery_list` has been run live (2026-12-22). Known oddity: Skylight's picks vary: it twice found nothing in a recipe that had ingredients, and 15 repeats of the same steps all found them. The cause is unknown, so the tools ask a second time before saying nothing was found.

### Changed
- **`add_recipe_to_grocery_list` previews first and needs `confirm: true`.** Skylight picks the items out of the recipe's text itself, and its app shows them for review before anything reaches the list. The tool now does the same: the preview names the items, marks those already on the list and returns a `draftId`; `skip` leaves items out. Before, it sent a request the app does not make, whose effect was never checked. `plan_week_meals` with `addRecipesToGroceryList` uses the app's request too, adds everything Skylight picked, and names it in the reply.
- `create_recipe` saves under Dinner when no category is given (the app always sends one), and takes a category by name or ID.

### Fixed
- `update_recipe` sends the whole recipe, as the app does; what you leave out stays as it is. It can also move a recipe to another meal category, and refuses a call that changes nothing.
- `delete_recipe` names the recipe in its preview, and sends the app's "This recipe" choice, which does not ask for planned meals to be deleted. Before, that choice was left out of the request.
- A recipe ID that is not a number is refused before any request.

### Added
- Library: `meals.createRecipe`, `updateRecipe` and `deleteRecipe`, each a preview/commit pair, and `meals.previewRecipeGroceries` / `addRecipeGroceries` to choose which ingredients go on the grocery list. `meals.recipes()` and `meals.recipe()` carry `categoryId` and `version`. New error codes: `draft_not_ready` and `no_items`.

## [1.37.0] - 2026-12-22

Built from two web app captures of messages, events and rewards (2026-12-22). The library functions passed `scripts/library-household-live-check.mjs --later-message --event` on a real frame (2026-12-22), except moving a message with `sendAt`. The MCP tools have not been run live.

### Fixed
- **`update_reward`, `redeem_reward` and `unredeem_reward` sent requests the app does not make** (a JSON:API wrapper, and a body on a call that has none). They now send the app's own. An update carries the whole reward, so changing the cost keeps the description and emoji.
- `delete_message` and `update_message` could not reach a message more than 31 days from today. Give its `date`.

### Added
- `send_message`: `sendAt` shows a message at a set time and `repeatWeeklyUntil` repeats it every week. A past time is refused: Skylight accepts one without complaint and files the message in the past.
- `update_message` works on messages to named profiles (who it is for stays as it was) and on weekly messages (every showing changes), and `sendAt` moves a one-time message.
- `adjust_stars`: give a person stars or take some away, never below zero, with the balance read back. Also hosted.
- `redeem_reward` checks the balance and whose reward it is before spending anything.
- `countdown` on `create_calendar_event` and `update_calendar_event`, for one-off events on Skylight's own calendar.
- `update_calendar_event` changes the notes of a whole series (scope `all`) on Skylight's own calendar.
- Library: `rewards.update`, `redeem`, `unredeem` and `adjustStars`, each a preview/commit pair, and `rewards.list({ redeemedSince })`; `description` and `emoji` on `rewards.create`; rewards carry `description`, `emoji` and `redeemedAt`. `messages.create` takes `sendAt` and `repeatWeeklyUntil`; `messages.update` and `delete` take `date`, and `update` takes `sendAt`. Events carry `countdown`, and `calendar.create` and `update` take it; `changes.notes` works on a whole Skylight series. New error code: `not_enough_stars`.

## [1.36.0] - 2026-12-22

Built from two web app captures of lists and chores (2026-12-22). The library functions passed `scripts/library-household-live-check.mjs --list` on a real frame (2026-12-22), except changing a chore's person and monthly repeats, which it does not cover. The new MCP tools have not been run live.

### Fixed
- **Deleting a repeating chore could go out without a scope.** Skylight uses three id forms: `{series}-{date}-{HHMM}` for a routine, `{series}-{date}` for a repeating chore that is not a routine, and a plain number for that chore's first day. Only the first was recognised, so the other two were treated as one-off chores by `delete_chore` (and by the library's `chores.delete` in 1.35.0, never published). What Skylight does with such a request is unknown. The chore is now read first and its own `recurring` field decides; an id that cannot be found is refused.
- `create_list`, `update_list`, `create_list_item`, `update_list_item` and `update_chore` on a one-off sent a JSON:API wrapper, the format Skylight's other writes ignore or reject. They now send the app's flat bodies. List updates start from the current list, so a rename keeps the color, the hidden setting and the default-grocery flag.
- `update_list` and `delete_list` by name need the exact name. Before, "Grocer" could delete the first list containing it. Adding an item still accepts part of a name, but prefers an exact match.
- Skipped chores no longer show as pending or overdue.
- **Chores could be missing for some people.** Skylight's app asks for chores with `filter=linked_to_profile`; these tools did not. In a live run, every chore made for a profile without Skylight's chore-chart mark was saved and then missing from the list, so `get_chores`, `get_week_overview` and the library's `chores.list` said nothing was due and a write could not be confirmed. The filter is now always sent.

### Added
- `create_chore`: `upForGrabs`, `description`, `emojiIcon`, and `repeat` `daily`, `weekly` or `monthly` with `repeatUntil`. The app's own end date is stored one day late in time zones behind UTC; this sends the day you asked for.
- `complete_chore` works on one-off and plain repeating chores, not only routines.
- `skip_chore`: skip one day of a repeating chore. Preview first; also hosted.
- `update_chore` changes the time and the person of a chore that is not a routine, and stars and title on repeating chores and routines. `delete_chore` takes scope `one`. Chore tools take `choreDate` for chores outside the usual window (a month back to two months ahead).
- `update_list_item` moves an item to a section with the app's own request.
- Lists: type `other`, and `hidden` on `create_list` and `update_list` (Hide on Device).
- `delete_completed_list_items` (the app's Clear Completed; local server only) and `organize_grocery_list` (the app's Organize). What Skylight answers when organizing finishes was not captured, so the tool compares the sections before and after.
- Library: `chores.update`, `chores.skip`, `lists.create`, `lists.update`, `lists.delete`, `lists.createItem`, `lists.updateItem`, `lists.deleteItems`, each a preview/commit pair. `chores.create` takes `upForGrabs`, `description` and `repeat`; `chores.setDone` works on every kind of chore; `chores.delete` takes scope `one`. Chores carry `skipped`, `description` and `emoji`; lists and items carry `version`.

### Changed
- `delete_list_item` sends the app's own request, and it and `delete_list` name what would be deleted in the preview.
- `create_chore` and `update_chore` refuse a time they cannot read instead of passing it on.

## [1.35.0] - 2026-12-22

### Added
- Library: chores, rewards, Task Box and messages (asked for by David, 2026-12-22). Reads: `rewards.list`, `rewards.balances`, `taskBox.list`, `messages.list`, `meals.recipe`. Writes, each a preview/commit pair with a `version` check and a read-back: `chores.create`, `createRoutine`, `setDone` (one day of a repeating chore) and `delete`; `rewards.create` and `delete`; `taskBox.create` and `delete`; `messages.create`, `update` and `delete`. Only requests already captured or run live are used, so list writes, redeeming, editing chores and rewards, one-off chore completion and scheduled messages are still missing. Not yet run live through the library: `scripts/library-household-live-check.mjs` does that and undoes everything.
- Library: `chores.list` items carry `version`. An email-shaped profile name on a chore now reads `Calendar`, as in `profiles.list`.
- `delete_label` takes `mergeInto`: Skylight's own Merge Label (`DELETE /categories/{id}?reassign_to_category_id=`, captured from the iOS app 2026-11-04). The label's events move to another label and nothing is removed. Preview first; the events are read back afterwards and any that did not move are reported. Refused into a profile. Local server only, like the rest of `delete_label`. Not yet run live on a label with events. (Reverses the 2026-11-08 "no merge" decision; asked for by David, 2026-12-22.)

### Fixed
- `create_task` sent a JSON:API wrapper, the format that made `create_chore` and `create_reward` fail with 422 until 1.17.0. It now sends the flat body captured from the web app (2026-11-08), and reports an error when Skylight returns no item. Not yet run live.
- `get_list_items` now prints the list's id and each item's id. `update_list_item` and `delete_list_item` need both, and no tool showed the item ids.

## [1.34.0] - 2026-12-18

### Added
- `skylight-mcp photos export [--out <folder>]` (`~\` also accepted on Windows): download every photo and video in the household's Skylight feed (Plus) to a folder (default `~/Pictures/skylight-export`), with `manifest.json` and an `index.html` gallery. Read-only. Re-running skips files already there (matched by item id) and resumes an interrupted run; each download is written to a temporary name and renamed when complete. CLI only, by decision on 2026-12-18: photos stay out of the MCP tools (#66), the hosted Worker and the library entry. The bearer token goes only to the Skylight API host; asset downloads carry no credentials, and signed links are never printed or saved. Skylight serves display copies (about 1200x1600), not originals. Request and response shape captured from the web app 2026-12-18. Run live on 2026-12-18 from main: 23 pages, 684 items (679 photos, 5 videos) matched against an earlier export, 0 failed, no links in the manifest or gallery. Not yet run on Windows, and a fresh download of a new item has not been exercised live.

### Verification
- Feed add errors, captured from the Skylight web app 2026-12-11: an unresolvable host and a 404 page both return 422 "not a Calendar URL", and no calendar is created. `feed_rejected` covers both. There will be no separate `feed_unreachable` code, because Skylight gives the library nothing to tell them apart.
- Feed sync status, captured from the web app 2026-12-11: `source_calendars` has no status, last-sync or error field, so `calendar.sources()` won't gain one.

## [1.33.0] - 2026-12-11

### Added
- Library: `invalid_feed_address` errors from `calendar.previewAddFeed` / `addFeed` now carry `addressReason`, a stable name for why the address was refused, so an app can show its own wording (asked for by Mantel, relayed by David, 2026-12-11): `not_text`, `empty`, `spaces`, `scheme`, `pasted_twice`, `not_a_url`, `credentials`, `local_address`. Additive: the code and messages are unchanged for the reasons that existed. The type is exported as `FeedAddressReason`. Never contains any part of the address.

### Changed
- Feed addresses with a user name or password before the host (`https://user:pass@host/...`) are now refused before anything is sent (`addressReason: "credentials"`), in the library and in `skylight-mcp calendars add`. Skylight stores the link as given and echoes it in its responses, and whether its fetcher uses such credentials is unverified. A feed already synced with credentials still lists and can still be removed or relinked.
- Feed addresses whose host only a home or office network can reach are refused before anything is sent (`addressReason: "local_address"`): localhost, a one-word host, `.local`, `.internal`, `.lan`, `.home.arpa`, and private, loopback, link-local or CGNAT IPv4 and IPv6 addresses (IPv4-mapped included). Skylight fetches feeds from its own servers, so these can never sync. Public IPs and ports are still allowed.

### Verification
- 1.32.0 multi-day weekly series on a Google-synced calendar, run live 2026-12-07 through Mantel's wall (reported by David): Mon/Tue/Wed 10:30 to 11:30 AM from 2027-03-01 until 2027-05-01, one profile. The preview's `last` was 2027-04-28, the create was confirmed, `EventDto.repeat` read back as weekly MO,TU,WE until 2027-04-28, and delete scope `all` removed every occurrence. Still not run live on Google: update scopes, delete `one` and `future`, `count`, and an interval above 1 with several days.

## [1.32.0] - 2026-12-06

### Added
- Library, asked for by Mantel (relayed by David, 2026-12-06), both additive:
  - `SeriesInput.weekdays` for `every: "week"`: a weekly series on several days, e.g. `["MO", "WE", "FR"]` (Sunday-first, no duplicates, at least one). The start's weekday must be in the set, else `invalid_repeat` (as for meals): RFC 5545 would make an off-pattern start an extra occurrence, so the library refuses rather than guess. The plan's `rule`, `first` and `last` cover every day ("every week on Mon, Wed and Fri, last on ..."); `count` counts occurrences (each day once), still at most 120; the 731-day span is unchanged. Sent as one rule with a BYDAY list, the shape the Skylight web app's event form sends (captured 2026-12-06: `RRULE:FREQ=WEEKLY;INTERVAL=1;UNTIL=…T235959Z;WKST=SU;BYDAY=MO,TU,WE`, stored and returned as sent, one `seriesId` across all days); the read-back compares the stored day set. The end is still the end of the UTC day of the last start: the app sends the picked date itself, and on a live 7 PM Pacific series "until Tue" the Tuesday was not shown.
  - Live check script `scripts/event-weekdays-live-check.mjs` (create, scope all time change, scope one, delete one, future and all; writes to Skylight's own calendar and cleans up).

### Verification
- Captured from the Skylight web app on 2026-12-06 (Payload and Response only): a Mon/Tue/Wed weekly event, its read (one `seriesId` across days, rule returned as sent), a scope-one edit as read (`detached`, no rule), and a scope-`all` delete through the MCP tool that also removed the detached day.
- Run live on 2026-12-06 from the branch on the Mac with `scripts/event-weekdays-live-check.mjs`, on Skylight's own calendar: 14 of 14 checks passed. Create Mon/Wed/Fri 7 PM Apr 5 to 23, 2027 (9 occurrences, including the 7 PM Friday on the until date), one `seriesId`, `repeat` read as MO,WE,FR until the 23rd; update scope `all` to 6 PM kept all 9 days and the day set; scope `one` on a Wednesday detached only that day; delete `one`, `future` from a Wednesday (the Monday before it stayed) and `all` (the detached day included). Not run live: a multi-day series on a Google calendar, `count`, and `interval` above 1 with several days.
  - `EventDto.repeat`: the stored rule's parts for a series made anywhere, `{ every, interval, weekdays?, monthlyOn?, until }` (as meals), `{ every: "other" }`, or `null` for a one-off or a detached occurrence. `until` is the last local date an occurrence can start: an event rule's UNTIL is an instant (end of a UTC day), so a 4 PM Pacific series ending on a Tuesday stores Wednesday's UTC date.

## [1.31.0] - 2026-12-04

### Added
- Library, from Mantel's review of 1.30.0 (relayed by David, 2026-12-04), both additive:
  - `calendar.previewAddFeed` now also returns `existing`: when `alreadySynced` is true, the feed already synced as `{ id, name, host, people }` (the same shape as elsewhere, scheme and host only), so the page can name the calendar before the commit; `null` otherwise.
  - The feed writes (`addFeed`, `removeFeed`, `setFeedPeople`) put the synced calendar's id in a new `feedId` field on any `SkylightWriteError` that carries an id. Most usefully: an add whose people did not link is `not_confirmed` with `feedId` set (the feed exists; offer `setFeedPeople`, not another add). `eventId` still holds the same value, so code reading it keeps working.

## [1.30.0] - 2026-12-04

### Added
- Library: subscribed calendar feeds on the package root, for Mantel's "Add a calendar" page (asked for and approved by David, 2026-12-04). Each write is a preview/commit pair with identical arguments that shares one plan, re-reads before writing, and reads back after.
  - `calendar.previewAddFeed(address, { people })` reads only and returns `{ action, host, people, alreadySynced }`; `calendar.addFeed(address, { people })` adds the feed, links the named profiles while keeping the label Skylight makes for it, reads back, and returns `{ status: "added" | "already_synced", id, name, host, people }`.
  - `calendar.previewRemoveFeed(id)` / `removeFeed(id)`: feeds only (`not_a_feed` for an account calendar; the calendar new events are saved to is refused), read back until gone.
  - `calendar.previewSetFeedPeople(id, people)` / `setFeedPeople(id, people)`: replaces the linked profiles, keeps the feed's own label, never empty, no write when nothing changes.
  - `SourceDto.people`: names of the profiles linked to a feed (empty for account calendars).
  - New error codes: `invalid_feed_address` (with the reason, never the address), `feed_rejected` (Skylight could not read it as a calendar, 422), `not_a_feed`.
- The `webcal://`, `webcals://`, `https://` and `http://` forms of one link count as one feed (host case ignored, the rest compared exactly), so `addFeed` returns `already_synced` instead of a second calendar. Skylight on its own matches the exact text only (seen live 2026-11-03). Asked for by David, 2026-12-04.

### Security
- These are the only two root functions that accept an address, an exception to "no export accepts a feed address" approved by David on 2026-12-04. The address goes only into the body of Skylight's add call on the pinned host; it is never returned, logged or put in an error, and Skylight's response text (which can echo it) is never passed through. Covered by importer-side tests that search every return value, thrown error, stderr line and request for it, mutation-checked.

### Changed
- Library: `calendar.sources()` now also reads categories (one more GET), to name each feed's people.
- Tests: `dist/` is built once in a Vitest global setup instead of in two suites' `beforeAll`. Run in parallel, one suite's `tsc` could rewrite `dist/` while the other's `npm pack` read it, which failed CI on Node 20 with "npm error encountered unexpected EOF" (2026-11-25 on #136, 2026-12-04 on this release).

### Verification
- Run live on 2026-12-04 (after the merge, before publishing) with `scripts/library-feeds-live-check.mjs` on a public holidays feed: 21 of 21 checks passed, including `already_synced` for the `webcal://` form of an `https://` feed already added; the feed's events were readable within 2 seconds of the add. Not run live: the error paths. Not known: whether an unreachable host fails or adds empty, any limit on feeds per frame.

## [1.29.0] - 2026-11-24

### Added
- Library: `createSkylight({ labels: "as-is" })`, opt-in. `calendar.sources()` and the create preview's `calendar.label` then return Skylight's own label unchanged, an email address included (a personal Google calendar is named by its address, as the Skylight app shows it). Default is `"masked"`, which keeps today's replacement, so an importer that does not ask for it sees no change. It adds only the label: never the calendar's source id or account, and event and profile labels stay masked. Anything other than the two values is refused. The importer then owns where an address is shown. Requested by Mantel (2026-11-24); decided by David.
- Library: `SourceDto.skylightDefault`, true on the calendar the Skylight app preselects for new events (Skylight's `default_for_new_events`). None marked means the household default is "No calendar" (`"skylight"`); the library does not resolve that fallback. It can be set on a calendar that is not `writable`. Asked for by Mantel (2026-11-23); verified on the real frame by a read of the source calendars (exactly one marked).

### Changed
- Library: a source calendar has the same name in `calendar.sources()` and in the `calendar.previewCreate` / `create` preview. Before, `sources()` said "Calendar" and the preview said "Google calendar" for the same email-labelled calendar. An email-shaped (or missing) label is still replaced by default, with "Google calendar" for a Google calendar and "Calendar" for any other kind, and a calendar with a real name is returned unchanged. Calendars are not numbered (an earlier draft of this release numbered same-kind placeholders; Mantel asked for that to go, 2026-11-24): two can share a placeholder, so tell them apart by `id`.

- README: the meal repeat options in the MCP tools are now recorded as run live (2026-11-20, `scripts/tools-repeat-live-check.mjs` driving the local server over stdio: create, read, a scope `all` end change with read-back, a refused scope `one` change, delete). The hosted connector's handling of the new parameter is not yet exercised. Added that script.
- README: the meal repeat options are recorded as run live through the hosted connector (2026-11-20, one throwaway series created, its end moved and deleted with scope `all`), and a monthly rule on the 31st and on the 5th Monday as run live through the library (2026-11-22, 23 of 23 steps: the days Skylight stored matched the preview's). The old "profiles read and `profileIds` not run live" line is replaced by the 2026-11-20 results. `scripts/meal-repeat-live-check.mjs` now includes both monthly rules.
- README and `scripts/meal-repeat-live-check.mjs`: two more monthly rules run live through the library (2026-11-22, 29 of 29 steps): the 29th from Jan 2027 to Mar 2028 (Skylight skipped February 2027 and stored Feb 29 2028, as the model says) and every 2 months on the 15th. Not run: yearly on Feb 29, an interval above 1 on a day or year rule.

## [1.28.0] - 2026-11-20

### Added
- Meal repeats with the options of Skylight's Plan Meal form (captured from the web app on 2026-11-20): every N day, week, month or year; weekdays for weeks; the day of the month or the nth weekday for months; an optional inclusive end date. No count, as in the app.
  - Library: `repeat` on `meals.previewCreate`/`create` takes `"weekly"` or `{ every, interval?, weekdays?, monthlyOn?, until? }`; `changes.repeat` on update replaces a series' rule with scope `"all"` only. Previews return `repeat` as the normalised object (also for `"weekly"`; this changes the preview's shape), `occurrences` (first five dates, and the last when there is an end) and `notices` (`skips_months` with the month numbers). The read-back compares the stored rule part by part. `meals.sittings` returns `repeat` per sitting (`{ every: "other" }` for rules the library does not describe). Refusals are `invalid_repeat`, or `unsupported` for scopes other than `all`, a one-off, a detached day, turning a series into a one-off, or a series whose rule is "other". Agreed with Mantel before building.
  - MCP tools: `create_meal_sitting` and `update_meal_sitting` take the same `repeat` (update: scope `all`, preview-first, read back after); `get_meal_sittings` says how each series repeats.
  - Live on the real frame through the library (2026-11-20, `scripts/meal-repeat-live-check.mjs`, 17 of 17): every 2 weeks on Mon+Wed with an end, its end moved earlier and then removed with scope `all` (same id; every earlier day exactly as before), monthly on the 1st Monday, daily with an end, yearly; each read back as asked and matching the preview's dates; all deleted. The MCP tools share the rule code but their own output was not run live.

## [1.27.1] - 2026-11-20

### Fixed
- Library writes (events and meals): a read that failed after Skylight accepted the write (the read-back) threw the HTTP client's raw error, which has no stable `code` and could carry Skylight's response text, and left the importer unable to tell the write had landed. It is now `not_confirmed` with the id. Pre-existing since 1.23.0. Found by reading the code while answering Mantel; not seen in use.
- Library writes: a read that failed before writing (in a preview or a commit's checks) also threw raw for events, and was labelled `outcome_unknown` for meals while its message said nothing was written. Both are now the new code `read_failed` ("nothing was written, safe to retry").
- Library meal write errors no longer tell the importer to "read the calendar".

### Changed
- Library writes: after `outcome_unknown` (a network or server error once the write was sent), the library reads back by itself with the usual retries. If the write shows up (create: exactly one new record that fits; update: the record as asked; delete: gone) the call resolves normally; otherwise it is still `outcome_unknown`, now meaning "not seen about two seconds later: probably not written, read before retrying". A create takes one extra read before writing, so an identical record already on that day is not taken for the new one. Suggested by Mantel.
- Any other unexpected error during a commit is reported as `outcome_unknown`, never raw.
- SECURITY.md: the library section no longer says the writes are calendar events only or that nothing deletes. It now names the meal writes, that both event and meal deletes exist behind a preview/commit pair with a `version` check, that the library has no allowlist or `confirm` flag (the importer's own user-facing yes is the gate), and that library meal writes reach detached meals the MCP tools still refuse.

## [1.27.0] - 2026-11-19

### Added
- Library: `meals.sittings()` now returns `description`, `note`, `profiles`, `profileIds`, `detached` and `version` on each sitting (`MealSittingDto`). Additive; existing fields are unchanged. The read asks Skylight for the people (`include=profiles`, API version 2026-10-15), as the MCP tools already do. Read live on the Mac on 2026-11-19 (read only; the frame held no assigned or detached meal in the window, so `profiles` and `detached` were not compared live).

- Library: meal writes. `meals.previewCreate`/`create`, `previewUpdate`/`update`, `previewDelete`/`delete`, each a preview/commit pair sharing one plan, with a `version` stale check, read-back confirmation and `SkylightWriteError` codes (new: `unknown_meal_category`). Create takes title, date, category, description, note, profileIds and `repeat: "weekly"`. A repeating meal takes scope `one`, `future` or `all`; scope `one` makes the day a meal of its own under a new id, which can then be edited (same id) and deleted without a scope. Moving a repeating or detached meal to another day is refused as `unsupported`. Request shapes captured from the Skylight web app on 2026-11-19 (scope `one` edit, detached edit, detached delete); live on the Mac on 2026-11-19 for a one-off meal: create with `description` and `note`, edit, a stale `version` refused, delete, each read back through the library. Repeating meals also live on the Mac the same day (a throwaway weekly series): scope `one`, `future` and `all` edits, a detached day edited and deleted without a scope, deletes at each scope, each step read back with the other days checked untouched. The read-back goes through the library, not a second client. Not run live: `profiles` on an assigned meal, create with `profileIds`. The MCP tools are unchanged and still refuse a meal that was edited on its own.

### Changed
- The `create_calendar_event` tool text and the README now record the household-default calendar as verified live on 2026-11-16 (confirmed create and delete through Duet, checked in Google). Text only; behaviour is unchanged. The no-default fallback, a read-only default and two defaults remain mocked only.

## [1.26.0] - 2026-11-16

### Changed
- `create_calendar_event`: omitting `calendar` now writes to the household's default calendar for new events (`default_for_new_events` on the source calendar list), as the Skylight app does. Before, an omitted `calendar` always meant Skylight's own calendar, which does not appear in Google. When that default is a writable linked Google calendar the event is previewed first and needs `confirm: true`, like any Google write. With no default Google calendar, behaviour is unchanged.
- `calendar: "skylight"` (any case) now means Skylight's own calendar on purpose, the same word the library entry uses. A Google calendar labelled "Skylight" cannot be chosen by name.
- A default that is read-only, ambiguous (two defaults) or whose account cannot be resolved fails closed with an error that names `calendar: "skylight"`; it never falls back silently to a calendar nobody else sees.
- Not verified live: the default resolution has only mocked tests so far. The library (`createSkylight`) is unchanged and still requires an explicit `calendar`.

## [1.25.1] - 2026-11-16

### Changed
- `create_calendar_event`: the `calendar` description no longer says to use it only when asked. Where new events go is the person's standing rule (Skylight's apps preselect the household's default calendar, often a linked Google calendar), so the tool text says to follow it. Behaviour is unchanged: with `calendar` omitted the event still goes to Skylight's own calendar.
- The tool text and README now record the monthly series on a Google calendar verified live on 2026-11-16.
- CLAUDE.md describes the real, manual release process (it described a tag-triggered workflow that does not exist).

## [1.25.0] - 2026-11-16

### Added
- `create_calendar_event`: `repeat.frequency` gains `monthly` (`monthlyOn` `date` or `weekday`, interval 1-12) and `yearly` (interval 1-10), both allowed with no end; rule shapes from the web-app capture of 2026-11-16 (the library's planner). The preview lists the first dates and a WARNING naming months or years the rule skips (29th to 31st, a 5th weekday, Feb 29). Daily and weekly are unchanged. Verified live through the tool code on 2026-11-16 (Mac, branch build, in-process server): monthly on the 31st (WARNING shown) and yearly all-day with no end on Skylight's calendar; monthly 3rd Tuesday on a Google calendar with no other event nearby (so the new account lookup was used), checked in Google; a scope-one edit, then the split-off occurrence refused with a scope, previewed and deleted without one (Google cancelled just that date); all three series deleted with scope all and checked gone in Skylight and Google.

### Changed
- `create_calendar_event` with `calendar`: the Google calendar's account is now read from the calendar's own record (`include=calendar_account`, as the library has done since 1.23.0), so a calendar with no event in the 90 days around the new one can be written to. The old event search remains as a fallback.
- `delete_calendar_event` now deletes an occurrence that was edited on its own (a plain delete of its own id, no scope; the rest of the series stays), as the Skylight app does: captured and checked in Skylight and Google on 2026-11-16. A scope on such an occurrence is refused. Previously refused as unverified.

## [1.24.0] - 2026-11-16

### Added
- Library: stage 2 of event writes. `calendar.create` takes `repeat` (daily, weekly, monthly by date or by weekday, yearly; interval; until or count, open-ended for monthly and yearly), with the rule shapes captured from the Skylight app on 2026-11-16; the preview lists the first dates, the months or years the rule skips (the 31st, a 5th weekday, Feb 29) and a warning to show. `calendar.previewUpdate`/`update` and `calendar.previewDelete`/`delete` take `{ id, date, version }` from a read: `EventDto` gains `version` (a fingerprint; a changed event is refused as `stale`) and `detached` (an occurrence edited on its own). A repeating event needs an explicit scope (update `one`/`all`, delete `one`/`future`/`all`); a split-off occurrence is deleted on its own with no scope, as the app does. Update returns the event under its id after the change. Series edits are limited to title, people, labels and time of day, as the MCP tool. Tested against fakes (packed package and workerd), and live on 2026-11-16 (Mac, branch build) on Skylight's calendar: a monthly series on the 31st (preview warned of Feb, Apr, Jun), a scope-one edit that came back under the split-off id, deleting that split-off occurrence with no scope, a whole-series time change (new occurrence ids returned), deletes with scope future and all, a yearly all-day series with no end (2028 occurrence present), and a one-off update of time, location and notes followed by a delete refused as stale with the old version; and on a linked Google calendar: a weekly series with a scope-one title edit and a monthly 3rd-Tuesday series, both seen in Google with the right dates, then the split-off occurrence and both series deleted and checked gone in Skylight and Google. Not verified live: interval above 1, count on monthly by date, Feb 29, a series time edit with scope one on a Google calendar, label changes.

## [1.23.0] - 2026-11-16

### Added
- Library: event creation, stage 1 of library writes (asked for by Mantel; reverses the 2026-11-10 read-only decision). `calendar.previewCreate(input)` and `calendar.create(input)` take identical arguments and share one check, run against fresh reads each time; `create` writes once and resolves with the event as read back. One-off events: title, wall-clock start and end in the frame's zone (or one all-day date), location, notes, profile ids, label ids, and a required `calendar` (`"skylight"` or a writable Google calendar's `calendar.sources()` id). Errors carry `name` "SkylightWriteError" and a stable `code`; Skylight's response text is never included. `SourceDto` gains `writable`. Updates and deletes come in a later release. The Google calendar's account is now read from the source calendar itself (`include=calendar_account`), checked on a real frame to equal the account on that calendar's events, so no existing event is needed (the MCP tool still uses its older lookup). Verified live on 2026-11-16 (Mac, branch build): a create on Skylight's calendar with a profile (written and read back in about 0.5 s; a fresh read found it), and a create on a linked Google calendar (about 2.2 s; Skylight added the calendar's own label; Google Calendar showed the event with the same title and times, created during the call, with default reminders on). Both test events were deleted with `delete_calendar_event` and checked gone from Skylight and Google. Not verified live: all-day create, location, notes, label ids, any refusal path against real Skylight.

## [1.22.0] - 2026-11-15

### Added
- Library: `labels.list()` returns `{ id, label, color }[]` for every category that is not a profile (a feed, the holidays calendar, a team, an unused label), the same shape as `profiles.list()`, so a display can colour a label as Skylight does. `EventDto` gains `profileIds` and `labelIds` (ids of `profiles` and `labels`, same order) to match colours by id when two labels share a name. Existing fields are unchanged. Read-only; one cached read of the categories (up to 5 minutes per client). `color` is passed through as stored: seen live as six-digit hex in either case (`#2178AF`, `#fdb305`). Read against a real frame on 2026-11-15 (Mac, branch build): all four labels (a team feed, the US Holidays label, an unused label, a calendar label) and all six profiles returned, every colour six-digit hex; each label's colour equalled the colour the Skylight web app's Profiles screen draws for it (compared as RGB read from the page); every id on 60 days of events resolved in the lists and every name matched. Not verified: a label whose name is an email address (none on the frame), two labels sharing a name, or the colour of a label that is in use but unsynced.
- Breakage canary for a host scheduler (`canary/`, `Dockerfile`): a one-shot read-only check of the Skylight API (profiles, a Dinner meal category, this week's meals and calendar, calendar sources) that prints one fixed-vocabulary line and exits 0 or 1, so a scheduler (for example a Synology Task Scheduler task that emails on a non-zero exit) can alert you. Not an MCP tool; no tool changes. Image built and run on a Synology NAS under Docker; a failure email was proven end to end.

### Fixed
- Library: an email-shaped profile or label name on an event (`EventDto.profiles`, `EventDto.labels`) is now replaced by `Calendar`, the same rule source-calendar labels already had. Before, only `calendar.sources()` applied it, so a calendar-address label could reach an importer through an event.

### Changed
- Docs only: README live-status for meal `profiles` updated. Run live on 2026-11-13 through the hosted Worker (1.21.0): weekly create with a profile, a whole-series edit to two people, and a `future` split giving later dates a different person, each read back, then deleted. Not run live: scope `one` with `profiles` on a repeating meal (it detaches the occurrence, which this server cannot delete).

## [1.21.0] - 2026-11-13

### Added
- `profiles` (profile names) on `create_meal_sitting`, `update_meal_sitting` and each `plan_week_meals` entry, for Skylight's "Assign Meals to Profiles". Names resolve to ids exactly (case-insensitive); an unknown name writes nothing and lists the valid ones. An assigned create sends the app's whole form under API version `2026-10-15`; without `profiles` the create request is unchanged. On update, omitted keeps who the meal is for and `[]` unassigns. `plan_week_meals` with profiles skips a slot only when an existing meal there is unassigned or shares a person, so one dinner per person can sit on one day. Run live on 2026-11-13 against a real frame (Mac, branch build): assigned create, a rename that keeps the profile, `profiles: []` unassigning, and `plan_week_meals` adding two dinners for two people and skipping a slot taken by the same person or by an unassigned meal. Not run live: weekly meals with profiles, repeating or multi-profile edits.

### Changed
- `get_meal_sittings`, `get_week_overview` and `plan_week_meals` now read meals the way the Skylight app does (API version `2026-10-15`, `include=profiles`), after Skylight added "Assign Meals to Profiles" on 2026-11-12. `get_meal_sittings` prints who each meal is for. When several meals share a day and category (one per person), the overview lists all of them; before, the last one hid the others, and `plan_week_meals` reported only that one as the reason a slot was skipped. A slot with any meal is still skipped, never overwritten. Read against a real frame with an assigned meal present (2026-11-12 to 2026-11-13): the default API version returns the same assignment data, and an edit keeps the profile. The library entry (`createSkylight`) is unchanged and still reads under the default version.
- Live suite: a meal-sittings probe with `include=profiles`, compared under both API versions.
- README: the library notes now say that a second sign-in did not end two other sessions' refresh, observed over about 36 hours on one account (2026-11-11). No behaviour change.

## [1.20.0] - 2026-11-10

### Added
- `create_calendar_event` takes `dinner: true` for a free-tier "Dinner plan": on an account without Plus, Skylight's calendar offers this in place of Meals. It is an all-day event of kind `meal`, which Skylight tags "Dinner Plan". Date only; no profiles, synced calendar or repeat (only that shape was captured, from the web app on a free account). The request body this builds was verified live on 2026-11-10 against a free account (created, read back as an all-day `meal` event, deleted) by a probe script that calls the same builder; the MCP tool itself has not yet been called against live Skylight.

### Changed (library and client, from Mantel's import)
- `chores.list` takes a range (`{ from, to }`, at most 31 days) as well as one `date`; a repeating chore's `date` is now the day of that occurrence (from its id), not the series start. The range is not verified against live Skylight.
- The library client writes no per-request `[client]` trace lines. The MCP servers are unchanged.
- **Behaviour change, both servers and the library:** when a refreshed credential cannot be saved, the call now fails with `CredentialSaveError` (`code` `CREDENTIAL_SAVE_FAILED`) and the unsaved credential is dropped, instead of logging and carrying on with a rotated token that only existed in memory. The log line no longer prints the store's error text.
- README: importer notes on rebuilding the client after a sign-in, the 5-minute profile cache and the save failure.
- README: says plainly that sign-in reuses the Skylight mobile app's OAuth client, and names the Terms of Service clauses (§5.4 unsupported access and reverse engineering, §16 suspension) as a risk to the account used.

### Added
- Setup entry for library importers (experimental): `import { beginLogin, completeLogin, loginStatus } from "@davidwoods/skylight-mcp/setup"`. The browser-paste sign-in (PKCE S256, state check, single-use ten-minute pending sign-in) for an app with its own credential store. No function returns a token; the credential is written straight into the store. The only address accepted is the pasted Skylight redirect. Not verified against live Skylight.

### Changed
- README status columns and the `create_calendar_event` description brought up to date with what was verified live through 2026-11-09 (all-day series, a one-off event on a Google calendar, series edit and delete scopes, the setup entry). No behaviour change.
- Every tool now refuses an argument it does not know, naming it, on both servers; published schemas say `additionalProperties: false`. Before, unknown arguments were dropped silently: `find_conflicts` called with `startsAt`/`endsAt` (it takes `date`/`dateEnd`) checked its default week, and `create_chore` called with the removed `recurring` argument quietly made a one-off chore. A client that sends extra arguments will now get an error instead of a call that ignores them.

## [1.19.0] - 2026-11-09

### Added
- Library entry (experimental): `import { createSkylight } from "@davidwoods/skylight-mcp"`. Read-only Phase 1: calendar events and sources, profiles, chores, meal sittings, recipes and categories, lists and list items, returned as plain objects with no emails, uids, calendar or account ids, or feed addresses. The API host is pinned and cannot be configured. Not verified against the live API.

### Changed
- **Breaking for anyone who imported the package root:** `main` now points to the library (`dist/lib.js`) and an `exports` map makes it the only importable module, so deep imports such as `@davidwoods/skylight-mcp/dist/api/client.js` no longer resolve. The CLI and both MCP servers still run through `bin` (`dist/index.js`) and are unaffected.

## [1.18.1] - 2026-11-09

### Fixed
- `create_calendar_event` with `calendar` always refused on a real frame: Skylight gives an event's Google account only as a `calendar_account` relationship, and only when the request asks for it (`include=calendar_account`, as the web app does); the lookup read an attribute that is not there. It now asks for the relationship and reads it. The account id is also accepted as a string or a number (it was string-only), and a refusal says how many events it looked at, how many carried a calendar address and what type the account id had (counts and types only, never ids). Found on the first live run, where a refusal gave no way to tell a missing event from a misread field.

## [1.18.0] - 2026-11-09

### Added
- `create_calendar_event` takes `calendar`: the name of a linked Google calendar (a `gmail` source from `get_source_calendars`). Without it nothing changes: events and series go to Skylight's own calendar and do not appear in Google. With it the event (one-off or series) is written to that Google calendar, so everyone who shares it sees it. It is only previewed until `confirm: true`, and the preview names the calendar. The calendar address and account id never appear in any output. Refused, with nothing sent: an unknown or ambiguous name, a read-only calendar, a subscription feed, and a calendar with no existing event within 90 days of the new one (its account id is taken from such an event; Skylight's source-calendar record does not carry it). Decision D5. Not verified live: the real create against Google, and that the account id taken from an existing event is the one Skylight expects.
- `create_calendar_event` allows an all-day repeating series (`allDay: true` with `repeat`). Give `startsAt` and `endsAt` as dates `YYYY-MM-DD`, `endsAt` being the day after `startsAt` (one day per occurrence; the end is exclusive, as in the Skylight app). The request carries date-only start and end, `all_day: true`, and the same UNTIL-date rule as a timed series; it may start today. Multi-day occurrences and more than one profile are still refused. Shape taken from the captured app request (issue #62); not verified live: whether Skylight accepts the UNTIL, and that occurrences read back as all-day.

## [1.17.1] - 2026-11-08

### Fixed
- `get_chores` now prints each chore's id, `(ID: n)` after the name. `delete_chore`, `update_chore` and `complete_chore` take an id "from get_chores", but it was never printed, so a chore made in the app (or in an earlier session) could not be deleted or edited through the tools. Found 2026-11-08 while cleaning up a test chore. Recurring occurrences show their composite id.
- The live API-version test now accepts `unfiltered_linked_category_ids`, a chore attribute that appears only under API version 2026-10-15 (named by the fixed probe on 2026-11-08, the first time chores existed during a run; null on the sample). It is additive and no tool reads it. Test code only.

## [1.17.0] - 2026-11-08

### Added
- `delete_task_box_item`: delete one Task Box template by ID. When a chore is added in the Skylight app with "Save to Task Box" ticked, the app also saves a template, and neither record points at the other, so deleting the chore left the template behind (and deleting a template leaves already-scheduled chores alone, checked live on 2026-11-08 for a one-off chore). The tool deletes exactly the ID it is given, never by name; the preview names the template and lists same-name scheduled chores over the next 90 days as "link unverified"; it needs `confirm: true` and reads the Task Box back to confirm. `DELETE /task_box/items/{id}` is 204 with no body (captured from the web app). It is on the hosted delete allowlist (now nine entries). `get_task_box` now shows each item's ID. Not verified: the tool against the real API (the capture came from the app); deleting a routine template and what, if anything, that does to a habit tracker.

### Fixed
- `create_chore` and `create_reward` never worked against the real API: both sent a JSON:API wrapper and Skylight answered HTTP 422 ("Category is required." / "Category ids is required.") every time, with or without an assignee. They now send the flat bodies the web app sends (captured 2026-11-08): chores go to `POST /chores/create_multiple` with `category_ids`, rewards to `POST /rewards` with `category_ids`, and the array replies (one item per profile) are read correctly. An assignee is now required (it was documented as optional) and a missing one is refused before any request. `create_chore` no longer accepts `recurring` or `recurrencePattern`: only the routine shape has been captured, so use `create_routine`. Description and emoji keys for rewards are sent only when given and were not in the capture. Request shape checked against the capture in tests (mutation-checked); live create and delete of one chore and one reward was done through the web app, not through these tools, so a live run of the fixed tools is still to do.
- The live API-version test printed `<key>` for any key of 24 or more characters, which hid a real long field name behind its own leak guard. It now keeps lowercase snake_case field names and still hides ids, dates and token-like keys. Test code only.
- `update_calendar_event` with scope `one` on a series no longer prints an ID for the detached event. Skylight's reply carries the series occurrence's ID, not the new event's, so the old message pointed a caller at the wrong event; it now says to read the new ID back with `get_calendar_events`. Checked live on 2026-11-08: a time change with scope `one` detached only that occurrence and left the rest of the series alone (scope `all` was verified earlier the same day), so the "not tried live" caveat on scope `one` is gone from the tool description and README.

## [1.16.0] - 2026-11-08

### Added
- `update_calendar_event` on a repeating series can change the time of day: give `startsAt` and `endsAt` together, both on the occurrence's `date`, local times with no offset. Sent as `starts_at`, `ends_at` and `timezone` with `apply_to`, plus the current profile assignment. Checked live on 2026-11-08 with scope `all` on a throwaway weekly series of 3: every occurrence moved, it stayed one series with the same rule, and the occurrence ids changed (they embed the start time). Scope `one` is accepted but has not been tried live. Notes, location and all-day edits on a series are still refused.

### Fixed
- The live API-version test now counts an endpoint that answers with a bare empty array as empty (it only looked at a `data` array), so an empty endpoint is no longer reported as compared. The counting moved to a small tested helper (`itemCount`), mutation-checked. Test code only; no change to the shipped server.

### Documentation
- README, hosted-server section: removed the sentence saying calendar events stay local-only (since 1.14.0 `delete_calendar_event` is on the hosted allowlist, as the paragraph above it says), and stopped implying that `confirm: true` guarantees a person approved a delete. It is a flag the model sets; the limiter and the allowlist are the enforced limits.

## [1.15.0] - 2026-11-08

### Added
- `create_calendar_event` takes `repeat` to create a repeating series: `frequency` daily or weekly, `interval`, `byDay` (weekly, must be the weekday of `startsAt`), and exactly one of `until` or `count`; at most 104 occurrences over two years, no open-ended series. A series is only previewed (every date listed, nothing written) until the call repeats with `confirm: true`. It is created on Skylight's own calendar (the caller cannot choose a calendar; checked live on 2026-11-08: no calendar fields are sent, the series reads back as `source: skylight`, and nothing is written to Google), and is refused for all-day events, more than one profile, past starts and unknown fields. `count` is sent as the `UNTIL` of the last occurrence, never as `COUNT`. Checked live: a weekly series of 3 read back with the right dates and times, the generated `UNTIL` was accepted, and `delete_calendar_event` scope `all` removed it. Not yet verified live: daily rules.

### Documentation
- A red caution (GitHub `[!CAUTION]` alert) in the README and SECURITY.md spells out the access a hosted connection has: create, edit and delete on every Google calendar synced to the frame, including a family member's personal calendar, with no undo from this server and no confirmation prompt in some clients. Google records these changes as made by the account connected to Skylight.

### Security
- The CI workflow now declares `permissions: contents: read` explicitly (a CodeQL finding, "Workflow does not contain permissions"). The repository default was already read-only, so behaviour is unchanged; the declaration makes it independent of that setting.

## [1.14.0] - 2026-11-07

### Added
- Repeating events: `delete_calendar_event` takes a `scope` (`one`, `future`, `all`) and `update_calendar_event` takes a `scope` (`one`, `all`) plus the occurrence's `date`. Captured from the Skylight web app and checked against a Google calendar on 2026-11-07. The scope is sent as `apply_to`: in the JSON body for an edit, as a query parameter for a delete. The delete preview names what the scope removes and shows the repeat rule.
- `update_calendar_event` on a series only changes the title and the profile assignment (the only fields captured); it re-sends the current assignment the way the app does, so a title change cannot clear it. Time, notes and location edits on a series are refused as unverified.

### Changed
- `delete_calendar_event` now works on events synced from a Google calendar (it refused them before because write-through was unverified). The preview says the delete also removes the event at Google for everyone who shares that calendar. Subscribed-feed events, non-editable events and an occurrence that was edited on its own are still refused.
- There is no `future` scope for edits: Skylight's own API answers 400 "All this and future updates are not currently supported", although its app offers the option.
- Still unverified: feed-backed calendars, all-day repeating events, deleting a one-off Google event by this path (the plain DELETE is the same call as before), and whether a deleted Google event stays gone over days.

## [1.13.1] - 2026-11-06

### Fixed
- The change limit now works on the hosted Worker. In 1.13.0 the count lived in module memory and the Worker did not carry it from one request to the next: three calls a few seconds apart each logged a count of 1, so the 60-changes and 10-deletes-per-hour limit never applied there (it was never checked live before release, and the mocked tests ran in one long-lived Node process). The count is now kept in a Durable Object, one per Skylight frame. Checked in the real Workers runtime locally: counts rise 1, 2, 3, 4; 80 concurrent calls admit exactly 60; the count survives a restart; frames are independent; deletes stop at 10. The local stdio server is unchanged.
- If the Durable Object cannot be reached, the change is refused with nothing changed (logged as `limiter_error`).

### Changed
- Every change log line now includes `limiter`: `"durable"` (counted across requests) or `"memory"` (this process only). A Worker without the new binding still runs, but says `"memory"` and does not limit across requests.
- **Existing hosted deployments:** add the `WRITE_LIMITER` Durable Object binding and migration to your `wrangler.local.jsonc` and redeploy; see the README. New `worker:setup` runs include it.
- Docs: the 1.13.0 note below that the count "stops a tight loop" per isolate was wrong for the Worker; SECURITY.md now describes the real behaviour.

## [1.13.0] - 2026-11-06

### Added
- Change limit and change log for every write and delete tool, on the local and hosted servers. At most 60 changes and 10 deletes per process per hour (previews and failures count); over the limit the call is refused with nothing changed. Each attempt logs one stderr line with the tool name, effect and outcome, never arguments or ids. Reason: the per-call guards (preview, confirm, allowlist) cannot see a loop, and an unattended assistant on a shared family display needed a backstop. The count is per process (per Worker isolate), so it stops a tight loop and is not an exact quota.
- Opt-in live test `tests/live/redaction.live.ts` (`LIVE_TAGS=security`): runs every read tool against the real account and fails on anything shaped like a secret, reporting only tool name, kind and count. The scanner (`tests/live/leak-scan.ts`) is unit-tested, including that no input text can appear in its output. Reason: the mocked redaction tests use invented data.
- Opt-in live test `tests/live/api-version.live.ts` (`LIVE_TAGS=contract`): fetches each read endpoint under the default `Skylight-Api-Version` and under the newer version the iOS app 2.31.0 sends, and reports key-path and type differences only (never values or ids). Reason: Skylight changes response shapes silently by version, and most reads still send the older default. The fingerprint helper (`tests/live/shape.ts`) is unit-tested, including that no input value can appear in its output.

### Changed
- SECURITY.md no longer recommends a Cloudflare WAF rate-limit rule on `/authorize`: those rules need a zone you own and the Worker runs on `workers.dev`. It now lists the options that do apply and says why none is built.

## [1.12.0] - 2026-11-03

### Added
- `get_labels` lists the calendar labels (categories that are not family members) with each one's upcoming-event count and whether a synced calendar writes to it. `delete_label` (local server only) deletes one, preview-first with `confirm: true`. Its preview lists the upcoming events that carry only this label, because Skylight removes those with the label (as the iOS app's own delete dialog states); events with a profile or another label stay and lose it. Refuses a profile or a feed-backed label even with confirm (deleting a feed-backed label would unsync the calendar). The web app has no label delete; the iOS app does. Verified live on one unused label.
- `plan_week_meals` and `update_meal_sitting` check the meal text before writing. A placeholder left in a name, note or instructions (`(plan doc URL)`, `[recipe link]`, `<dessert name>`, `TBD`) refuses a real write with nothing written; a dry run lists it as an error. Advice that never blocks: a name over 25 characters (35 with a dessert), a dessert of more than two words, non-ASCII characters, and a cooking step in a note. Reason: these were the errors a human had to catch by reading drafts before the family's devices showed them.

### Fixed
- The hosted `get_source_calendars` description no longer tells the model that `delete_source_calendar` manages added feeds. That tool is local-only, so a hosted client went looking for a tool that is not there. The description now names only the feed tools the server actually registers; the local server is unchanged. A new test fails if any hosted tool description names a tool the hosted server does not expose.

## [1.11.0] - 2026-11-03

### Changed
- `find_conflicts` and `get_week_overview` no longer report a subscribed feed's double-listed event (for example a TeamSnap game listed twice, one copy with "Arrive 20 minutes early") as a conflict. It is listed separately as a duplicate. Deliberately narrow: both events must come from a feed and have the same start, end and title apart from trailing "(...)" notes. Two Google or Skylight events at the same time are still conflicts, because that may be a real double-booking.

### Changed
- `delete_calendar_event` is now preview-first and available on the hosted server. It takes the event's `date` as well as its ID, shows the event, and deletes only with `confirm: true`, then reads the day back to confirm it is gone. It refuses events synced from Google or a subscribed feed, repeating events and non-editable events, because what a delete does to those is unverified or would be undone by the next sync. **Breaking for callers of the old local tool:** `date` is now required and an unconfirmed call no longer deletes.

## [1.10.1] - 2026-11-03

### Fixed
- `get_calendar_events`, `get_week_overview`, `find_conflicts` and `find_free_slots` named at most one profile on an event shared by two people (an event set to Alex and Jordan read back as one of them). The request now asks for `include=categories`, as the web app does, so every assigned profile is returned.

## [1.10.0] - 2026-11-03

### Added
- The new write tools re-check their read-back a few times before calling a write a failure, because Skylight's list can lag a write by a moment (a delete returned success and the immediate list still showed the calendar).
- `get_source_calendars` now explains Skylight's Sync Calendar options (Calendar URL, Google, Outlook, iCloud, Cozi, TeamSnap, US Holidays, Individual Events) and which of them this server can add or manage; the README has the same table. A test checks every tool the guidance names exists.
- `rename_source_calendar`: rename a subscribed feed. Write tool, preview-first with `confirm: true`, also on the hosted server. Refuses a blank name or one that looks like a web address, and checks after the change that the name changed and the linked profiles did not.
- `update_source_calendar_profiles`: link or unlink a subscribed calendar feed to family profiles (the Edit Calendar "Link profiles" checkboxes). Write tool, preview-first with `confirm: true`, also on the hosted server. Skylight replaces the whole set on each save, so the tool sends the full wanted set to keep the label, reads it back, and refuses to leave a calendar with nothing linked.
- `skylight-mcp calendars add`: sync a team, school or league calendar feed. The address is typed into a hidden prompt and is refused on the command line, so it never reaches shell history, an MCP tool argument, a chat transcript or a log. Only the calendar's name and the feed host are printed. A feed that is already synced is reported as such, not as a failure. While pasting it shows a running character count (never the text), and an address pasted twice is refused before anything is sent.
- `delete_source_calendar` (destructive, local server only): stop syncing a subscribed feed. Preview first, then `confirm: true`; reads the list back to confirm it is gone. Account calendars (Google and others) and the calendar new events are saved to are refused.

## [1.9.2] - 2026-11-03

### Security
- Feed-address redaction now covers every tool that prints raw attributes (avatars, colors, rewards, reward points, albums, devices, frame info, recipes, events), not only `get_source_calendars`. One shared formatter redacts strings, arrays and nested objects, so a subscription address cannot reach the transcript from a field nobody special-cased. Links a person wrote in free-text fields (description, location, note, summary) and Skylight's stock avatar images are kept.
- `get_frame_info` no longer prints the notification email address.

## [1.9.1] - 2026-11-02

### Added
- `init` offers to open the Skylight sign-in page for you (press Enter). It only opens URLs on the pinned Skylight host and never goes through a shell. The paste-back of the `welcome?code=` link is still needed: Skylight's registered redirect cannot reach this program.

## [1.9.0] - 2026-11-02

### Added
- `skylight-mcp init`: guided setup. Detects the timezone, runs the browser-paste sign-in, finds the frame from `/api/frames`, saves `frameId` and `timezone` to a settings file, runs `doctor`, prints the MCP client snippet. Falls back to typing the frame ID if frames cannot be listed.
- Settings file (`config.json` in the per-user config directory, `0600`). Strict schema: only `frameId` and `timezone`; any other key (including anything host-like) makes the server refuse to start. Environment variables override it. The hosted Worker does not read it.
- `doctor` understands the settings file and reports a bad one.

### Changed
- Missing-frame error now says "No frame ID. Run init" and drops the proxy-capture advice.
- `init` and `doctor` no longer print per-request trace lines (the MCP server still does).
- README Quick Start is now `init`, add to client, `doctor`; the manual environment-variable path moved to "Manual setup".

## [1.8.9] - 2026-11-02

### Added
- `plan_week_meals` entries take `note` (500 characters) and `description` (the app's "Instructions or ingredients" field, 2000 characters), so a whole week can be planned with its text in one call. Each is attached with a second request per meal, the same PATCH `update_meal_sitting` uses; if that step fails the reply says the meal was added without its text. A dry run shows which meals would carry a note or instructions. Slots that already have a meal are still skipped, never overwritten.

## [1.8.8] - 2026-11-02

### Added
- `update_meal_sitting` can set `description`, the app's "Instructions or ingredients" field (recipe link, steps), separately from `note`. Each is preserved when only the other is changed. The 2000-character cap is ours; Skylight's own limit is not confirmed.
- `get_meal_sittings` takes `details: true` to print each meal's note and instructions, so a write can be read back. Off by default because they can be long.

### Fixed
- A weekday name ("friday") was resolved from the machine's clock, then offset in the configured timezone. The hosted Worker runs in UTC, so after 4pm Pacific "friday" could land a day early; `plan_week_meals` and every other tool taking a weekday were exposed. The weekday is now taken from today's date in the configured timezone.

## [1.8.7] - 2026-11-02

### Fixed
- The profile list was cached process-wide, never expired, and was not tied to a frame. On the hosted Worker a second user's request in the same process could be served the first user's profile names; locally a profile added in Skylight did not appear until a restart. Lookups are now scoped to the current request's client (nothing crosses users or frames on the Worker), expire after 5 minutes locally, and an unknown profile name triggers one fresh look before it is rejected.

### Added
- Hosted Worker: `GET /version` returns the version and nothing else, so a deploy can be confirmed without counting tools. `GET /setup` is an instructions-only page (connector address for the host it is served from, what to have ready, the steps); the landing page links to it.
- `doctor` prints macOS/Linux and PowerShell forms for setting `SKYLIGHT_FRAME_ID` and `SKYLIGHT_TIMEZONE` when either is missing, and says the MCP client's config is separate from the terminal.
- Live test harness: names every missing variable (`SKYLIGHT_LIVE`, `SKYLIGHT_FRAME_ID`, `SKYLIGHT_TIMEZONE`) and prints the full command with placeholders, instead of failing on the first one.

### Changed
- Meal categories are looked up once per request (or per 5 minutes locally) instead of on every meal call.

## [1.8.6] - 2026-11-02

### Added
- `update_meal_sitting` can now edit a repeating meal, with a required `scope`: `one` (that date only; Skylight detaches it into its own meal with a new ID), `future` (that date onward; splits the series, new ID from that date) or `all` (the whole series, same ID). Preview first, then `confirm: true`. Repeating meals cannot be moved to another date. For `all`, the series start is derived from the earliest instance and sent as the body date, because Skylight moves the series start to the body date and silently drops earlier occurrences otherwise (verified live); if the start cannot be determined the tool refuses and says to use `future` or the Skylight app. The reply re-reads the start afterwards and warns if it moved.
- Detached meals (a single week edited with `one`) are refused for edit and delete with a message that says so.

## [1.8.5] - 2026-11-01

### Added
- `create_meal_sitting` takes `repeat: "weekly"`: the meal repeats every week on the weekday of `date`, with no end. Weekly only; other rules were not captured. Sends the web app's whole create form; verified live (create, then delete with each scope).
- `delete_meal_sitting` can now delete from a repeating meal, with `scope`: `one` (default, that date only), `future` (that date and every later one; earlier ones are kept) or `all` (the whole series, past dates included). Sent as `apply_to`, like `delete_chore`. Previews name the exact effect and the `all` preview says it removes the entire series. Success is confirmed from Skylight's response, not assumed.

### Changed
- A meal that was edited on its own after belonging to a series (Skylight keeps it as `recurring` with no rule) is recognised as detached and refused for edit and delete, with a message saying so. Previously the one-off guard treated it as a one-off by accident.
- `update_meal_sitting` still refuses repeating meals. Editing an occurrence, "this and future" or "all" was captured, but "all" moves the series' start date to the date sent and silently drops earlier occurrences, so it stays out until that is tested live. See the build log.

## [1.8.4] - 2026-10-31

### Security
- `get_source_calendars` no longer prints subscription feed addresses. Published iCloud calendars and league or team schedule feeds are private URLs that work like passwords, and the tool returned them in full to the assistant and its logs. Only the scheme and host are shown now (`webcal://host/... (feed address hidden)`), in every field. Label, kind, role and editable are unchanged.

### Added
- `create_routine`: create a weekly routine (morning, afternoon or evening) for one or more profiles, via the web app's `create_multiple` call. Weekly schedules only.
- `delete_chore` takes `scope`: `future` ("this and future tasks") or `all` ("all tasks in series"), sent as `apply_to`. Required for recurring chores and routines, which replaces the 1.8.3 refusal. It reads the chores back and reports whether the occurrence is gone.
- `update_chore` works on recurring chores and routines for a rename and for a weekly schedule (`days` + `timeOfDay`). Schedule changes need `acknowledgeReset: true` because they can reset streak history. Skylight re-keys the chore on every edit; the reply gives the new id.

### Changed
- `update_chore` on a recurring chore refuses date, time, assignee and stars (never captured) instead of guessing.

## [1.8.3] - 2026-10-31

### Changed
- `delete_chore` refuses occurrence ids of recurring chores and routines (like `12345-2026-11-03-0600`) and points to the app, because the delete scope ("this and future" vs "all in series") is not captured. One-off chores are unaffected.

### Fixed
- `get_reward_points` now names points held by non-profile categories (for example a shared "Household" bucket) and labels ids it cannot match `unknown profile (id)` instead of `profile <id>`.

## [1.8.2] - 2026-10-31

### Changed
- The hosted Worker now also offers `delete_chore`, `delete_list`, `delete_list_item`, `delete_reward`, `delete_recipe` and `delete_meal_sitting` (plus `delete_message`). `delete_calendar_event` stays local-only.
- **Behavior change:** `delete_chore`, `delete_list`, `delete_list_item`, `delete_reward` and `delete_recipe` now preview and delete nothing unless `confirm: true` (as `delete_meal_sitting` and `delete_message` already did). This applies to the local server too.

### Added
- `complete_chore`: mark one occurrence of a routine or recurring chore done, or undo it, via Skylight's completions endpoint. Previews unless `confirm: true` (it awards real stars and streaks). Available on both the local and hosted servers. One-off chores are refused until their payload is captured.
- `get_chores` prints `Routine: Yes` and `get_week_overview` tags `[routine]` for routines. A routine
  is a recurring chore with `routine: true` (captured from the web app's create call; "In the Morning"
  was `BYHOUR=6`; afternoon, evening and weekly values are not captured). Read-only marking; completing one is `complete_chore`; there is no tool
  to create a routine yet.

### Fixed
- `get_reward_points` showed `ID: undefined` and raw category ids; it now shows each profile's name, current balance and lifetime earned.
- `update_chore` no longer accepts a completion `status` (it used the wrong endpoint and value, so it never awarded stars). It refuses and points to `complete_chore`.

## [1.8.1] - 2026-10-31

### Fixed

- The client's request log (stderr, including during `doctor` and in MCP client logs) printed the full
  URL, so your frame ID appeared in terminals and pasted bug reports, contradicting the README's
  "never prints your frame ID". Logged URLs now show `/frames/<frame>`; the real request is unchanged.
  A test fails if the ID appears in any log line.

### Changed

- README: warns not to run `npx` from inside a clone of the repo and adds the error to Troubleshooting. Found publishing 1.8.0 from a Windows clone.

## [1.8.0] - 2026-10-31

### Fixed

- The credential-store tests asserted Unix file modes (0600/0700), which Windows does not report, so
  `vitest run` and therefore `npm publish` failed on any Windows clone. The mode checks now run on
  POSIX only; a deliberately loosened mode still fails them there. Found when publishing from Windows.
- `doctor` always failed its Skylight API check with "client has not been initialized": the
  real check used the process-wide client that only the server's startup sets up, and the tests
  replaced the check with a mock. It now builds its own client. Found on the first Windows run;
  not Windows-specific.
- On Windows the sign-in message said "credential file (0600)". Windows ignores Unix modes, so
  it now says the file is unencrypted and protected only by the Windows profile.
- A completed chore is reported by Skylight as `complete`; the tools compared against `completed`.
  `get_chores` with `status: completed` found nothing and `pending` listed done chores, and
  `get_week_overview` showed done chores as `[ ]` and as overdue. Both values now count as done.
  Not fixed here: `update_chore` still sends the old status value to a different endpoint than
  the web app's completion call (see build log).

### Changed

- **Behavior change:** profile names are now matched exactly (case-insensitive) everywhere:
  `create_chore`, `update_chore`, `get_chores` (assignee filter), `create_reward`,
  `redeem_reward`, and `from` on `send_message` / `update_message`. Previously a partial
  name such as "Alex" could resolve to "Alexander" and put the chore or message under the
  wrong person. An unknown or partial name now fails before any write and lists the valid
  profile names.
- `get_calendar_events` no longer prints `owner_email`, `calendar_id`,
  `calendar_account_id`, `invited_emails`, `uid` or `supports_notification_settings`.
  They identified accounts and people and gave a model nothing to act on. Other
  fields, including ones Skylight adds later, are still printed.

### Added

- **Up for Grabs chores**: chore reads now always ask Skylight for shared chores that anyone
  can take (the web app does; without it they were never returned). `get_chores` shows them as
  "Assigned to: nobody (up for grabs)" and `get_week_overview` labels them. Verified live with
  the Skylight toggle off only.
- `get_task_box` (read-only, available on the hosted server): lists the task box. Items are
  reusable chore and routine templates with no assignee or date, so a task saved there does
  not appear in `get_chores`. Shape captured from the web app; an unrecognised response is
  an error (top-level keys only), never "empty".
- `get_calendar_events` prints a `profiles:` line naming who an event is assigned to.
  The response field it reads (`relationships.categories`, or `category_ids`) is inferred
  from chores and messages and has not been confirmed on a real event.
- **Live test suite** (`npm run test:live`, development only). Real tools against a
  real frame, to catch drift in Skylight's undocumented API that mocked tests
  cannot see. Off unless `SKYLIGHT_LIVE=1`, never part of `npm test` or CI, and
  the harness refuses `send_message`, `update_message` and `delete_message`. One suite per file in
  `tests/live/`, filterable by tag. First suites: read smoke checks,
  response-shape contract checks, write guards and a meal
  create/rename/move/delete round trip with guaranteed cleanup. A normal-suite
  test checks that every live file is gated.

## [1.7.0] - 2026-10-30

### Changed

- npm package name is `@davidwoods/skylight-mcp` (the `dwooods` npm scope was not
  available; the GitHub repository is still `dwooods/skylight-mcp`).

### Added

- **`skylight-mcp doctor`**: checks Node, frame ID, timezone, sign-in and one real
  API call, and says what to fix. Never prints tokens or the frame ID. `--offline`
  skips the network call. It warns when `SKYLIGHT_TIMEZONE` is unset, because the
  default (America/New_York) silently shifts event times for everyone else.
- **`npm run worker:setup`**: one command to create your own hosted Worker (KV
  namespace, gitignored `wrangler.local.jsonc`, passphrase, `WORKER_URL`, deploy).
  `-- --dry-run` shows the steps. Not yet run against a real Cloudflare account.
- README quick start is now `npx` based (no clone), with a troubleshooting table.
- `package.json`: `publishConfig.access`, and `prepublishOnly` runs typecheck, lint,
  tests and build before any publish.

### Fixed

- Meal listing: Skylight's `date_max` leaves out the end day, so one-day queries
  returned nothing and ranges lost their last day (week overview too).
- `get_colors` and `get_reward_points` tolerate responses that are not plain
  JSON:API lists; an unrecognised shape fails with top-level keys only.

## [1.6.0] - 2026-10-30

### Added

- **Messages**: `delete_message` (destructive) deletes a message with
  `DELETE /nudges/{id}`. The Skylight app has no delete button for messages; the
  call comes from other open-source clients and was verified on a real frame.
  It previews unless `confirm: true`, reads the list back and reports success only
  if the message is gone. It is available on the hosted server too, through a
  per-tool allowlist, and is the only destructive tool the hosted server offers.
- **Profiles**: `get_family_members` prints profile IDs. `send_message` takes
  `to` (profile names) to send to specific people, and `create_calendar_event`
  and `update_calendar_event` take `profiles`. Names are matched exactly
  (case-insensitive, no prefix matching); an unknown name fails with the list of
  valid names and sends nothing.
- README: a support matrix, a Not supported list, a Skylight API calls table, and
  a test that fails if a tool is missing from the README or its effect differs.

### Fixed

- **Event times were stored 7 hours early.** A start or end time with no UTC
  offset was read by Skylight as UTC, so 8:00 AM was stored as 1:00 AM Pacific.
  Local times now get the frame's UTC offset (daylight saving aware) on create and
  update. Times that already carry an offset or Z, and all-day dates, are unchanged.
  Events created with earlier versions are still wrong in Skylight and need
  correcting by hand.
- A response with an empty body (the message delete) no longer throws "Unexpected
  end of JSON input".

## [1.5.0] - 2026-10-30

### Added

- **Meals**: `update_meal_sitting` (write) renames or moves a scheduled meal, or
  changes its note or category, and `delete_meal_sitting` (destructive, local
  server only) removes one. Both use the web app's own calls:
  `PATCH` and `DELETE` on `/meals/sittings/{id}/instances/{date}`, sent with the
  newer `Skylight-Api-Version` (`2026-10-15`). The edit sends the whole form, with
  unchanged fields read back first. A move keeps the current date in the path and
  puts the new date in the body. Only one-off meals are supported; repeating meals
  are refused and left to the Skylight app, because editing one occurrence of a
  series was not captured. `delete_meal_sitting` previews unless `confirm: true`
  and only reports success when Skylight lists the sitting in
  `meta.deleted_sitting_ids`. Sitting IDs and dates are format-checked before they
  reach a URL path.

## [1.4.1] - 2026-10-29

### Fixed

- **Messages**: `get_messages` showed every message as "selected devices" and listed
  profile names instead of "everyone", and `update_message` would have refused
  every message. Messages need the newer `Skylight-Api-Version` that the web app
  sends (`2026-10-15`); under the repo-wide older version the responses omit
  `all_profiles`, `all_devices` and `voice_kind`. The messages endpoints now send
  the newer version; every other endpoint is unchanged.

## [1.4.0] - 2026-10-29

### Added

- **Messages**: `get_messages` (read) and `send_message` (write) for the notes
  shown on the frame. Endpoint and payload were taken from the web app's own
  calls. Sends are silent unless `readAloud` is set, go to everyone on all
  devices, and are capped at 300 characters. Skylight offers no way to delete a
  message, so `send_message` previews by default and posts only with an explicit
  `confirm: true` after the user has approved the text. Presigned audio URLs, which carry
  temporary storage credentials, are never returned.

- `update_message` edits a message's text or sender (PATCH with the whole form, as
  the web app does) for messages sent to everyone on all devices that don't repeat.
  Message IDs are validated as numeric before they reach a URL path.

### Not yet supported

- Targeting specific profiles or devices, scheduling, repeats and voice notes.
  The request fields for these have not been captured.

## [1.3.0] - 2026-10-29

### Added

- **Planning tools**: `get_week_overview`, `find_conflicts`, `find_free_slots`
  (all read-only) and `plan_week_meals` (write, with dry run). Chores and
  tasks are first-class in the overview: status, assignee, points, and an
  overdue section.
- `src/utils/schedule.ts`: zone-aware interval math (Intl only, no library)
  with explicit handling of DST gaps/overlaps and all-day events.
- Tests for the schedule math and the four planning tools.

### Notes

- `plan_week_meals` registers without Plus and fails with a clear message there.
- The hosted Worker exposes the new tools automatically (read + write profile).
  Redeploy to pick them up.

## [1.2.0] - 2026-10-29

### Fixed

- **Meals**: `get_meal_categories` showed every category as "Unknown"; the
  API field is `label`, not `name`. `get_meal_sittings` now shows what is
  planned (summary or recipe), the category name, and each date in range.
  `create_meal_sitting` accepts a free-text `summary` so a meal can be
  scheduled without creating a recipe first, and reads the list-shaped
  create response correctly.

### Added

- **Browser-paste sign-in**: `skylight-mcp auth login` / `auth complete <url>` /
  `auth status` / `auth logout`. You sign in in your own browser and paste the
  redirect URL; the password never reaches the server. PKCE (S256) and a
  state check bound to a short-lived `0600` pending-login file.
- **Encrypted credential store**: AES-256-GCM with the key in macOS Keychain;
  `0600` file store elsewhere. Fails closed when the Keychain is unavailable.
- Automatic access-token refresh with rotation persisted; one in-flight
  refresh shared across concurrent requests; one retry on 401.
- Tests for the OAuth module, both credential stores, client auth order,
  API host pinning, the tool registry, request context and the hosted MCP
  handler (82 total).

- **Hosted server for Claude Duet** (`src/worker/`, `wrangler.jsonc`): a
  Cloudflare Worker that is both OAuth authorization server and MCP resource
  server (`@cloudflare/workers-oauth-provider` 1.x). Consent page gated by a
  setup passphrase; the same browser-paste Skylight sign-in, with the PKCE
  verifier held in a browser-bound upstream transaction; Skylight tokens kept
  in encrypted grant props and refreshed in `tokenExchangeCallback`. Exposes
  read + create/update tools only.
- `src/context.ts`: per-request AsyncLocalStorage context so one process can
  serve many grants; `src/tools/registry.ts`: effect classification and MCP
  annotations for every tool.

### Changed

- Package renamed to `@dwooods/skylight-mcp`; repository metadata points at
  this fork. README carries an explicit unofficial-status notice.
- Auth source order is now explicit token, stored credential, then the
  deprecated email/password login. Startup no longer requires email/password or
  token env vars.
- The client refuses absolute endpoint URLs whose origin is not the Skylight API
  host, so a bearer token can never be sent elsewhere.
- README, SECURITY.md and `.env.example` rewritten for the new flow.
- `THIRD_PARTY_NOTICES.md` credits kamilio/skylight-calendar-agent (MIT), whose
  design informed the sign-in flow and credential store.

### Security

- `npm audit`: 24 → 0. Runtime: `@modelcontextprotocol/sdk` 1.25 → 1.32
  (GHSA-345p-7cg4-v4c7, cross-client data leak via shared transport reuse;
  this server already creates one server+transport per request) and `zod`
  3 → 4 (GHSA-mrhx-c7xc-m3w5). Dev: `vitest` 1 → 5, `vite` 8, `@types/node`
  22.

### Removed

- Node 18 support (end-of-life April 2025; `wrangler` needs 20+). `engines` is now `>=20`.

### Deprecated

- `SKYLIGHT_EMAIL` / `SKYLIGHT_PASSWORD` login.

## [1.1.8] - 2026-04-14

### Fixed

- **Authentication**: Updated email/password authentication to match Skylight's current web OAuth flow. The server now follows the browser login sequence (`/oauth/authorize` -> `/auth/session` -> `/oauth/token`) and uses the returned bearer token for API requests.

### Changed

- Centralized shared API constants, including the Skylight API version header
- Updated auth-related docs and error guidance to reflect OAuth-based login
- Added automated tests for the OAuth login flow and kept live smoke validation against the real API

## [1.1.7] - 2025-12-30

### Fixed

- **Authentication**: Fixed email/password authentication to use correct `Basic base64(userId:token)` format instead of `Bearer token`. The Skylight API requires the user ID and token to be combined and base64-encoded for Basic auth.
- **Calendar Events**: Fixed `get_calendar_events` returning no events when querying a single day. The API treats `date_max` as exclusive, so we now add 1 day to ensure events on the end date are included.

### Changed

- Added debug logging for authentication flow to help troubleshoot login issues
- Added automatic retry on 401 errors for email/password auth (attempts re-login once before failing)

## [1.1.6] - 2025-12-29

- Initial public release
