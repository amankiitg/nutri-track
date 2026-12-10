# Agent notes for NutriTrack

## Privacy rule (permanent, and it outranks everything below)

**Never read, query or modify another user's rows, with the service-role key or any other admin
credential, for any reason — including testing, measuring and debugging.** Meals, `daily_summaries`,
profiles, weights, photos, LLM usage: all of it. This app holds what two people ate; a number read out
of their day is still theirs even when the name is not attached, and "it was only a SELECT" is the
reason there is a rule instead of a judgement call.

So: measure with unit tests and synthetic data, or look at your own account through the app the way a
user would. When a claim needs a number from real data and it cannot come from a fixture, the honest
output is that the claim is unverified — not one query as an exception. If a check seems to require
reading someone else's rows, stop and say so.

`SUPABASE_SERVICE_ROLE_KEY` lives only in Render's environment, for the cron sweeper
(`server/src/sweep.ts`) and nothing else. It is not in the local `.env`; the local file carries a
commented placeholder instead. A local script that believes it needs it must prompt first and touch
only rows named one by one — and the sweeper is account-wide by design, which is exactly why it runs
on Render and not on a laptop.

Mobile-first PWA for tracking calories and nutrients for two users, extending to friends
later. React 19 + TypeScript + Vite + Tailwind v4 + shadcn/ui, TanStack Start/Router,
Supabase, Recharts.

## How to work here

1. **Read before you write.** Never rewrite a file that already works; make the smallest
   change that satisfies the requirement.
2. **A number in a comment is a claim, so measure it or label it as a choice.** A claim that was
   never measured is worse than no comment at all: it reads to the next person as evidence, and
   they have no way to tell a measurement from a guess. `COMMIT_TRAVEL = 58` carried "measured with
   real pointer input in Chromium: 55px springs shut, 60px latches" for a measurement nobody had
   taken — the rule it described was right and the citation made it look proven. So: if a constant
   was chosen rather than measured, say that ("60% of the slide, chosen not measured"), and if it
   was measured, say with what and where. Numbers that cannot be measured in jsdom — a layout, a
   real pointer gesture — need a browser; note the measurement and then delete the scaffolding.
3. **Nothing is finished until typecheck, tests and lint have run and their output is shown.**
   Every completion report carries those three results with their counts, because "done" is a
   claim about the tree and the tree is where the last broken thing was: `MealTimeline` gained a
   required `onEdit` that `today.tsx` never passed, and the work was reported as finished while
   `tsc --noEmit` exited 2. Show the three even when they pass — especially then, since that is
   the case where the claim is easiest to make carelessly. Capture the exit status explicitly:
   a check piped through `grep` or `tail` cannot fail the chain and will commit a broken tree.
4. **One logical change per commit**, message in the form `feat(parse-meal): ...` or
   `fix(dedupe): ...`. Keep the branch in a working state: build, typecheck and tests green.
5. **Schema changes are always a new timestamped migration** under `supabase/migrations/`.
   Never edit an application migration.
