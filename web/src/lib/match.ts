import type { Profile } from "./types";

export const RADIUS_KM = 100;

export type FieldResult = {
  /** translated in the UI via dict.detail.fields[key] */
  key: string;
  weight: number;
  ok: boolean;
  detail?: string;
};

export type Direction = {
  inRadius: boolean;
  distanceKm: number | null;
  fields: FieldResult[];
};

export type MatchResult = {
  connection: FieldResult[];
  /** my twin card vs their self-report */
  mineToThem: Direction;
  /** their twin card vs my self-report */
  theirsToMe: Direction;
  ratio: number;
  compared: number;
  matched: number;
  mutual: boolean;
};

/**
 * Comparable form of a card's text: no case, Latin accents, bracketed parts, "feat." suffixes,
 * spaces or punctuation. Letters, digits and combining marks of every script are kept (Hangul,
 * Greek, Arabic, Devanagari, Thai...), so text in any language compares by its actual content.
 * Returns "" when nothing comparable is left; callers treat that as a blank field, never a match.
 */
export const norm = (s: string | null | undefined) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/\b(feat|ft|featuring)\b.*$/, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "");

function compareConnection(a: Profile, b: Profile): FieldResult[] {
  const out: FieldResult[] = [];

  const songA = norm(a.song);
  const songB = norm(b.song);
  if (songA && songB) {
    const artistA = norm(a.song_artist);
    const artistB = norm(b.song_artist);
    const ok = songA === songB && (!artistA || !artistB || artistA === artistB);
    out.push({ key: "song", weight: 10, ok, detail: b.song ?? undefined });
  }

  const pa = [a.artist_a, a.artist_b].map(norm).filter(Boolean);
  const pb = [b.artist_a, b.artist_b].map(norm).filter(Boolean);
  // the same artist twice isn't a hop: it would "match" any card that has that artist
  if (pa.length === 2 && pb.length === 2 && pa[0] !== pa[1] && pb[0] !== pb[1]) {
    const overlap = pa.filter((x) => pb.includes(x)).length;
    // one of two matching is ambiguous (likely a typo), so it's skipped
    if (overlap !== 1) {
      out.push({
        key: "artists",
        weight: 8,
        ok: overlap === 2,
        detail: `${b.artist_a} → ${b.artist_b}`,
      });
    }
  }

  if (a.shared_artists != null && b.shared_artists != null) {
    out.push({
      key: "shared_artists",
      weight: 6,
      ok: a.shared_artists === b.shared_artists,
      detail: String(b.shared_artists),
    });
  }

  if (a.listening_age && b.listening_age) {
    out.push({ key: "listening_age", weight: 2, ok: a.listening_age === b.listening_age, detail: b.listening_age });
  }

  const genreA = norm(a.genre);
  const genreB = norm(b.genre);
  if (genreA && genreB) {
    out.push({ key: "genre", weight: 4, ok: genreA === genreB, detail: b.genre ?? undefined });
  }

  if (a.play_threshold != null && b.play_threshold != null) {
    out.push({
      key: "plays",
      weight: 2,
      ok: a.play_threshold === b.play_threshold,
      detail: String(b.play_threshold),
    });
  }
  return out;
}

function compareProfile(card: Profile, self: Profile, distanceKm: number | null): Direction {
  const fields: FieldResult[] = [];

  if (card.age != null && self.age != null) {
    // Wrapped data is from earlier in the year, so allow a birthday in between
    fields.push({ key: "age", weight: 4, ok: Math.abs(card.age - self.age) <= 1, detail: String(self.age) });
  }
  if (card.star_sign && self.star_sign) {
    fields.push({ key: "sign", weight: 4, ok: card.star_sign === self.star_sign, detail: self.star_sign });
  }
  if (card.joined_year != null && self.joined_year != null) {
    fields.push({ key: "joined_year", weight: 3, ok: card.joined_year === self.joined_year, detail: String(self.joined_year) });
  }
  if (card.joined_month != null && self.joined_month != null) {
    fields.push({
      key: "joined_month",
      weight: 2,
      ok: card.joined_month === self.joined_month,
      detail: String(self.joined_month),
    });
  }
  if (card.listens && self.listens) {
    fields.push({ key: "listens", weight: 1, ok: card.listens === self.listens, detail: self.listens });
  }

  return {
    inRadius: distanceKm != null && distanceKm <= RADIUS_KM,
    distanceKm,
    fields,
  };
}

export function scoreMatch(
  myTwin: Profile,
  myMe: Profile,
  theirTwin: Profile,
  theirMe: Profile,
  distMineToThem: number | null,
  distTheirsToMe: number | null,
): MatchResult {
  const connection = compareConnection(myTwin, theirTwin);
  const mineToThem = compareProfile(myTwin, theirMe, distMineToThem);
  const theirsToMe = compareProfile(theirTwin, myMe, distTheirsToMe);

  const all = [...connection, ...mineToThem.fields, ...theirsToMe.fields];
  const max = all.reduce((s, f) => s + f.weight, 0);
  const got = all.reduce((s, f) => s + (f.ok ? f.weight : -f.weight), 0);

  const clean = (d: Direction) => d.inRadius && d.fields.every((f) => f.ok);
  const mutual = clean(mineToThem) && clean(theirsToMe) && connection.every((f) => f.ok);

  return {
    connection,
    mineToThem,
    theirsToMe,
    ratio: max ? got / max : 0,
    compared: all.length,
    matched: all.filter((f) => f.ok).length,
    mutual,
  };
}
