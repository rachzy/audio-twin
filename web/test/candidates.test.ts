import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "@/lib/db";
import { CANDIDATE_LIMIT, findCandidate, findCandidates, type User } from "@/lib/data";

const CITIES = [
  { id: 990001, name: "Springfield", country: "US", lat: 39.8, lon: -89.64 }, // Illinois
  { id: 990002, name: "Springfield", country: "US", lat: 37.21, lon: -93.29 }, // Missouri, ~350 km away
  { id: 990003, name: "Seattle", country: "US", lat: 47.61, lon: -122.33 },
  { id: 990004, name: "Miami", country: "US", lat: 25.77, lon: -80.19 },
  { id: 990005, name: "Chicago", country: "US", lat: 41.88, lon: -87.63 },
];

async function makeUser(twinCity: number, meCity: number): Promise<User> {
  const token = randomUUID();
  const [{ id }] = await sql<{ id: string }[]>`
    INSERT INTO users (token_hash, alias) VALUES (${token}, 'cand-test') RETURNING id`;
  for (const [kind, city] of [["twin", twinCity], ["me", meCity]] as const) {
    await sql`INSERT INTO profiles (user_id, kind, city_id, age, joined_year) VALUES (${id}, ${kind}, ${city}, 25, 2015)`;
  }
  return { id, alias: "cand-test", contact: null, is_adult: false, token };
}

describe("candidate search", () => {
  beforeAll(async () => {
    for (const c of CITIES) {
      await sql`
        INSERT INTO cities (id, name, ascii_name, country, geog)
        VALUES (${c.id}, ${c.name}, ${c.name}, ${c.country}, ST_MakePoint(${c.lon}, ${c.lat})::geography)
        ON CONFLICT (id) DO NOTHING`;
    }
  });
  afterAll(async () => {
    await sql`DELETE FROM users WHERE alias = 'cand-test'`;
    await sql`DELETE FROM cities WHERE id = ANY(${CITIES.map((c) => c.id)})`;
    await sql.end();
  });

  it("treats a same-named city on the card as a hit, even if it's the wrong Springfield", async () => {
    const me = await makeUser(990002, 990003); // card says Springfield MO, I live in Seattle
    const twin = await makeUser(990004, 990001); // lives in Springfield IL
    const stranger = await makeUser(990004, 990005); // lives in Chicago

    const ids = (await findCandidates(me)).map((c) => c.id);
    expect(ids).toContain(twin.id);
    expect(ids).not.toContain(stranger.id);
  });

  it("keeps the strongest candidates when a busy area has more than the cut, in a stable order", async () => {
    const card = { age: 25, star_sign: "Leo", listens: "Evening", joined_year: 2015, song: "Motion Sickness", artist_a: "Phoebe Bridgers", artist_b: "Bon Iver" };
    const me = await makeUser(990005, 990003); // card says Chicago, I live in Seattle
    await sql`UPDATE profiles SET ${sql(card)} WHERE user_id = ${me.id} AND kind = 'twin'`;

    // More weak candidates in Chicago than the cut keeps: they share only the age.
    const weak = await sql<{ id: string }[]>`
      INSERT INTO users (token_hash, alias)
      SELECT 'cand-weak-' || i || '-' || ${me.id}, 'cand-test' FROM generate_series(1, ${CANDIDATE_LIMIT + 50}) i
      RETURNING id`;
    await sql`
      INSERT INTO profiles (user_id, kind, city_id, age, joined_year)
      SELECT id, k, CASE WHEN k = 'me' THEN 990005 ELSE 990004 END, 25, 2001
      FROM unnest(${weak.map((w) => w.id)}::uuid[]) id CROSS JOIN (VALUES ('twin'), ('me')) v(k)`;

    // The real twin lives in Chicago and their card shows the same connection screen.
    const twin = await makeUser(990003, 990005);
    await sql`UPDATE profiles SET song = ${card.song}, artist_a = ${card.artist_a}, artist_b = ${card.artist_b}
              WHERE user_id = ${twin.id} AND kind = 'twin'`;

    const first = await findCandidates(me);
    expect(first[0].id).toBe(twin.id);
    expect(first.length).toBeLessThanOrEqual(CANDIDATE_LIMIT);
    expect((await findCandidates(me)).map((c) => c.id)).toEqual(first.map((c) => c.id));

    // A candidate the cut dropped can still be opened directly.
    const shown = new Set(first.map((c) => c.id));
    const dropped = weak.find((w) => !shown.has(w.id))!;
    expect((await findCandidate(me, dropped.id))?.id).toBe(dropped.id);
    expect(await findCandidate(me, me.id)).toBeNull();
  });

  it("looks up a single candidate by id, and nobody who isn't one", async () => {
    const me = await makeUser(990002, 990003);
    const twin = await makeUser(990004, 990001);
    const stranger = await makeUser(990004, 990005);

    expect((await findCandidate(me, twin.id))?.id).toBe(twin.id);
    expect(await findCandidate(me, stranger.id)).toBeNull();
    expect(await findCandidate(me, me.id)).toBeNull();
    expect(await findCandidate(me, "00000000-0000-0000-0000-000000000000")).toBeNull();
  });
});