6. **Secrets stay server-side.** The Gemini key must never appear in any file under
   `src/` or `shared/`. If you find it there, that is a P0 bug — flag it and fix it first.
   Nothing secret may carry a `VITE_` prefix; Vite inlines those into the browser bundle.
   Server-only names live in `.env` locally and in Render's environment panel in
   production — one file, one place to look, with one exception: `SUPABASE_SERVICE_ROLE_KEY` is not
   read by the
   parse-meal service at all; it forwards the caller's JWT instead. Exactly one thing reads
   it: the orphan-photo sweeper (`server/src/sweep.ts`, scheduled by the `type: cron`
   service in `render.yaml`), which needs it because it must see every user's meals to know
   which photos are still referenced. It reads it from `server/src/sweep-config.ts`, which
   the web service never loads. Never add that key to `server/src/config.ts`. **It is also not in
   the local `.env`**, which carries a commented placeholder: the sweep is account-wide, so it
   cannot be narrowed to rows named one by one, and that is why it runs on Render. Running it from
   a laptop means exporting the key for that one command — which is the thing the privacy rule at
   the top of this file forbids without asking.

   `.env` has a **third** reader: the local invite tool in `tools/invite/`, which is the only
   thing that reads `GMAIL_ADDRESS` and `GMAIL_APP_PASSWORD`. It runs on a laptop, is part of no
   deployed service, and creates a Gmail _draft_ rather than sending. It is a small page on
   <http://127.0.0.1:8788> — two boxes and a button — because the credential is a password to a
   mailbox and never leaves the machine: `src/server.ts` binds to `127.0.0.1` and not `0.0.0.0`
   for the same reason. Its credential must never be printed, logged, or put in an error message
   — `tools/invite/src/redact.ts` exists for that and has the tests to match — which includes
   `imapflow`'s unhandled `error` event, an uncaught exception that prints a stack.

   The **deployed service** holds a separate Gmail credential, so an admin can invite someone from
   the admin page on a phone: `GMAIL_OAUTH_CLIENT_ID`, `GMAIL_OAUTH_CLIENT_SECRET`,
   `GMAIL_OAUTH_REFRESH_TOKEN` and `INVITE_SENDER_ADDRESS`, declared in `server/src/config.ts` and
   read only by `server/src/gmail.ts`. An OAuth refresh token rather than an app password, because
   this one lives on Render: revocable on its own, scoped, and attributed to a named app in the
   account's third-party access list. `GMAIL_COMPOSE_SCOPE` is a **restricted** scope, which for a
   public app would mean Google's verification plus an annual security assessment; this app is
   personal use under Google's under-100-users exemption, so it needs neither and the reader
   clicks through one unverified-app screen. Passing 100 users would change that. `POST /invite`
   **creates a draft and can never send**: the only Gmail endpoint in that file is `drafts.create`,
   and `server/test/gmail.test.ts` reads the source and fails if a send path is ever named in it,
   including in a comment. The invite body itself is `shared/invite-email.ts`, which `tools/invite`
   imports too, so there is one copy of what an invite says. Adding the address and drafting the
   email are one request, drafted first, so a failure grants nobody access.

7. **Row Level Security on every table**, policy `user_id = auth.uid()`. A new table without
   RLS is a bug. **A migration that creates a table also grants on it, beside its policies** —
   a grant and a policy are different things and both are required. The grant says the role may
   touch the table at all; the policy says which rows it may touch. A policy on a table no role
   may touch is never consulted: PostgREST answers `permission denied for table meals` and the
   policy is not reached, which means RLS does **not** cover this and it is easy to assume it
   does. This was invisible until now because the platform granted `all` on every new table in
   `public` to `anon`, `authenticated` and `service_role` by default; Supabase withdraws that on
   2026-10-30, so from then on the migration is the only thing that makes a table reachable.
   `20260924120000_explicit_grants_for_the_data_api.sql` states the grants for every table that
   exists and is the list to copy — `authenticated` gets only the verbs the app uses,
   `service_role` gets `all` because the sweeper is not RLS-scoped, and `anon` gets nothing,
   since every route needs a session. Do not re-create a blanket default privilege in its place:
   it is invisible, and it hands a table access before anyone has decided it should have any.
   `20260924150000_revoke_anon_table_access.sql` then removed what the default had already
   granted `anon` on the existing tables, leaving it USAGE on the schema and EXECUTE on
   `check_email_allowed` — which is `security definer`, so the sign-in screen's "is this address
   invited?" needs no privilege on `allowed_emails` from the person asking.
8. **TypeScript strict mode.** No `any` in new code. Validate every external payload with
   Zod — including anything a model returns.
9. **If a requirement conflicts with existing code, stop and ask** rather than guessing.
10. **Reproduce through the real input, and start from an intermediate state if that is where the
    bug lives.** A reproduction that begins at a clean, valid value cannot see a defect that lives
    _between_ two valid values. Twice in this codebase a function behaved correctly when called
    directly while the screen did not: the imperial height pair refused to commit unless its
    sibling already had, and an emptied grams box re-anchored 200 kcal onto 5 g at the first digit
    typed into it. Both were found by typing into the field and reading every keystroke, and
    neither by calling the function with tidy arguments. So when the report involves _editing_,
    drive the edit: clear the field, type one character at a time, blur it, and assert the whole
    chain of values rather than the final one. An intermediate value can be saved, so an
    intermediate value is a real state. An empty day is the same trap in the other direction: the
    review footer's remaining line read the day's _target_ where it needed the day's _remainder_,
    and on a day with nothing logged those are the same number, so every test passed while the
    screen was wrong from the first meal onwards. A fixture that is clean in the dimension being
    tested cannot see a defect that lives in that dimension — 408 left of a 1,771 target is not
    1,771.
