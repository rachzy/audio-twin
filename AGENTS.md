# AGENTS.md

Guidance for coding agents working in this repository. `CLAUDE.md` imports this file.

## What this is

Spotify Wrapped 2026 (released 2026-12-02) pairs each listener with an anonymous **Audio Twin**: someone with similar taste, described only by a few facts on the Wrapped card (nearest big city, age, star sign, when they usually listen, when they joined Spotify) and a "How you're connected" screen (an artist hop, shared genre, shared song with a play threshold, number of shared top artists, listening age). Spotify gives no way to contact the twin and has no API for it.

This site (live at audio-twin.vercel.app) lets twins find each other. Each user types two profiles:

- **twin**: copied from their own Wrapped card.
- **me**: self-reported facts about themselves.

User A's twin card should describe user B's "me", and vice versa. Both users' "How you're connected" screens should be identical, which makes that screen the strongest signal and the anti-troll check. `DESIGN.md` has the original product notes and the card's screen-by-screen contents. Not affiliated with Spotify. The traffic is a short Wrapped spike (2–3 weeks), so robustness under load matters more than features.

## Layout

All app code lives in `web/` (Next.js). The repo root only holds docs, `docker-compose.yml` (local PostGIS) and the license. Run every npm command from `web/`.

`web/AGENTS.md` is a block that `next dev` writes and re-adds. It says this Next.js version (16.x, with React 19.3) differs from training data: read `web/node_modules/next/dist/docs/` before using a Next API you're unsure about. Don't delete that file.

## Commands (from `web/`)

```bash
npm install
npm run db:up        # PostGIS 17 in Docker on localhost:5433 (user/pass/db: twin)
npm run db:setup     # applies db/schema.sql, loads GeoNames cities (downloads on first run); idempotent
npm run db:seed      # optional fake users around Vienna; log in via http://localhost:3000/r/demo-token
npm run dev

npm run lint
npx tsc --noEmit
npm test                                  # vitest run; needs the Docker DB
npx vitest run test/match.test.ts         # one file
npx vitest run -t "skips fields"          # one test by name
npm run build
DATABASE_URL=... npm run db:funnel -- 30  # per-campaign funnel for the last 30 days
```

Tests run against a separate `twin_test` database that `test/global-setup.ts` creates and migrates with the real `schema.sql` (override with `TEST_DATABASE_URL`). `server-only` is aliased to an empty module in `vitest.config.mts`, so `src/lib` server modules can be imported in tests. DB tests insert cities with ids in the 990000 range and clean up after themselves.

Before a PR, the README asks for lint, `tsc --noEmit`, tests and build to pass in `web/`.

## Data model (`web/db/schema.sql`)

