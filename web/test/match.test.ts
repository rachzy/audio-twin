import { describe, expect, it } from "vitest";
import { scoreMatch } from "@/lib/match";
import { emptyProfile, type Profile } from "@/lib/types";

const profile = (p: Partial<Profile>): Profile => ({ ...emptyProfile(), ...p });
const card = { artist_a: "Suki Waterhouse", artist_b: "PiNKII" };

describe("connection scoring", () => {
  it("compares top-artist overlap and listening age when both cards have them", () => {
    const a = profile({ ...card, shared_artists: 19, listening_age: "20s" });
    const r = scoreMatch(a, profile({}), profile({ ...card, shared_artists: 19, listening_age: "20s" }), profile({}), null, null);
    expect(r.connection.map((f) => [f.key, f.ok])).toEqual([
      ["artists", true],
      ["shared_artists", true],
      ["listening_age", true],
    ]);
    const miss = scoreMatch(a, profile({}), profile({ ...card, shared_artists: 13 }), profile({}), null, null);
    expect(miss.connection.find((f) => f.key === "shared_artists")?.ok).toBe(false);
  });

  it("skips fields one card doesn't show", () => {
    const r = scoreMatch(profile({ ...card, song: "Ribs" }), profile({}), profile(card), profile({}), null, null);
    expect(r.connection.map((f) => f.key)).toEqual(["artists"]);
  });
});

describe("artist hop", () => {
  it("doesn't count one artist typed twice as the whole hop, or reveal the other artist", () => {
    const victim = profile({ artist_a: "Taylor Swift", artist_b: "Phoebe Bridgers" });
    const r = scoreMatch(profile({ artist_a: "Taylor Swift", artist_b: "taylor swift" }), profile({}), victim, profile({}), null, null);
    expect(r.connection.find((f) => f.key === "artists")).toBeUndefined();
    const back = scoreMatch(victim, profile({}), profile({ artist_a: "Taylor Swift", artist_b: "Taylor Swift" }), profile({}), null, null);
    expect(back.connection.find((f) => f.key === "artists")).toBeUndefined();
  });

  it("still matches the same hop in either order", () => {
    const r = scoreMatch(profile(card), profile({}), profile({ artist_a: card.artist_b, artist_b: card.artist_a }), profile({}), null, null);
    expect(r.connection.find((f) => f.key === "artists")?.ok).toBe(true);
  });
});