11. **A soft delete is only correct if every reader agrees, so enumerate every query rather than
    the ones that look relevant.** `meals.deleted_at` means nothing unless the readers that decide
    whether a meal exists apply it. Three did — `daily_summaries`, `meals_for_day` and the day
    backfill in `20260917120000` — and three did not: the two duplicate readers in
    `src/lib/duplicates-repo.ts`, and both lookups in `save_meal`. Each omission looked locally
    reasonable, and all three were bugs: the duplicate banner named a lunch the person had already
    deleted, pressing "It is a new meal" found the same hash again and sent no request at all, and
    `save_meal` returned a deleted meal as `{created: false}` so a save reported success and wrote
    nothing. None was found by reading the code that seemed related; all three came from
    enumerating every `from("meals")` in `src/` and `server/` and every `public.meals` in
    `supabase/migrations/`. Do that enumeration again whenever you touch `deleted_at`.

The sweeper (`server/src/sweep.ts`) is the one reader that is deliberately unscoped, and it is
not an exception to this rule: it asks a different question. Not "does this meal exist?" but
"is this photo still named by any row, deleted or not?" — the undo has to be able to put a
deleted meal back, so its photos must stay referenced, and the sweep is account-wide because a
per-user view would read every other user's references as missing and delete their photos. A
divergence is a bug unless it is a different question.

The same rule reaches into the schema, where a partial unique index is a reader too: both
unique indexes on `meals` are `where deleted_at is null`, because filtering `save_meal`'s
lookups without them would have swapped a silent no-save for a unique violation
(`20260919140000`). One consequence is worth knowing. Restoring a deleted meal, which is what
the timeline's undo does, now collides if a live meal shares its fingerprint — the same
photo, the same text, the same ten-minute bucket. `restoreMeal` catches `unique_violation`
and refuses with a sentence, because the alternative reaches a phone as a constraint name.
It does not clear the collision: that would delete the meal that was logged second, which
nobody asked for, and a refusal is the smaller harm.

12. **Production test accounts live on the owner's Gmail, as
    `amank.iitg+nutritest<N>@gmail.com`.** They are real accounts on the deployed instance, so they
    are real rows in the real database, and `N` is a small integer assigned once per account
    (`+nutritest1`, `+nutritest2`, …). Two things happen when one is created, and both are part of
    creating it: it is listed in `docs/test-accounts.md` with its address and what it exists to
    exercise; and nothing else about it is written down. **Never record a password, an API key or a
    session token in that file or in this one** — an inventory of accounts is useful, and the
    credentials to reach them are not an inventory. **Do not add a test address to
    `app_settings.email_sync_exclude`.** That list is compared through
    `public.email_canonical()`, which strips dots and the `+tag` on Gmail, so one entry for
    `+nutritest1` would exclude `amank.iitg@gmail.com` itself and take the owner off product mail.
    The mailing audience already folds every alias into one contact for the same reason, so an
    alias needs no exclusion to avoid a second contact, and the owner wants to stay on the list.

## Commands

```sh
npm run dev          # frontend on http://localhost:8080
npm run build        # client + SSR bundle
npm run typecheck    # tsc --noEmit
npm test             # vitest (jsdom) — frontend and the shared module
npm run test:server  # vitest (node) — the parse-meal service
npm run smoke        # one real Gemini call on a real image; spends tokens, run by hand
npm run sweep        # orphan-photo sweeper, dry run — deletes nothing
npm run sweep:live   # the same, actually deleting
npm run invite       # local only: creates a Gmail draft of the invite; never sends
npm run test:invite  # the invite tool's own tests (node:test)
npm run lint
npm run format
```

`server/scripts/smoke-gemini.ts` spends real tokens and `server/src/sweep.ts` deletes real
photos. Neither is ever collected by a test suite. Keep it that way: the model in the suite is
a fake, and the sweeper's tests run against a fake store.

`tools/invite/` is in the same category for the same reason: it talks to a real mailbox, so its
tests build a message and stop — nothing in the suite opens a connection, and nothing reads a
credential. The invite itself lives in `tools/invite/src/invite.ts` and nowhere else;
`docs/invite-email.html` is generated from it by `npm run invite:preview` and is not edited by
hand, because two copies of an email drift and the copy that drifts is the one you send.

