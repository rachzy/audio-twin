import { norm } from "./match";
import { LISTENING_AGES, LISTEN_TIMES, STAR_SIGNS, type Profile } from "./types";

/** Twin card fields the server rejects when blank. */
export const TWIN_REQUIRED = [
  "city", "age", "star_sign", "listens", "joined_month", "joined_year",
  "artist_a", "artist_b", "song",
] as const satisfies readonly (keyof Profile)[];

/** "About you" fields: city is required, plus at least ME_MIN of these. */
export const ME_COUNTED = ["age", "star_sign", "listens", "joined_year"] as const satisfies readonly (keyof Profile)[];
export const ME_MIN = 2;

export type SubmitError =
  | { error: "twin_missing"; fields: (typeof TWIN_REQUIRED)[number][] }
  | { error: "same_artists" }
  | { error: "me_min" }
  | { error: "rate_limited" }
  | { error: "edit_limited" }
  | { error: "consent" }
  | { error: "too_young" };

export const MIN_AGE = 16;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const str = (v: unknown, max = 120) => {
  if (typeof v !== "string") return null;
  const t = v.trim().slice(0, max);
  return t || null;
};
const int = (v: unknown, min: number, max: number) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v ? Number(v) : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};
const oneOf = <T extends readonly string[]>(v: unknown, list: T) =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? v : null;

export { str as cleanString };

/** Only canonical values survive; translated labels (e.g. "Escorpio") are dropped. */
export function cleanProfile(p: Partial<Profile> | undefined): Profile {
  const year = new Date().getFullYear();
  return {
    city: p?.city && Number.isInteger(p.city.id) ? p.city : null,
    age: int(p?.age, 10, 100),
    star_sign: oneOf(p?.star_sign, STAR_SIGNS),
    listens: oneOf(p?.listens, LISTEN_TIMES),
    joined_month: int(p?.joined_month, 1, 12),
    joined_year: int(p?.joined_year, 2008, year),
    artist_a: str(p?.artist_a),
    artist_b: str(p?.artist_b),
    genre: str(p?.genre),
    song: str(p?.song),
    song_artist: str(p?.song_artist),
    play_threshold: int(p?.play_threshold, 1, 100000),
    shared_artists: int(p?.shared_artists, 1, 100),
    listening_age: oneOf(p?.listening_age, LISTENING_AGES),
    gifted_song: str(p?.gifted_song),
    gifted_artist: str(p?.gifted_artist),
    gifted_plays: int(p?.gifted_plays, 1, 100000),
  };
}

/** The artist hop names two different artists; the same name twice would match any card that has it. */
export const sameArtists = (p: Profile) => !!p.artist_a && !!p.artist_b && norm(p.artist_a) === norm(p.artist_b);

export const meFilledCount = (me: Profile) => ME_COUNTED.filter((k) => me[k] != null).length;

export function validateProfiles(twin: Profile, me: Profile): SubmitError | null {
  const fields = TWIN_REQUIRED.filter((k) => twin[k] == null);
  if (fields.length) return { error: "twin_missing", fields };
  if (sameArtists(twin)) return { error: "same_artists" };
  if (!me.city || meFilledCount(me) < ME_MIN) return { error: "me_min" };
  return null;
}

/** True when two cards hold the same answers. Cities compare by id only (stored rows carry name/country too). */
export function sameProfile(a: Profile, b: Profile): boolean {
  return (Object.keys(a) as (keyof Profile)[]).every((k) =>
    k === "city" ? (a.city?.id ?? null) === (b.city?.id ?? null) : (a[k] ?? null) === (b[k] ?? null),
  );
}
