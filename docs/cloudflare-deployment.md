# Cloudflare Deployment

Cloudflare hosts the static frontend only. Supabase stays the backend (database, auth, storage, and
Edge Functions), so nothing server-side moves to Cloudflare.

## Option A: Workers (recommended)

`wrangler.jsonc` is already set up. In Cloudflare, create a Worker from the GitHub repository:

- Build command: `npm run build`
- Deploy command: `npx wrangler deploy`
- Worker name: must match `name` in `wrangler.jsonc` (`hris-app`)

## Option B: Pages

- Framework preset: Vite (or none)
- Build command: `npm run build`
- Build output directory: `dist`

Pages falls back to `index.html` on its own. Do not add a `/* /index.html 200` rule in `_redirects`:
Pages ignores it, and Workers can reject the deploy as an infinite loop.

## Build variables

Vite reads these while building, so set them as **build** variables, not runtime variables or secrets.
Rebuild after changing one.

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`: the anon JWT or an `sb_publishable_` key. Never use a secret or
  service-role key; everything named `VITE_*` is public in the browser.
- `VITE_ENABLED_MODULES`
- `VITE_AUTH_REDIRECT_URL`: the live site URL

`.node-version` selects Node 22.

## After the first deploy

1. In Supabase, open Authentication, URL Configuration. Set the Site URL and add the live URL to
   Redirect URLs.
2. Open `/healthz.json` and check that it returns `status: ok`.
3. Sign in, then test clock-in on a phone. Camera and location need HTTPS, which Cloudflare provides.

## Files that affect hosting

| File | Purpose |
|---|---|
| `wrangler.jsonc` | Workers static assets and single-page fallback |
| `public/_headers` | Security headers; allows camera and location for this site only |
| `public/.assetsignore` | Skips the prebuilt `.gz` files; Cloudflare compresses responses itself |
| `public/manifest.webmanifest`, `public/sw.js` | Installable app and offline shell. No HR data is cached. |

## Test locally

```bash
npm run build
npx wrangler dev
```