The service in `server/` is its own package, so run its scripts from there:

```sh
cd server
npm run dev    # service on http://localhost:8787
npm run build  # bundle to dist/index.js
npm start      # run the built bundle
npm test
```

## Known issues

- **The `/auth` hydration mismatch, and how it was fixed.** Arriving at `/auth` through the
  redirect from a guarded route (`/onboarding`, `/today`, `/settings`, `/trends` while signed
  out) logged `Hydration failed because the server rendered HTML didn't match the client`, and
  the deployed Worker threw minified React error #418. The cause: the session lives in
  localStorage, so the server that rendered `/settings` could not know nobody was signed in. It
  sent the empty shell of a client-only (`ssr: false`) route; the client's guard then redirected
  and rendered the sign-in page _inside that shell_, before hydration had committed, so React
  compared two different trees. React re-rendered and the page was correct, which is why it read
  as harmless. **The redirect is now a document navigation** — `redirect({ to, search,
reloadDocument: true })` in `_authenticated/route.tsx` and `onboarding.tsx` — so the server
  renders `/auth` itself and both sides agree. Measured 2026-11-07 in Chromium against all four
  guarded paths: no `pageerror` after the change, and `?redirect=` still carries the original
  path. Do not turn those two redirects back into router navigations; a client-only route cannot
  swap itself for another route during the first render without this error.
- **A height box that would not accept typing on a metric profile (unexplained).**
  Reported once: a metric height showing `160` where typing produced nothing usable, and
  what was typed cleared itself. Not reproducible on the metric path in any sequence tried
  — per-keypress, blur, and a change batched with a blur — and the reporter later said they
  could not reproduce it either and may have misremembered which unit they were on. A real
  and severe bug **was** found and fixed in the imperial pair around the same time: each
  box refused to commit unless its sibling was already committed, so an emptied box could
  never be written again. That is the likely cause, and it was never confirmed against the
  original report. **If this reappears on a metric profile, it is new.** Start in
  `src/components/onboarding/fields.tsx`; the imperial tests in `fields.test.tsx` show the
  shape of the coverage that did not catch it.

## Known characteristics (not bugs, do not "fix" without evidence)

- **Item granularity varies between runs on identical input.** The model runs at
  temperature 0.2, not 0, so the same photo can come back as five items one time and six the
  next — a salad split into "cucumber and tomato salad" plus "fresh arugula", say. Totals stay
  sane; the item _boundaries_ move. This is why day-over-day comparisons can look noisier than
  the underlying numbers. Left as is deliberately: it is a consequence of wanting a model that
  reads a plate rather than a lookup table. Do not chase it with prompt changes.
- **Portion estimates for calorie-dense components are the weakest part of a parse.**
  Identification is consistently good; grams are guesses from a photo. Hummus is the worst
  case found so far — a dip-sized ~50 g estimate on a bowl that plausibly holds 2–3× that,
  which moves a meal total by 150+ kcal. The same relative error on a salad moves it by ~35.
  The review screen is the mitigation: that is what it is for. Do not tune the prompt to a
  single photo.
- **A deleted meal keeps its photos, indefinitely.** The timeline's delete is a soft delete
  (`meals.deleted_at`), because the undo has to be able to put the meal back, so the row
  keeps naming its photos and the sweeper therefore never touches them. Delete then delete
  again is the only way to lose them. Accepted knowingly: the alternative is an undo that
  cannot work, or a retention rule that hard-deletes soft-deleted meals after N days. If
  photo storage ever becomes a problem, that retention rule is the fix, not a change to
  what the sweeper protects.
- **Days are frozen at write time; displayed clock times are not.** A meal's `local_date` never
  moves, but its _time_ is rendered by `formatTimeInZone(meal.eaten_at, timeZone)` using the
  profile's **current** zone. Change the zone and meals logged before the change keep their day
  while their clock times shift. Accepted knowingly, and a separate decision from the day boundary:
  if it ever matters, the fix is to store the zone alongside the meal and render with that, not to
  change how `local_date` is computed.

## Layout and conventions

