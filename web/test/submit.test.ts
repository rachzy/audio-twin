import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
  }),
  headers: async () => new Map([["x-forwarded-for", `10.9.${Math.floor(Math.random() * 255)}.1`]]),
}));

const { sql } = await import("@/lib/db");
const { submitProfiles } = await import("@/lib/submit");
const { currentUser } = await import("@/lib/data");

const CITY = { id: 990101, name: "Testville", country: "US" };
const twin = {
  city: CITY, age: 30, star_sign: "Leo", listens: "Evening", joined_month: 3, joined_year: 2015,
  artist_a: "A", artist_b: "B", song: "S",
};
const me = { city: CITY, age: 31, joined_year: 2016 };
const submit = (patch: object = {}) =>
  submitProfiles({ twin, me: { ...me, ...patch }, consent: true, alias: "submit-test" } as never);

describe("editing answers", () => {
  beforeAll(async () => {
    await sql`
      INSERT INTO cities (id, name, ascii_name, country, geog)
      VALUES (${CITY.id}, ${CITY.name}, ${CITY.name}, ${CITY.country}, ST_MakePoint(0, 0)::geography)
      ON CONFLICT (id) DO NOTHING`;
  });
  beforeEach(() => jar.clear());
  afterAll(async () => {
    await sql`DELETE FROM users WHERE alias = 'submit-test'`;
    await sql`DELETE FROM cities WHERE id = ${CITY.id}`;
    await sql.end();
  });

  it("clears confirmations when answers change, but not on an unchanged save", async () => {
    expect(await submit()).toBeNull();
    const otherId = (await currentUser())!.id;
    jar.clear();
    expect(await submit()).toBeNull();
    const myId = (await currentUser())!.id;
    await sql`INSERT INTO confirmations (from_user, to_user) VALUES (${myId}, ${otherId}), (${otherId}, ${myId})`;

    expect(await submit()).toBeNull();
    expect((await sql`SELECT 1 FROM confirmations WHERE ${myId} IN (from_user, to_user)`).length).toBe(2);

    expect(await submit({ age: 40 })).toBeNull();
    expect((await sql`SELECT 1 FROM confirmations WHERE ${myId} IN (from_user, to_user)`).length).toBe(0);
  });

  it("limits how often an existing user can save", async () => {
    expect(await submit()).toBeNull();
    for (let i = 0; i < 5; i++) expect(await submit({ age: 20 + i })).toBeNull();
    expect(await submit({ age: 50 })).toEqual({ error: "edit_limited" });
  });
});
