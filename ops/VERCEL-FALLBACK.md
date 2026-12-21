# WebTracker Vercel fallback

This branch serves the existing Vite frontend and Express API on the same
origin. It removes the Vercel proxy to the retired Oracle address. The regular
Node server still runs its own periodic sync; the function does not create a
listener or a background timer. Use the app's manual sync in fallback mode.

## Preview without affecting production

1. Deploy this branch to the existing Vercel Vite project, not to Production.
2. For an end-to-end test, use an isolated PostgreSQL database and run
   `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f server/schema.sql`.
   That SQL is additive and leaves existing tables alone. It creates the
   database-backed login throttle required by the function.
3. Set private Preview-only `DATABASE_URL` (pooled where applicable),
   `ADMIN_PASSWORD` and a unique test `VAULT_KEY` (32 bytes, base64). Set
   `APP_ORIGIN` to the exact HTTPS preview origin if the system-generated
   `VERCEL_URL` is unavailable or you are testing a branch alias.
   Set read-only `GITHUB_TOKEN` only if needed. Do not prefix private values
   with `VITE_`.
4. Check `/api/health` returns 200, unauthenticated `/api/session` returns
   401, a cross-origin write returns 403, and the preview UI supports admin
   login, listing/importing a test repo, manual sync, and revealing a test vault
   entry. Repeat after a new function instance to verify DB-backed sessions.
5. Old local screenshots don't move with the API. New screenshot capture
   still requires a separate isolated worker.

## Production cutover (not part of preview)

Recover/restore the original PostgreSQL data and existing `VAULT_KEY` via
your secret manager. Do not generate a replacement key for real vault data:
a different key cannot decrypt the old entries. Back up the database, apply
the additive schema on the intended database, and configure the production
origin and private secrets in Vercel. Verify existing projects and encrypted
entries before changing the live route. Keep the previous deployment for
rollback. Do not run an Oracle and fallback migration against independent
writable copies at the same time.

For the fallback database, periodically remove expired `sessions` and
`login_rate_limits` using a trusted DB scheduler or a maintenance task.
Never expose an unauthenticated maintenance route.
