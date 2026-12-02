import "server-only";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { sql } from "./db";
import { RADIUS_KM, scoreMatch, type MatchResult } from "./match";
import type { Profile } from "./types";

export const SESSION_COOKIE = "twin_token";

export type User = { id: string; alias: string; contact: string | null; is_adult: boolean; token: string };

export type Candidate = {
  id: string;
  alias: string;
  twin: Profile;
  me: Profile;
  result: MatchResult;
};

const PROFILE_COLS = sql`
  p.age, p.star_sign, p.listens, p.joined_month, p.joined_year,
  p.artist_a, p.artist_b, p.genre, p.song, p.song_artist, p.play_threshold,
  p.shared_artists, p.listening_age,
  p.gifted_song, p.gifted_artist, p.gifted_plays,
  CASE WHEN c.id IS NULL THEN NULL
       ELSE json_build_object('id', c.id, 'name', c.name, 'country', c.country) END AS city
`;

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export async function currentUser(): Promise<User | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const [user] = await sql<Omit<User, "token">[]>`
    SELECT id, alias, contact, is_adult FROM users WHERE token_hash = ${hashToken(token)}`;
  return user ? { ...user, token } : null;
}

/** Fixed-window counter in Postgres, so it holds across serverless instances. */
export async function rateLimited(key: string, limit: number, windowSec: number): Promise<boolean> {
  const [{ count }] = await sql<{ count: number }[]>`
    INSERT INTO rate_limits (key, window_start, count)
    VALUES (${key}, now(), 1)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN rate_limits.window_start < now() - make_interval(secs => ${windowSec})
                   THEN 1 ELSE rate_limits.count + 1 END,
      window_start = CASE WHEN rate_limits.window_start < now() - make_interval(secs => ${windowSec})
                          THEN now() ELSE rate_limits.window_start END
    RETURNING count`;
  return count > limit;
}

export async function getProfiles(userId: string): Promise<{ twin: Profile; me: Profile } | null> {
  const rows = await sql<(Profile & { kind: "twin" | "me" })[]>`
    SELECT p.kind, ${PROFILE_COLS}
    FROM profiles p LEFT JOIN cities c ON c.id = p.city_id
    WHERE p.user_id = ${userId}`;
  const twin = rows.find((r) => r.kind === "twin");
  const me = rows.find((r) => r.kind === "me");
  return twin && me ? { twin, me } : null;
}

/** How many candidates the search keeps, strongest first. Far more than anyone scrolls. */
export const CANDIDATE_LIMIT = 500;

/**
 * People who could be my twin: their "me" city is near my twin card's city, or their twin card's city
 * is near my "me" city. A same-named city in the same country counts as a hit (distance 0), because the
 * card only shows a name and the person filling it can't tell which Springfield is meant.
 *
 * Nearby cities are found first through the cities' spatial and name indexes, then only the profiles in
 * those cities (profiles_kind_city_idx), so the cost depends on how many people are nearby, not on how
 * many signed up. Rows are ranked by a rough score in SQL before the cut, so the cut drops the weakest
 * candidates, and the order is stable across page loads (ties by id). `scoreMatch` does the real scoring.
 *
 * With `onlyId`, returns just that user if they are a candidate, without depending on the cut.
 */
