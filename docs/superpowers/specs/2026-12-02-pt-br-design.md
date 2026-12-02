# Brazilian Portuguese (pt-BR) support: design

Status: draft, waiting for Henrique's approval. Date: 2026-12-02.

## Intent

Make Audio Twin fully usable in Brazilian Portuguese, with the language in the URL. Only pt-BR now, but the
structure should let another language be added later by adding one dictionary file.

## Goals

- Every user-facing string on the site is available in pt-BR: pages, forms, errors, page titles and SEO
  descriptions, the share text and Story image, the Open Graph image, Privacy and Terms.
- Portuguese pages live under `/pt-br/...` and are cached and indexable like the English ones.
- English URLs do not change (`/`, `/find`, `/matches`, ...), so Google results, shared links and private
  `/r/<token>` links keep working.

## Non-goals

- More languages than pt-BR in this change.
- Translating anything users typed (songs, artists, genres, cities, aliases). These are shown as typed.
- Translated URL slugs (`/pt-br/encontrar`). Paths stay the same after the prefix.

## Anti-goals (a failure even if it "works")

- Language affects matching. Stored values stay canonical English (`star_sign`, `listens`); a pt-BR user and an
  English user must score exactly as before.
- Pages that are cached today become dynamic because of the language.
- A pt-BR string silently falls back to English. A missing translation must be a type error.

## Approaches considered

- **A. Own typed dictionary + `[lang]` route segment (picked).** `copy.ts` already holds nearly all UI text as one
  typed object, and pages already take `t: Dict`. Add a pt-BR object of the same type, move pages under
  `app/[lang]/`, and read the language with `next/root-params`. No dependency, small component diff, works with
  `cacheComponents` because the language comes from the URL. Cost: we write the small helpers ourselves
  (locale links, hreflang, switcher).
- **B. next-intl.** Routing, links, ICU plurals and tooling for free, but every `t.a.b` becomes `t("a.b")`
  (losing today's type-checked keys), and it needs extra setup for Cache Components. Worth it at many languages,
  not at one.
- next-i18next (Pages Router only) and Lingui (compiler plugin, rewrite every string) were ruled out.

Henrique picked A on 2026-12-02.

## Design

### Routing

- Move every page, layout and metadata image under `web/src/app/[lang]/`. The root layout becomes
  `app/[lang]/layout.tsx` with `generateStaticParams() => [{ lang: "en" }, { lang: "pt-br" }]` (required with
  Cache Components) and `<html lang>` set to `en` or `pt-BR`.
- Route handlers that are not pages stay outside: `app/api/*`, `app/r/[token]`, `robots.ts`, `sitemap.ts`,
  `icon.svg`.
- A new `web/src/proxy.ts` (Next 16's replacement for middleware):
  - `/pt-br/...` passes through.
  - `/en/...` redirects (308) to the unprefixed path, so English has one URL.
  - Any other page path is **rewritten** internally to `/en/...` (the browser URL stays unprefixed).
  - Only on `/`: if there is no `lang` cookie and `Accept-Language` prefers `pt`, redirect once to `/pt-br`.
    Crawlers and anyone with the cookie are never redirected.
  - The matcher skips `_next`, `api`, `r/`, static files, `robots.txt`, `sitemap.xml`, `icon.svg`.
- A language switch in the footer ("English · Português") links to the same path in the other language and sets
  the `lang` cookie (1 year), so the redirect on `/` respects an explicit choice.

### Dictionaries

- `web/src/lib/i18n/en.ts` (today's `copy.ts` content) and `web/src/lib/i18n/pt-br.ts`, typed `Dict`, so a
  missing or extra key fails `tsc`. `fmt()` stays.
- `web/src/lib/i18n/index.ts`: `LOCALES`, `Locale`, `hasLocale`, `getDict()` (server side, reads `lang` from
  `next/root-params`, `notFound()` for anything else), and `href(locale, path)` to build links (`/x` for en,
  `/pt-br/x` for pt-BR).
- New dictionary sections for text that is hard-coded today: page metadata (`seo.ts`, find, matches, match,
  privacy and terms titles and descriptions), the Open Graph image text, and the Privacy and Terms page bodies.
- Numbers use `toLocaleString(locale)` (the "N listeners searching" count). No dates are shown today.

### Client components

`FindFlow`, `ShareSearch`, `CityPicker`, `inputs` and `SiteChrome` import `t` directly today. The `[lang]` layout
wraps the page in a small client `I18nProvider` that receives the current dictionary and locale; client
components read them with `useI18n()`. Only the active language's dictionary is sent to the browser. Internal
`<Link>`s use `href(locale, ...)`.

### Places that need the language outside a page

- `actions.ts` `redirect("/")` after deleting data: redirect to the current language's home.
- `/r/[token]` (private link): redirect to `/matches` or `/pt-br/matches` based on the `lang` cookie, falling back
  to English. The link itself stays language-free.
- Submit API error codes are already keys that the client maps to text, so the API does not change.
- Share text, Story image and public link are built from the active dictionary; the public link points to the
  sharer's language home (`/pt-br` for pt-BR) so friends land in the same language.

### SEO

- Each public page sets `alternates.canonical` to its own language URL and `alternates.languages`
  (`en`, `pt-BR`, `x-default` pointing at English).
- `sitemap.ts` lists both languages for `/` and `/how-it-works`.
- `/matches` and match pages stay `noindex` in both languages.

### Data and matching

No schema or matching change.

### Tests

- A test that walks both dictionaries and checks every leaf is a non-empty string and that `{placeholders}`
  are the same in both languages.
- Proxy unit tests: rewrite, `/en` redirect, the one-time `Accept-Language` redirect on `/`, cookie respected,
  excluded paths untouched.
- Existing tests keep passing. Run `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run build` in `web/`.

## Left to the builder

- Exact pt-BR wording. Use the words Spotify's Brazilian Wrapped card uses where known (for example the
  "How you're connected" screen), so users can match labels to their card. Henrique reviews the copy in the PR.
- File layout of the Privacy and Terms translations (dictionary entries or one component per language).
- Whether the Open Graph image is per language or shared.