- `src/routes/` — TanStack Router file-based routes. `_authenticated/` is the session-gated
  shell; `auth_.callback.tsx` is the OAuth return handler (the trailing `_` keeps it from
  nesting under `auth.tsx`, which would otherwise need to render an `<Outlet />`).
- `src/lib/targets.ts` — all BMR/TDEE/macro maths. Pure functions, unit-tested against a
  worked example. Do not reimplement this maths anywhere else.
- `src/lib/dashboard.ts` — the Today dashboard's RPC calls and the pure presentation logic
  behind the ring, the macro bars and the verdict sentence. It sums nothing: every total,
  average and count comes from a Postgres function over `daily_summaries`, because a trailing
  window has to include the days with no meals. Those functions are in
  `20260911160000_today_dashboard_functions.sql` and
  `20260911161000_dashboard_verdict_and_empty_days.sql`. `daily_totals` and `trailing_days`
  return a null `status` for a day with nothing logged: an unlogged day is unknown, not
  "under".
- **A meal's day is stored when the meal is written, and never derived when it is read.**
  `meals.local_date` is set by a `before insert or update of eaten_at` trigger from the profile's
  timezone at that moment (`20260917120000_meals_local_date.sql`), and every reader uses it:
  `daily_summaries` selects it, `meals_for_day` filters on it. Nothing may compute a day from
  `eaten_at` again. Until this change the day was derived at read time from the _current_ profile
  timezone, which made the day boundary a function of a setting: changing the timezone re-cut every
  historical day, which is exactly why the app has never followed the device. It still does not.
  The profile zone is a setting changed deliberately, and new meals use it from that point on while
  history stays put. The backfill used the profile's current timezone — the same expression the old
  view evaluated — **because that is the only value that cannot invent history**. If a zone did
  change in the past, those meals are dated as of today's zone rather than the zone at the time,
  which is what the app already showed. **Do not "fix" that by guessing historical zones** from
  `profiles.updated_at` or anything else: `updated_at` moves for weight, protein and goals too, so
  it is not evidence of a zone change, and a guess would silently move meals between days with no
  way to tell which.
- `src/lib/trends.ts` — the Trends screen: which dates to ask about, and how to say them.
  `get_period_summary` and `get_weight_series` (`20260911180000`, `20260911181000`) do all
  the aggregation, over the same `trailing_days` day spine the dashboard uses. Dates cross
  this boundary as `YYYY-MM-DD` strings and never as `Date` objects — an instant formatted
  in one zone and parsed in another is a different day. Labels are rendered with `Intl`
  en-GB, not date-fns, because date-fns gives "Sep" where the rest of the app shows "Sept".
- Charts use Recharts directly. **A `Line` inside a `BarChart` typechecks and is silently
  not drawn**; mixing bars with a line needs `ComposedChart`. This shipped broken for one
  round of review because the target line simply did not appear.
- **A y-axis is a fixed width that clips rather than making room, so it is sized from its own
  labels.** `axisWidth` in `src/lib/trends.ts` derives the width from the widest value the axis
  can print, plus a character for the rounding of the top tick. Two things bit us here. The
  charts carried `margin.left: -18`, which adds no room — it slides the label band out past the
  SVG's left edge, so the ticks lost their _leading_ digits (`3200` drawn from x=-7.8 read as
  `200`). And a constant cannot be right, because the same axis reads `3200` on a daily bucket
  and `12600` on a weekly one. jsdom has no layout engine, so this class of bug cannot be
  caught by a test: measure it in a browser, checking each label's box against the SVG's.
- `src/components/dashboard/MealTimeline.tsx` — the swipeable row, and the one place where a
  portalled child is a stranger in the DOM but a relation in React. Radix renders the actions
  menu into `document.body`, and React still bubbles its events up through the row, so a press
  on a menu _item_ reached the row's swipe handler; its `setPointerCapture` then retargeted the
  following pointerup and click to the row, and the item never completed its own click — the
  menu opened, Delete did nothing with a mouse, and the keyboard worked because it uses no
  pointer. The handler now ignores a press whose target is not inside the row
  (`currentTarget.contains(target)`), which is false for the portal. **A jsdom test cannot see
  this class of bug**: `src/test/setup.ts` stubs `setPointerCapture`, so capture does nothing
  there and the click completes in the test and not in a browser. The regression test asserts
  on the capture call; the real check is a browser with a real pointer.
