import "server-only";
import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { sql } from "@/lib/db";
import { SESSION_COOKIE, currentUser, getProfiles, hashToken, rateLimited } from "@/lib/data";
import { increment } from "@/lib/analytics";
import { CAMPAIGN_COOKIE, campaignFromCookie } from "@/lib/campaigns";
import { MIN_AGE, cleanProfile, cleanString, sameProfile, validateProfiles, type SubmitError } from "@/lib/validate";
import type { Submission } from "@/lib/types";

const RETENTION_DAYS = 60;
/**
 * Saves per existing user per day. Each save shows a fresh ✓/✕ per field on every match, so unlimited
 * edits would let someone work out another user's answers and pose as their perfect match.
 */
const EDITS_PER_DAY = 5;

const ADJ = ["Velvet", "Neon", "Lo-fi", "Midnight", "Electric", "Cosmic", "Vinyl", "Golden", "Static", "Echo"];
const NOUN = ["Otter", "Fox", "Moth", "Heron", "Lynx", "Comet", "Panda", "Raven", "Koi", "Owl"];
const randomAlias = () =>
  `${ADJ[randomBytes(1)[0] % ADJ.length]} ${NOUN[randomBytes(1)[0] % NOUN.length]}`;

/** Saves both cards and sets the session cookie. Returns a validation/rate-limit error, or null on success. */
export async function submitProfiles(input: Submission): Promise<SubmitError | null> {
  const twin = cleanProfile(input?.twin);
  const me = cleanProfile(input?.me);
  const invalid = validateProfiles(twin, me);
  if (invalid) return invalid;
  if (me.age != null && me.age < MIN_AGE) return { error: "too_young" };
  if (input?.consent !== true) return { error: "consent" };

  const isAdult = input?.isAdult === true && (me.age == null || me.age >= 18);
  const alias = cleanString(input?.alias, 32) ?? randomAlias();
  const contact = isAdult ? cleanString(input?.contact, 120) : null;

  const existing = await currentUser();
  if (!existing) {
    const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
    if (await rateLimited(`submit:${hashToken(ip)}`, 5, 3600)) return { error: "rate_limited" };
  } else if (await rateLimited(`edit:${existing.id}`, EDITS_PER_DAY, 86400)) {
    return { error: "edit_limited" };
  }
  const before = existing ? await getProfiles(existing.id) : null;
  const answersChanged = !!before && !(sameProfile(twin, before.twin) && sameProfile(me, before.me));
  const token = existing?.token ?? randomBytes(24).toString("base64url");
  const store = await cookies();
  const campaign = campaignFromCookie(store.get(CAMPAIGN_COOKIE)?.value);

  await sql`DELETE FROM users WHERE created_at < now() - make_interval(days => ${RETENTION_DAYS})`;
  await sql`DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'`;

  await sql.begin(async (tx) => {
    const [{ id, inserted }] = await tx<{ id: string; inserted: boolean }[]>`
      INSERT INTO users (token_hash, alias, contact, is_adult, campaign)
      VALUES (${hashToken(token)}, ${alias}, ${contact}, ${isAdult}, ${campaign})
      ON CONFLICT (token_hash) DO UPDATE
        SET alias = EXCLUDED.alias, contact = EXCLUDED.contact, is_adult = EXCLUDED.is_adult
      RETURNING id, (xmax = 0) AS inserted`;

    for (const [kind, p] of [["twin", twin], ["me", me]] as const) {
      const { city, ...rest } = p;
      const row = { user_id: id, kind, city_id: city?.id ?? null, ...rest };
      await tx`
        INSERT INTO profiles ${tx(row)}
        ON CONFLICT (user_id, kind) DO UPDATE SET ${tx(row, Object.keys(rest).concat("city_id") as (keyof typeof row)[])}`;
    }

    // A confirmation vouches for the answers as they were; changed answers need confirming again.
    // confirmed_pairs stays, so a re-confirmed pair isn't counted twice in analytics.
    if (answersChanged) await tx`DELETE FROM confirmations WHERE from_user = ${id} OR to_user = ${id}`;

    // Inside the transaction: only counted if the card is actually persisted. Edits aren't new cards.
    if (inserted) await increment(tx, "card_submitted", campaign);
  });

  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 365,
    path: "/",
  });
  return null;
}
