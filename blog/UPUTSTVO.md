# Moj Investicioni Put: blog + brojač preuzimanja

- `site/` je ceo sajt (ovo se objavljuje).
- `netlify/functions/` su dve funkcije: `preuzimanje` (upis klika) i `brojac` (čitanje za stranicu /brojac).
- `netlify/lib/brojac.mjs` je sva logika brojanja (čuva samo zbir po jeziku i nedelji).
- `test/brojac.test.mjs` je test logike: `npm install && node test/brojac.test.mjs`.

## Netlify podešavanja (jednom)
Site configuration → Build & deploy → Continuous deployment → Link repository → `nemvida`,
**Base directory: `blog`**, build command prazno, production branch = grana koja se objavljuje.
Publish directory i functions su već u `blog/netlify.toml`.

## Brojač
Dugme na stranici liste je običan link do PDF-a. Klik šalje jezik (`sr` ili `no`) na `/api/preuzimanje`.
Zbir se vidi na `/brojac` (noindex, nije u sitemap-u, bez linka sa bloga). Broji samo `production` deploy.
Resetovanje: promeni ime skladišta (`getStore({ name: ... })`) u obe funkcije; novo ime počinje od nule.
