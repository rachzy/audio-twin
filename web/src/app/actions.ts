"use server";

import { cookies } from "next/headers";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { SESSION_COOKIE, currentUser, findCandidate } from "@/lib/data";
import { UUID } from "@/lib/validate";
import { increment, isClientEvent } from "@/lib/analytics";
import { CAMPAIGN_COOKIE, campaignFromCookie, normalizeCampaign } from "@/lib/campaigns";
import { confirmPair } from "@/lib/pairs";

const currentCampaign = async () => campaignFromCookie((await cookies()).get(CAMPAIGN_COOKIE)?.value);

export async function confirmTwin(otherId: string) {
  const user = await currentUser();
  if (!user || user.id === otherId || !UUID.test(otherId)) return;
  // Only someone the user can actually see as a candidate; this also rejects unknown ids before the FK does.
  if (!(await findCandidate(user, otherId))) return;
  const [row] = await sql<{ campaign: string }[]>`SELECT campaign FROM users WHERE id = ${user.id}`;
  await confirmPair(user.id, otherId, row?.campaign ?? "direct");
  refresh();
}

export async function deleteMe() {
  const user = await currentUser();
  if (user) await sql`DELETE FROM users WHERE id = ${user.id}`;
  (await cookies()).delete(SESSION_COOKIE);
  redirect("/");
}

/** Landing visit. Receives only the `ref` value; the campaign is normalized against the allowlist. */
export async function trackVisit(ref: string | null) {
  const store = await cookies();
  let campaign: string;
  if (ref) {
    campaign = normalizeCampaign(ref.slice(0, 64));
    store.set(CAMPAIGN_COOKIE, campaign, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 60 * 60 * 24 * 30,
      path: "/",
    });
  } else {
    campaign = campaignFromCookie(store.get(CAMPAIGN_COOKIE)?.value);
  }
  await increment(sql, "landing_visit", campaign);
}

export async function trackEvent(event: string) {
  if (!isClientEvent(event)) return;
  await increment(sql, event, await currentCampaign());
}
