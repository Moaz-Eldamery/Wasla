# Hospital dashboard

The staff website (React + Vite, MUI, TanStack Query, i18next): one app with a screen per role, in English (default) and Arabic (right-to-left). This README also covers the app's own files in this folder and in `src/`.

**Rule:** Talks to the backend only through `src/lib/`. Permissions are enforced by the backend, not the UI. Design direction: `PRODUCT.md` in the repo root.

## Run it

```sh
pnpm --filter @wasla/hospital-dashboard dev                                          # against the gateway on :8080
VITE_PROXY_TARGET=http://localhost:4010 pnpm --filter @wasla/hospital-dashboard dev  # against `pnpm mock`
```

The site calls `/api/...` on its own origin, and the dev server forwards those calls to the gateway without the `/api` prefix, so the browser never makes a cross-origin call.

## Files

- `package.json`: dependencies and scripts (`dev`, `build`, `lint`, `test`, `generate:api-types`). `lint` also fails when `src/lib/api-types.ts` is out of date with the contract.
- `index.html`: the page Vite serves; loads `src/main.tsx`.
- `vite.config.ts`: the `/api` proxy (`VITE_PROXY_TARGET`, default `http://localhost:8080`) and the Vitest settings (jsdom, `src/test-setup.ts`, a 20 s limit per test).
- `tsconfig.json`, `tsconfig.app.json`, `tsconfig.node.json`: TypeScript 6 settings for the app code and for the Vite config. TypeScript 7 can't run `openapi-typescript`.
- `.oxlintrc.json`: lint rules.
- `public/favicon.svg`: the browser tab icon.
- `src/main.tsx`: turns on the demo clock, loads the font, the styles and the translations, then mounts the app.
- `src/demo-clock.ts`: the demo clock (business.md). With `VITE_DEMO_CLOCK_OFFSET_MS` set (by `./dev.sh --clock`), the website's `Date` is moved by the same offset as the backend.
- `src/Providers.tsx`: theme, the style cache for left-to-right or right-to-left, the TanStack Query client and the session, around the whole app.
- `src/App.tsx`: the routes. `/login`, `/reception` and `/reception/schedule` (receptionists), `/doctor` (doctors), `/lab` (lab and radiology staff), `/admin/...` (admins: statistics, assistant, staff, departments and clinics, audit log; `/admin` opens statistics), and `/`, which sends staff to their first role's screen. Staff who open another role's page by URL see "not allowed".
- `src/LoginPage.tsx`: staff login with work email and password (`POST /auth/staff/login`, which only accepts staff accounts). The blue panel shows `src/assets/login-doctor.webp`, blurred under a blue wash. Test: `LoginPage.test.tsx`.
- `src/assets/`: images bundled by Vite. `login-doctor.webp` is the login photo, supplied by Moaz and re-encoded from PNG to WebP (63 kB).
- `src/session.tsx`: who is signed in. It restores the user after a reload (`GET /auth/me`) and returns to login when the gateway answers 401. Logging out also clears the assistant conversation kept in the tab. While someone is signed in it keeps the live connection open (`lib/socket.ts`, KAN-27): a change, or coming back after a drop, reloads what's on screen, with changes 250 ms apart batched into one reload.
- `src/roles.ts`: which roles have a screen, and where each role lands after login.
- `src/theme.ts`: Wasla's palette (shared with the patient app), the status colours, the type scale and the MUI theme.
- `src/time.ts`: time helpers and `REFRESH_MS` (a 60 s safety-net refresh; changes arrive live, KAN-27). Everything is shown in Africa/Cairo time, `cairoDate()` gives the API's `date` parameter, and `formatShortDay()` writes a `YYYY-MM-DD` day as "Tue 24 Nov".
- `src/useNow.ts`: the current time, ticking every 30 seconds.
- `src/index.css`: browser surfaces MUI doesn't draw: selection, focus ring, scrollbars and tabular numerals.
- `src/test-setup.ts`: Vitest setup (jest-dom matchers, cleanup, storage reset, the fake live connection in place of `lib/socket.ts`, and a 5 s wait for elements, since a file's first render is slow while every file runs at once).
- `src/a11y.test.tsx`: the accessibility check (KAN-31): every screen, in English and Arabic, run through axe (`axe-core`, a dev dependency) with no serious or critical findings and the right text direction; plus keyboard-only checks (Tab reaches the receptionist's actions, the lab's file picker opens with Enter). Colour contrast needs a real browser, so it isn't checked here.
- `src/test-fixtures.ts`: fake data and a fake gateway (`fakeGateway`) for tests, including the admin screens' staff, departments, statistics and audit entries, and `live`, the fake live connection tests push changes through. Every name is made up.
