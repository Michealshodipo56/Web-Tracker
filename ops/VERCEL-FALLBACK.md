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

## Recover data when the former Oracle VM cannot boot

A working function preview is not a recovered database. The Oracle deployment
stored its PostgreSQL 16 database as `webtracker`, wrote nightly custom-format
dumps to `/var/backups/web-tracker/webtracker-*.dump`, and kept the original
vault key in root-only `/etc/web-tracker/app.env`. The dump timer retained
roughly 14 days on disk; its most recent successful dump may be older than
the stopped VM. Neither the source paths nor a volume-backup status prove
the files exist or are usable.

In the source tenancy's Console, open **Storage → Block Storage → Boot
Volumes** and verify the old backend volume's name, availability domain,
size, and state. Check **Boot Volume Backups** for the full recovery
backup and confirm it is available. Check **Limits, Quotas and Usage →
Block Volume** in that domain: count the preserved volume, a helper's boot
disk, and any restored copy before provisioning. For example, preserving a
100 GB source, adding a default 50 GB helper disk, and restoring a second
100 GB copy would total 250 GB before other disks. A 200 GB quota cannot fit
that layout. If no room exists for a copy, stop rather than delete anything.
Use the original for a confirmed read-only attachment only after the owner
explicitly approves that source volume and the helper's identity is verified.

1. Prefer a verified independent dump and separately backed-up vault key, if
   available. Otherwise preserve both the source boot disk and its full
   volume backup. Use a restored copy for inspection when possible. In OCI,
   an eligible recovery host can
   [attach a detached Linux boot volume as a data volume](https://docs.oracle.com/en-us/iaas/Content/Block/Tasks/recoveringlinuxbootvolume.htm)
   in the same region and availability domain. The recovery host needs access
   to the source tenancy’s volume. Do not try to boot the ARM system disk on an
   x86 host. A data-only attachment can be useful even when compatible ARM
   compute is unavailable; the logical PostgreSQL dump is portable.
2. Use an isolated recovery host with restricted SSH and no public app or DB
   listeners. Verify the attachment ID, source, size and device before any
   mount operation; do not guess a device name. Specify read-only access in OCI
   if offered. Mount only the verified data filesystem read-only, with
   filesystem-appropriate options that prevent journal replay (e.g. `ro,noload`
   for ext4). Do not repair, run filesystem checks that write, start services
   from the mounted copy, or remount the original writable. Verify the mount
   point and read-only mode before accessing it.
3. The following checks only inventory candidate filenames and verify an
   archive's table of contents. Run in a private terminal on the recovery
   host with PostgreSQL 16-compatible client tools. Set `RECOVERY_MOUNT` to
   the inspected read-only mount point and `DUMP_FILE` to the selected file's
   absolute path under that mount. The commands must not reveal file
   contents or credential values.

   ```bash
   findmnt --mountpoint "$RECOVERY_MOUNT" -o TARGET,SOURCE,OPTIONS
   sudo find "$RECOVERY_MOUNT/var/backups/web-tracker" -maxdepth 1 \
     -type f -name 'webtracker-*.dump' -printf '%TY-%Tm-%Td %TH:%TM %s bytes %f\n'
   sudo test -f "$RECOVERY_MOUNT/etc/web-tracker/app.env"
   sudo pg_restore --list "$DUMP_FILE" >/dev/null
   ```

   Confirm the mount really came from the intended volume, and reject any
   symbolic links in those recovery paths before running the file checks.
   Archive listing is not a full archive or data-integrity test. If no usable
   dump exists, leave the source read-only; a PostgreSQL 16 recovery from a
   writable *copy* on a matching host may be needed, followed by a fresh logical
   dump.
4. Use a private encrypted transfer path and restrictive file permissions.
   Do not paste secrets, archive contents, or restored row data into chat,
   logs, source control, or CI. A privileged operator must export the original
   key directly to an approved secret store, not echo or source the historical
   environment file in a shell. Test-restore the candidate into a separate
   PostgreSQL database under a dedicated account with `pg_restore --no-owner
   --no-privileges --exit-on-error`. Confirm expected table and row counts,
   and verify that one existing vault entry can be decoded with the recovered
   key without printing its value. If only the archive is recoverable, the
   project data can be staged, but the vault is not recovered; don't replace
   the key or present those existing secrets as accessible.
5. Record only dump timestamp, non-sensitive counts, and pass/fail. Compare
   the archive date with the incident before approving cutover. Keep the
   original disk and backup intact.

## Production cutover (not part of preview)

Recover/restore the original PostgreSQL data and existing `VAULT_KEY` via
your secret manager. Do not generate a replacement key for real vault data:
a different key cannot decrypt the old entries. Back up the database, apply
the additive schema on the intended database, and configure the production
origin and private secrets in Vercel. Use the production-equivalent preview to verify an unauthenticated session is
rejected, cross-origin writes fail, and authorized sign-in, expected existing
project counts, and one existing vault decryption succeed without printing its
value. Probe a temporary write/read/delete with fixture data only. No DNS or
production routing change until these checks pass and the owner approves the
migration window. A new empty database or a health check alone is not recovery. Keep the previous deployment for
rollback. Do not run an Oracle and fallback migration against independent
writable copies at the same time.

For the fallback database, periodically remove expired `sessions` and
`login_rate_limits` using a trusted DB scheduler or a maintenance task.
Never expose an unauthenticated maintenance route.
