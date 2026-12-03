# Enterprise Intelligence Frontend

React + TypeScript frontend for the FastAPI multi-agent service.

## Development

```powershell
cd frontend
npm install
npm run dev
```

The development server runs at `http://127.0.0.1:5173`. Vite proxies
`/api` and `/health` to `http://127.0.0.1:8000`, so start the backend in a
separate terminal:

```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

## Checks

```powershell
npm run lint
npm run test
npm run build
```

Set `VITE_API_BASE` when the frontend must call an API on a different origin.
That deployment also requires the backend or reverse proxy to allow CORS and
`credentials: include`; the refresh cookie is scoped to `/api/auth`.

## Authentication

The chat UI works in two modes:

- **Anonymous/local** — sends `X-API-Key` when one is configured in Settings.
  `dev` mode also accepts requests without credentials.
- **Registered user** — logs in through the account dialog (top-right button).
  The Bearer JWT takes precedence over any saved API key.

Token handling is intentionally split:

| Credential | Where it lives | Lifetime |
|---|---|---|
| Access token (JWT) | Module memory only | 15 minutes by default |
| Refresh token | `HttpOnly` cookie managed by the backend | Rotated on every refresh |
| Demo API key | `sessionStorage` for the current tab | Until the tab closes |

The access token is never written to `localStorage`. On startup the app calls
`POST /api/auth/refresh` with the cookie; if that succeeds it restores the user
via `/api/auth/me`. A failed restore simply leaves the app in local mode.
Reload-safe login therefore requires `REFRESH_TOKEN_DELIVERY=cookie`. Body
delivery is still supported for the current page session, but that refresh
token only exists in memory and is lost on reload.

If `/api/chat` returns `401` while a JWT is active, the client refreshes once
and replays the request. A second `401` clears local auth state and asks the
user to log in again. Refresh calls are shared across StrictMode's double
effect so the rotating token is not consumed twice on startup.

Session history is namespaced in `localStorage` by owner (`local` or
`user:<uuid>`), so one user's conversations are not mixed with another user's
or with the anonymous workspace. Legacy unscoped keys migrate to `local` on
first load.

## Server status and rate limits

- The connection badge in the top bar polls `GET /health`. Its tooltip and the
  Settings dialog show `mode` and Redis state:
  `ok` (cache + shared rate limit), `unavailable` (fallback to the in-process
  limiter), or `disabled` (no `REDIS_URL`).
- Chat responses expose `X-RateLimit-Limit` and `X-RateLimit-Remaining`; the
  composer footer shows the remaining quota for the current window.
- A `429` carries `Retry-After`. The UI shows a countdown, disables sending
  until it expires, and does not retry automatically.

## Other UI behavior

- Assistant answers and fenced code blocks have copy buttons (Clipboard API
  with an `execCommand` fallback).
- Failed requests show a retry action for the last message. Stopping a pending
  request leaves the backend task running, so the UI warns against immediate
  resubmission.
- Pending requests show an elapsed-time counter.
- The conversation auto-scrolls only while the user is near the bottom; a
  “latest message” button appears when they scroll up.
- The sidebar searches titles and message content.
- The active conversation can be exported as Markdown, including citations
  and run metrics when they are still in memory.

## Testing

`npm run test` runs Vitest + Testing Library in jsdom. The suite covers API
auth/refresh/rate-limit parsing, owner-scoped storage and legacy migration,
Markdown export, sidebar search, citation rendering, and an App-level
integration flow with mocked `fetch` (boot refresh, login, chat, `429`
cooldown, auth-expiry recovery, and anonymous/user workspace switching).

The integration test is in-process rather than a real browser. Playwright is
not a dependency; add it only if you need cross-browser or real network
coverage.