- `cities`: GeoNames `cities1000` (more than 100k rows; the README's "cities15000 / 34k" is out of date), with `geography(Point)` plus trigram and prefix indexes.
- `users`: `token_hash` (SHA-256 of the session token), `alias`, `contact` (stored only when 18+), `is_adult`, `campaign`, `created_at`.
- `profiles`: primary key `(user_id, kind)` where `kind` is `'twin'` or `'me'`. Same columns for both kinds, every field nullable, `city_id` references `cities`.
- `confirmations(from_user, to_user)`: one-way "that's me" clicks.
- `confirmed_pairs(user_a < user_b)`: one row per mutual pair, so it's counted once.
- `rate_limits`: fixed-window counters keyed by hashed IP.
- `analytics_daily(day, event, campaign, count)`: aggregate counters only.

Schema changes:

- `schema.sql` is the only migration mechanism. It runs on every deploy (`vercel-build` runs `db/setup.mjs --ci` and then `next build`) and on every test run, so it must stay idempotent: `CREATE ... IF NOT EXISTS`.
- New columns go in a `DO $$ ... IF NOT EXISTS (information_schema.columns ...) ... ALTER TABLE` block, because a bare `ALTER TABLE` takes an exclusive lock even when it does nothing and can hang the live site. `setup.mjs` also sets `lock_timeout = '5s'`.
- A new profile field has to be added in all of these places: `schema.sql`, `Profile` and `emptyProfile` in `src/lib/types.ts`, `cleanProfile` in `src/lib/validate.ts`, `PROFILE_COLS` in `src/lib/data.ts`, scoring in `match.ts` if it's compared, the form in `src/app/find/FindFlow.tsx`, and the labels in `src/lib/copy.ts`.

## Submission flow

`FindFlow.tsx` (client) does a `fetch` POST to `/api/submit` (`src/app/api/submit/route.ts`), which calls `submitProfiles` in `src/lib/submit.ts`. Submission was moved from a Server Action to a route handler so open tabs keep working across deploys, which is why the route does its own same-origin CSRF check and body size limit.

`submitProfiles`:

1. Normalizes input with `cleanProfile`. Only canonical enum values survive (English star signs, `LISTEN_TIMES`, `LISTENING_AGES` from `types.ts`); the UI translates labels, the database never stores them translated.
2. Validates: twin requires the `TWIN_REQUIRED` fields; "me" requires a city plus at least 2 of `ME_COUNTED`. Users must be 16+ and consent. `contact` is kept only for 18+ users.
3. Rate-limits new users to 5 per hour per hashed IP.
4. Deletes users older than 60 days. Retention runs here, on each submit; there's no cron job.
5. In a single transaction, upserts the user by `token_hash` and both profiles. Resubmitting edits the same user.
6. Sets an httpOnly `twin_token` cookie.

## Sessions

There are no accounts. A random token lives in the `twin_token` cookie and only its hash is stored. `currentUser()` in `data.ts` resolves it. `/r/[token]` (a route handler) sets the cookie from a private link so a session can move to another device. Its responses are noindex and no-store. Never log the token or put it in share URLs.

## Matching (the core logic)

There are two stages: a candidate search in SQL, then scoring in TypeScript.

**1. Candidate search, `findCandidates` in `src/lib/data.ts`.** One query computes two distances for every other user:

- `d_mine`: my twin-card city to their "me" city.
- `d_theirs`: their twin-card city to my "me" city.

A candidate is kept if either distance is within `RADIUS_KM` (100 km). A same-named city in the same country counts as distance 0, because the card shows only a name and the person filling it can't tell which Springfield is meant. The query is capped at `LIMIT 2000`. It has no score in SQL and no pagination. It runs in full on every `/matches` and `/matches/[id]` render, and the detail page finds its candidate by re-running the whole search.

**2. Scoring, `scoreMatch` in `src/lib/match.ts`.** This is a pure function covered by `test/match.test.ts`. Three groups of comparisons:

- **Connection**: my twin card vs their twin card. Both should show the same screen. Weights: song 10 (plus song artist when both are given), artist pair 8, shared-artist count 6, genre 4, listening age 2, play threshold 2. For the artist pair, exactly 1 of 2 matching is treated as a probable typo and skipped, not counted as a miss.
- **mineToThem**: my twin card vs their "me". **theirsToMe**: their twin card vs my "me". Weights: age 4 (±1, since Wrapped data is from earlier in the year), star sign 4, joined year 3, joined month 2, usually listens 1.

Rules:

- A field that is null on either side is skipped: no points, no penalty.
- A match adds its weight and a mismatch subtracts it. `ratio = (sum of +/- weights) / (sum of compared weights)`, so it ranges from -1 to 1. Only candidates with `ratio > 0` are shown.
- `mutual` means both directions are within the radius, every compared field agrees, and every connection field agrees. Anything else is a "possible twin".
- Sort order: mutual first, then ratio, then number of fields compared.
- Text fields are compared after `norm()`, which strips accents, case, bracketed parts, "feat." suffixes and punctuation. It keeps Cyrillic, kana and CJK.
- `gifted_*` fields are stored and shown on the detail page as a "real test" prompt, but they aren't scored.
- Weights and distance are a heuristic. `RADIUS_KM` is meant to be tuned from confirmed pairs. Changing either changes who sees whom, so update the `/how-it-works` copy when you do.

**Disclosure rule.** `FieldResult.detail` holds the candidate's value, but the UI shows it only when `ok` is true (`matches/[id]/page.tsx`). Otherwise it shows "no match". This keeps people from fishing for a twin's answers. Keep it that way in any new view.

## Confirmation and contact

`confirmTwin` (a Server Action in `src/app/actions.ts`) calls `confirmPair` in `src/lib/pairs.ts`. In one transaction it takes an advisory lock on the ordered pair, inserts the confirmation, and checks for the reverse one. On a mutual confirmation it inserts `confirmed_pairs` once and counts `pair_confirmed` once, even with concurrent clicks; `test/pairs.test.ts` covers the race through the `beforeCommit` seam. Contact details show only when both users have confirmed and both are adults. `deleteMe` removes the user, and cascades delete everything else.

## Analytics and campaigns

- `analytics_daily` stores only `(day, event, campaign, count)`. Allowed events are in `src/lib/analytics.ts`. Only `CLIENT_EVENTS` can be reported from the browser (`trackEvent`); `card_submitted` and `pair_confirmed` are counted server-side inside the same transaction as the write.
- `/?ref=<slug>` is checked against the allowlist in `src/lib/campaigns.ts`. Unknown values become `other`, no ref becomes `direct`. The value lives 30 days in the `twin_ref` cookie and is re-validated on every read.
- Vercel Web Analytics is wired in `components/WebAnalytics.tsx` with scrubbed URLs.

## Other conventions

- **Copy**: all UI text is in `src/lib/copy.ts` (`t`, with `fmt` for `{var}` placeholders). It is English-only for now, but it's structured as a dictionary, and stored values never depend on language. User-entered text is never translated (`format.ts`).
- **Sharing** (`share.ts`, `story.ts`): the share payload is the only data that leaves the device. It's the public homepage URL (`PUBLIC_ORIGIN` from `site.ts`, set by `NEXT_PUBLIC_SITE_URL`) and, if the user opts in, the twin-card city. Never add tokens, ids or matching clues to it. `story.ts` draws the 1080×1920 story image on a canvas.
- **City autocomplete** (`/api/cities`): every branch of its WHERE clause must stay index-backed (prefix btree or trigram, with alt names only from 3 characters). A sequential scan there has taken the site down before. Responses are CDN-cached.
- **Next config**: `cacheComponents` is on. Pages that read cookies render dynamic parts inside `<Suspense>`. The landing page counter uses `"use cache"` with `cacheLife("minutes")` so the busiest page doesn't wait on the database. Private routes set `robots: NOINDEX` (`src/lib/seo.ts`).
- **Database client** (`src/lib/db.ts`): the `postgres` package with `prepare: false`, because Neon's pooled endpoint runs PgBouncer in transaction mode. Keep it that way. `setup.mjs` prefers `DATABASE_URL_UNPOOLED`.
- **Deploy**: Vercel with root directory `web`, Neon Postgres, functions pinned to `fra1` next to the database (`vercel.json`).
- **Privacy**: no new personal data, trackers or third-party scripts without an issue first. Screenshots are never stored. Security reports go through GitHub private vulnerability reporting.