- `src/components/onboarding/steps.tsx` — the question groups, shared by the onboarding
  wizard and the settings form. Change them in one place.
- `src/components/onboarding/OnboardingWizard.tsx` — the step machine, and the one place that
  reads this tab's saved answers. **It does that in an effect, never during the first render**,
  and draws a spinner until the effect has run: `sessionStorage` is not readable while rendering
  when the page is also server-rendered, and painting the draft on one side and the welcome on the
  other is a hydration mismatch. The same rule covers anything else that reads a browser store to
  decide what to draw; the first paint has to be the same on both sides.
- `shared/meal-parse.ts` — the parse-meal contract: the prompt, the Zod schemas the model's
  reply is validated against, the sanity checks and the meal fingerprint. Imported by the
  browser as `@shared/*` and by the service as `../../shared/meal-parse`. It must stay free
  of browser and Node-only APIs, because both runtimes execute it.
- `server/` — the `parse-meal` Node service (Express 5) deployed to Render. A separate npm
  package with its own lockfile, because Render builds it alone with `rootDir: server`.
  It owns no data of its own: it verifies the caller's Supabase JWT and then talks to
  Supabase and Gemini with that same token, so RLS does the authorising.
- `server/src/sweep.ts` — the orphan-photo sweeper, and the only reader of
  `SUPABASE_SERVICE_ROLE_KEY`. Two rules, both in the pure `planSweep`: a referenced photo is
  never deleted, and an unreferenced one is deleted only when it is provably older than the
  24-hour grace period. An unknown age counts as unknown, never as old. It deletes through the
  Storage API because `protect_delete` blocks direct SQL deletes. It ships in dry-run mode;
  `SWEEP_DRY_RUN=false` is the single switch, and a typo in that value stops the job rather
  than guessing.
- The model call sits behind `server/src/llm.ts`, with Gemini as the only implementation.
  The image travels as raw bytes, not as a data URL, so the provider — not the caller —
  decides the wire encoding. Gemini's response schema is derived from the Zod contract by
  `server/src/response-schema.ts`; never hand-write a second copy of the field list, in the
  prompt or anywhere else. A request with **no** photo also carries `thinkingConfig`, one
  spelling at a time: `thinkingLevel: "low"` by default, or `thinkingBudget` when
  `TEXT_THINKING_BUDGET` is set. A request with a photo carries neither, because reading the
  plate is the part worth the tokens.
- Everything the service says to the user is read on a phone, so
  `ApiError.message` is written for that reader: no provider names, no status codes, no
  Supabase internals. The technical detail belongs in `details` and in the logs, which is
  what `UPSTREAM_MESSAGES` and `SUPABASE_FAILURE_MESSAGE` are for. The daily limit is
  **enforced by `DAILY_ANALYSIS_LIMIT` / `ADMIN_DAILY_ANALYSIS_LIMIT`** in the service's
  environment, defaulting to `DAILY_ANALYSIS_LIMIT` and `ADMIN_DAILY_ANALYSIS_LIMIT` in
  `shared/meal-parse.ts`. The browser never holds its own copy: `GET /analysis-limit`
  returns what the service enforces, and the Settings card and the admin page print that.
  A hardcoded limit in `src/` is a bug, because it would survive a change to the variable
  the service acts on.
- **A model refusal is not retried, deliberately.** `finishReason` of SAFETY, RECITATION,
  BLOCKLIST, PROHIBITED_CONTENT, SPII or IMAGE_SAFETY means the model declined, and
  asking again produces the same refusal: retrying costs the user a second call out of
  their sixty to reach the same place. It also gets its own message, because the ordinary
  advice — "add a short note about what it was" — describes a note that would be refused
  for exactly the same reason. Do not collapse the two back into one retry.
- That converter identifies Zod types by `_def.typeName`, not `instanceof`: the two zod
  installs in this repo (root for `shared/`, `server/` for the service) are different copies
  and `instanceof` is false across them.
