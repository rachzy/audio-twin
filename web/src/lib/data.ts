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

/** All candidates, or with `onlyId` just that user if they are one (avoids the 2000-row cap dropping them). */
export async function findCandidates(user: User, onlyId?: string): Promise<Candidate[]> {
  const mine = await getProfiles(user.id);
  if (!mine) return [];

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
      SELECT c.geog, lower(c.name) AS name, c.country FROM profiles p JOIN cities c ON c.id = p.city_id
      WHERE p.user_id = ${user.id} AND p.kind = 'twin'
    ), mm AS (
      SELECT c.geog, lower(c.name) AS name, c.country FROM profiles p JOIN cities c ON c.id = p.city_id
      WHERE p.user_id = ${user.id} AND p.kind = 'me'
    ), my AS (
      SELECT
        (SELECT geog FROM mt) AS twin_geog, (SELECT name FROM mt) AS twin_name, (SELECT country FROM mt) AS twin_country,
        (SELECT geog FROM mm) AS me_geog, (SELECT name FROM mm) AS me_name, (SELECT country FROM mm) AS me_country
    )
    SELECT u.id, u.alias,
      to_jsonb(bt) - 'user_id' - 'kind' - 'city_id'
        || jsonb_build_object('city', jsonb_build_object('id', ct.id, 'name', ct.name, 'country', ct.country)) AS twin,
      to_jsonb(bm) - 'user_id' - 'kind' - 'city_id'
        || jsonb_build_object('city', jsonb_build_object('id', cm.id, 'name', cm.name, 'country', cm.country)) AS me,
      d.mine AS d_mine,
      d.theirs AS d_theirs
    FROM my, users u
    JOIN profiles bt ON bt.user_id = u.id AND bt.kind = 'twin'
    JOIN profiles bm ON bm.user_id = u.id AND bm.kind = 'me'
    JOIN cities ct ON ct.id = bt.city_id
    JOIN cities cm ON cm.id = bm.city_id
    -- Cards show only the city name, so a same-named city in the same country counts as a hit:
    -- the card filler can't know which Springfield their twin lives in.
    CROSS JOIN LATERAL (SELECT
      CASE WHEN my.twin_name = lower(cm.name) AND my.twin_country = cm.country THEN 0
        ELSE ST_Distance(my.twin_geog, cm.geog) / 1000 END AS mine,
      CASE WHEN lower(ct.name) = my.me_name AND ct.country = my.me_country THEN 0
        ELSE ST_Distance(ct.geog, my.me_geog) / 1000 END AS theirs
    ) d
    WHERE u.id <> ${user.id}
      ${onlyId ? sql`AND u.id = ${onlyId}` : sql``}
      AND (d.mine <= ${RADIUS_KM} OR d.theirs <= ${RADIUS_KM})
    LIMIT 2000`;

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
        b.result.compared - a.result.compared,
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
