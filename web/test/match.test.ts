import { describe, expect, it } from "vitest";
import { norm, scoreMatch } from "@/lib/match";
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

describe("text normalization", () => {
  it("keeps every script, so different non-Latin titles don't compare equal", () => {
    for (const [x, y] of [
      ["봄날", "사랑했었다"], // Korean
      ["Σ' αγαπώ", "Καλημέρα"], // Greek
      ["تملي معاك", "نور العين"], // Arabic
      ["שלום", "תודה"], // Hebrew
      ["ดอกไม้", "ทะเล"], // Thai
      ["तुम ही हो", "कल हो ना हो"], // Hindi
    ]) {
      expect(norm(x)).not.toBe("");
      expect(norm(x)).not.toBe(norm(y));
    }
  });

  it("still ignores case, accents, punctuation, brackets and features", () => {
    expect(norm("Beyoncé")).toBe(norm("BEYONCE"));
    expect(norm("Ελλάδα")).toBe(norm("ΕΛΛΑΔΑ"));
    expect(norm("봄날 (Spring Day)")).toBe(norm("봄날"));
    expect(norm("Lose Yourself feat. X")).toBe(norm("lose yourself"));
  });

  it("treats text with nothing comparable left as blank, not as a match", () => {
    const r = scoreMatch(profile({ ...card, song: "🎵", genre: "!!" }), profile({}), profile({ ...card, song: "🔥", genre: "??" }), profile({}), null, null);
    expect(r.connection.map((f) => f.key)).toEqual(["artists"]);
  });

  it("does not make two different Korean cards a mutual match", () => {
    const me = profile({ age: 25, star_sign: "Leo" });
    const r = scoreMatch(
      profile({ artist_a: "방탄소년단", artist_b: "아이유", song: "봄날", genre: "케이팝", age: 25, star_sign: "Leo" }),
      me,
      profile({ artist_a: "블랙핑크", artist_b: "뉴진스", song: "사랑했었다", genre: "발라드", age: 25, star_sign: "Leo" }),
      me,
      10,
      10,
    );
    expect(r.connection.map((f) => [f.key, f.ok])).toEqual([
      ["song", false],
      ["artists", false],
      ["genre", false],
    ]);
    expect(r.mutual).toBe(false);
  });

  it("matches the same Korean card on both sides", () => {
    const twin = profile({ artist_a: "방탄소년단", artist_b: "아이유", song: "봄날", genre: "케이팝" });
    const r = scoreMatch(twin, profile({}), { ...twin, artist_a: "아이유", artist_b: "방탄소년단" }, profile({}), null, null);
    expect(r.connection.every((f) => f.ok)).toBe(true);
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