- Aggregations belong in Postgres, not in the browser.
- The Cloudflare build is Nitro's `cloudflare-module` preset. **Do not hand-write a
  wrangler config**: the preset generates `.output/server/wrangler.json` (`main`, the
  `ASSETS` binding, `nodejs_compat`, `no_bundle`, ESM rules) plus
  `.wrangler/deploy/config.json`, which is what makes a bare `wrangler deploy` from the
  root work. Nitro ignores a hand-set `main` or `assets` with a warning, so the only
  field worth configuring is the Worker name, pinned in `vite.config.ts` — unpinned it is
  derived from the git remote, and that name sets the Worker's own `*.workers.dev`
  hostname. The canonical origin is the custom domain, `https://tracknutri.app`, attached
  to the script in Cloudflare's dashboard rather than in this repository; the
  `*.workers.dev` hostname still works and is allow-listed alongside it. The name stays
  pinned because a custom domain is attached to a script _name_: renaming the Worker would
  leave the domain pointing at a script that no longer receives deploys.
- `VITE_*` values are inlined at build time, so `npm run build:cloudflare` supplies the
  production `VITE_PARSE_MEAL_URL` inline and `.env` keeps the localhost one for dev.
  `vite.config.ts` fails a production build with a missing, localhost or non-https
  parse-meal URL: nothing downstream can detect that afterwards.
- `src/lib/admin.ts` — the admin page. Two rules. **An invite address is normalised to
  `lower(trim(email))` before it is stored**, in the browser and again by a trigger on
  `allowed_emails`, because an invite that looks added and can never match is worse than
  no invite. And **`invite_requests` is the only write an uninvited person can cause**:
  the row's address comes from the `email` claim of their signed JWT, not from the
  request body, one row per address is enforced by a unique index, and a trigger skips
  repeats. Do not add an email to that body, and do not give `authenticated` an update or
  delete policy on the table.
- `src/routes/auth.tsx` and `src/routes/auth_.reset.tsx` — signing in, and the reset the screen
  offers. A wrong password for an address that _is_ on the list gets a sentence whose words are
  buttons: "Continue with Google" moves the pointer to the Google button, and "reset your
  password" opens the inline reset step. `resetPasswordForEmail` answers the same way for an
  address with no account, which is why the confirmation is unconditional; a screen that said
  "no such account" would be a way to ask whether somebody uses this app. **A Google-only
  account that finishes a reset gets a password on the same account rather than a second one**,
  deliberately: the address is the identity, and splitting it would leave somebody with two rows
  and two histories.
- `src/lib/calls.ts` — the meal-analysis budget for the signed-in user; the admin page
  reads everyone's from `admin_spend()`, which shares `local_day_start()` with
  `llm_call_budget()` so there is one day-boundary rule and not two. The limit itself comes
  from `GET /analysis-limit`, never from a constant here: see the note above on why.
- Deployment is documented in README.md, "Deploying to production": two Render services
  from `render.yaml` and a Cloudflare Worker for the frontend.
- The build targets Cloudflare Workers via Nitro's `cloudflare-module` preset
  (`vite.config.ts`); switch to `node-server` to self-host the SSR bundle.

## Checkpoint protocol (off-peak policy)
- When told "checkpoint": stop at the next safe point, commit WIP to your task branch (never main), write HANDOFF.md (done, next steps, open questions, branch), and report one line.
- When resuming: read HANDOFF.md first, then delete it once done.
- Never checkpoint mid-merge or mid-push; finish that step first.


# Filesystem boundary
Work only inside your workspace and the repos you're assigned. Never scan or search the home folder (no find ~, du ~, ls -R ~, grep -r ~, mdfind).
Never access ~/Pictures, ~/Library, ~/Desktop, ~/Documents, ~/Downloads, ~/Movies, ~/Music, Contacts, Calendar, Photos, Mail or Messages.
If a task seems to need a path outside your workspace, stop and ask.

## Emails, transactional and broadcast

**Any email (transactional or broadcast) must use `shared/email-layout.ts` and follow
`docs/email-style.md`.** Never hand-write email HTML: the broadcast `.html` files in `emails/`
are generated with `npm run email:render`, and `shared/email-layout.test.ts` fails if a
checked-in file is not the renderer's own output. The layout was extracted because the same shell
hand-written four times had already drifted; a fifth copy would drift again.

Before finishing any email change, render it at **600 px and 375 px** with playwright-core (not
the Chrome CLI, which hangs on these pages), confirm there is no horizontal overflow, and compare
it against the invite email. If it does not look like the invite, it does not ship.
