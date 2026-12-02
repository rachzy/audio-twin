import { describe, expect, it } from "vitest";
import { emptyProfile, type Profile } from "@/lib/types";
import { sameProfile, validateProfiles } from "@/lib/validate";

const city = { id: 2761369, name: "Vienna", country: "AT" };
const profile = (p: Partial<Profile>): Profile => ({ ...emptyProfile(), ...p });
const me = profile({ city, age: 25, joined_year: 2018 });
const card = { city, age: 24, star_sign: "Leo", listens: "Evening", joined_month: 3, joined_year: 2019 } as const;

describe("validateProfiles", () => {
  it("accepts a twin card without play count, genre or shared artists", () => {
    expect(validateProfiles(profile({ ...card, artist_a: "Björk", artist_b: "Grimes", song: "Army of Me" }), me)).toBeNull();
  });

  it("requires the artist hop and the shared song", () => {
    expect(validateProfiles(profile(card), me)).toEqual({ error: "twin_missing", fields: ["artist_a", "artist_b", "song"] });
  });

  it("rejects the same artist on both ends of the hop", () => {
    expect(validateProfiles(profile({ ...card, artist_a: "Björk", artist_b: "BJORK", song: "Army of Me" }), me)).toEqual({
      error: "same_artists",
    });
  });
});

describe("sameProfile", () => {
  it("compares cities by id, ignoring the extra name/country on stored rows", () => {
    expect(sameProfile(profile({ ...card, city: { id: city.id } as typeof city }), profile(card))).toBe(true);
  });

  it("sees any changed answer", () => {
    expect(sameProfile(profile({ ...card, age: 25 }), profile(card))).toBe(false);
    expect(sameProfile(profile({ ...card, city: { ...city, id: 1 } }), profile(card))).toBe(false);
  });
});