export async function findCandidates(user: User, onlyId?: string): Promise<Candidate[]> {
  const mine = await getProfiles(user.id);
  const t = mine?.twin;
  const m = mine?.me;
  if (!mine || !t?.city || !m?.city) return [];
  const radiusM = RADIUS_KM * 1000;
  const low = (v: string | null) => v?.trim().toLowerCase() || null;

  const rows = await sql<
    {
      id: string;
      alias: string;
      twin: Profile;
      me: Profile;
      d_mine: number | null;
      d_theirs: number | null;
    }[]
  >`
    WITH mt AS (
      SELECT geog, lower(name) AS name, country FROM cities WHERE id = ${t.city.id}
    ), mm AS (
      SELECT geog, lower(name) AS name, country FROM cities WHERE id = ${m.city.id}
    ), near_twin AS (
      -- where my twin may live: candidates whose "me" city is here
      SELECT c.id FROM cities c, mt WHERE ST_DWithin(c.geog, mt.geog, ${radiusM})
      UNION
      SELECT c.id FROM cities c, mt WHERE lower(c.name) = mt.name AND c.country = mt.country
    ), near_me AS (
      -- where twins of people near me were placed: candidates whose twin card city is here
      SELECT c.id FROM cities c, mm WHERE ST_DWithin(c.geog, mm.geog, ${radiusM})
      UNION
      SELECT c.id FROM cities c, mm WHERE lower(c.name) = mm.name AND c.country = mm.country
    ), cand AS (
      SELECT user_id FROM profiles WHERE kind = 'me' AND city_id IN (SELECT id FROM near_twin)
      UNION
      SELECT user_id FROM profiles WHERE kind = 'twin' AND city_id IN (SELECT id FROM near_me)
    ), ranked AS (
      -- Rough ranking with scoreMatch's weights, matches only. It only decides what survives the cut,
      -- and runs before the distances so those are computed for the survivors only.
      SELECT cand.user_id AS id,
          (CASE WHEN lower(trim(bt.song)) = ${low(t.song)} THEN 10 ELSE 0 END)
        + (CASE WHEN (lower(trim(bt.artist_a)) = ${low(t.artist_a)} AND lower(trim(bt.artist_b)) = ${low(t.artist_b)})
                  OR (lower(trim(bt.artist_a)) = ${low(t.artist_b)} AND lower(trim(bt.artist_b)) = ${low(t.artist_a)})
                THEN 8 ELSE 0 END)
        + (CASE WHEN bt.shared_artists = ${t.shared_artists} THEN 6 ELSE 0 END)
        + (CASE WHEN lower(trim(bt.genre)) = ${low(t.genre)} THEN 4 ELSE 0 END)
        + (CASE WHEN bt.listening_age = ${t.listening_age} THEN 2 ELSE 0 END)
        + (CASE WHEN bt.play_threshold = ${t.play_threshold} THEN 2 ELSE 0 END)
        -- my twin card vs their "me"
        + (CASE WHEN abs(bm.age - ${t.age}::int) <= 1 THEN 4 ELSE 0 END)
        + (CASE WHEN bm.star_sign = ${t.star_sign} THEN 4 ELSE 0 END)
        + (CASE WHEN bm.joined_year = ${t.joined_year} THEN 3 ELSE 0 END)
        + (CASE WHEN bm.joined_month = ${t.joined_month} THEN 2 ELSE 0 END)
        + (CASE WHEN bm.listens = ${t.listens} THEN 1 ELSE 0 END)
        -- their twin card vs my "me"
        + (CASE WHEN abs(bt.age - ${m.age}::int) <= 1 THEN 4 ELSE 0 END)
        + (CASE WHEN bt.star_sign = ${m.star_sign} THEN 4 ELSE 0 END)
        + (CASE WHEN bt.joined_year = ${m.joined_year} THEN 3 ELSE 0 END)
        + (CASE WHEN bt.joined_month = ${m.joined_month} THEN 2 ELSE 0 END)
        + (CASE WHEN bt.listens = ${m.listens} THEN 1 ELSE 0 END)
        AS score
      FROM cand
      JOIN profiles bt ON bt.user_id = cand.user_id AND bt.kind = 'twin'
      JOIN profiles bm ON bm.user_id = cand.user_id AND bm.kind = 'me'
      WHERE cand.user_id <> ${user.id}
        ${onlyId ? sql`AND cand.user_id = ${onlyId}` : sql``}
      ORDER BY score DESC, cand.user_id
      LIMIT ${CANDIDATE_LIMIT}
    )
    SELECT u.id, u.alias,
      to_jsonb(bt) - 'user_id' - 'kind' - 'city_id'
        || jsonb_build_object('city', jsonb_build_object('id', ct.id, 'name', ct.name, 'country', ct.country)) AS twin,
      to_jsonb(bm) - 'user_id' - 'kind' - 'city_id'
        || jsonb_build_object('city', jsonb_build_object('id', cm.id, 'name', cm.name, 'country', cm.country)) AS me,
      d.mine AS d_mine,
      d.theirs AS d_theirs
    FROM ranked
    JOIN users u ON u.id = ranked.id
    JOIN profiles bt ON bt.user_id = u.id AND bt.kind = 'twin'
    JOIN profiles bm ON bm.user_id = u.id AND bm.kind = 'me'
    JOIN cities ct ON ct.id = bt.city_id
    JOIN cities cm ON cm.id = bm.city_id
    CROSS JOIN mt CROSS JOIN mm
    CROSS JOIN LATERAL (SELECT
      CASE WHEN mt.name = lower(cm.name) AND mt.country = cm.country THEN 0
        ELSE ST_Distance(mt.geog, cm.geog) / 1000 END AS mine,
      CASE WHEN lower(ct.name) = mm.name AND ct.country = mm.country THEN 0
        ELSE ST_Distance(ct.geog, mm.geog) / 1000 END AS theirs
    ) d
    WHERE d.mine <= ${RADIUS_KM} OR d.theirs <= ${RADIUS_KM}
    ORDER BY ranked.score DESC, u.id`;

  return rows
    .map((r) => ({
      id: r.id,
      alias: r.alias,
      twin: r.twin,
      me: r.me,
      result: scoreMatch(mine.twin, mine.me, r.twin, r.me, r.d_mine, r.d_theirs),
    }))
    .filter((c) => c.result.ratio > 0)
    .sort(
      (a, b) =>
        Number(b.result.mutual) - Number(a.result.mutual) ||
        b.result.ratio - a.result.ratio ||
        b.result.compared - a.result.compared ||
        (a.id < b.id ? -1 : 1),
    );
}

/** The other user as seen by `user`, or null when they aren't a candidate (out of range or nothing in common). */
export async function findCandidate(user: User, id: string): Promise<Candidate | null> {
  const [c] = await findCandidates(user, id);
  return c ?? null;
}

export async function getConfirmations(me: string, other: string) {
  const rows = await sql<{ from_user: string }[]>`
    SELECT from_user FROM confirmations
    WHERE (from_user = ${me} AND to_user = ${other}) OR (from_user = ${other} AND to_user = ${me})`;
  return {
    iConfirmed: rows.some((r) => r.from_user === me),
    theyConfirmed: rows.some((r) => r.from_user === other),
  };
}

export async function getUserById(id: string) {
  const [u] = await sql<{ id: string; alias: string; contact: string | null; is_adult: boolean }[]>`
    SELECT id, alias, contact, is_adult FROM users WHERE id = ${id}`;
  return u ?? null;
}

export async function countSearchers(): Promise<number> {
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM users`;
  return n;
}
