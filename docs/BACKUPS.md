# Backups and recovery

## What gets backed up

`backup-3dprints.sh` runs nightly at 5:30 from `ops/crontab.txt` and keeps 14 daily and 12 monthly copies in `backups/`:

- `apps-db-*.tar.gz`: print log, Spoolman and SpoolmanSync databases
- `stack-config-*.tar.gz`: this repo's files plus `.env`

Home Assistant makes its own backups. Turn on automatic daily backups under **Settings → System → Backups**, and **save the emergency kit somewhere other than the Pi**. You can't restore those backups without its key. The dashboard reports a stale backup until this is on.

## Off-site copies (recommended)

An SD card failure takes the local backups with it.

1. Install [rclone](https://rclone.org/install/) and run `rclone config` to add a cloud remote.
2. Set `BACKUP_REMOTE` in `.env`, for example `gdrive:3DPrinting`.
3. The archives contain your Home Assistant token, so add a second rclone remote of type `crypt` for them. Point it at a folder such as `gdrive:3DPrinting/encrypted` and set `BACKUP_CRYPT_REMOTE=gdrive-crypt:`.
4. Save the crypt password and salt somewhere other than the Pi.
5. Test it with `./backup-3dprints.sh && ./ops/restore-test.sh --from-drive`.

This also uploads Home Assistant's backups and `files/` (models, timelapses, snapshots). Those two are not covered by the crypt remote.

### Google Drive OAuth: avoiding the 7-day token expiry

If you create your own Google Cloud OAuth `client_id` for rclone and leave the app in **Testing** mode, Google expires the refresh token every **7 days** and backups fail with:

```text
oauth2: "invalid_grant" "Token has been expired or revoked."
```

You have two ways to avoid this permanently:

- **Publish your OAuth app (keeps your own API quota):**
  1. In Google Cloud Console → **Google Auth Platform → Branding**, fill in **App name**, **User support email**, and **Developer contact information**.
  2. Google now also requires **Application home page**, **Application privacy policy link**, and matching **Authorized domains** before **Publish app** unlocks (a simple personal page or GitHub Pages URL is fine). Leave **App logo** empty so you don't trigger app verification.
  3. On **Audience**, click **Publish app** → **Confirm** to move from **Testing** → **In production**. (You do not need to submit for Google verification for personal use; just click through the one-time *"Google hasn't verified this app"* prompt when authorizing.)
- **Use rclone's built-in client (zero Google Cloud setup):** Leave `client_id` and `client_secret` blank when creating the `gdrive` remote. rclone's default client is already in production, so tokens do not expire every 7 days. It shares global rate limits with other users, which is normally fine for a single nightly backup with `--tpslimit 1`.

To reconnect a headless Pi after changing your OAuth settings:

1. Run `rclone config reconnect gdrive:` on the Pi.
2. Answer **`y`** to refresh the token and **`n`** to *"Use auto config?"*.
3. Run the printed `rclone authorize "drive" ...` command on a laptop/desktop with a browser, approve access, and paste the resulting JSON token back into the Pi prompt.

## Spoolman tip: logging filament refills

If you buy spool-less filament refills, log each refill as a normal spool entry right away:

- Leave **Spool weight** (empty tare) blank until you snap it onto a reusable spool — then fill in that spool's empty weight so scale-based remaining-weight checks stay accurate.
- Use a neutral **Location** such as `Storage (Refill)` and avoid words like `AMS`, `External`, or `Ender` so nothing tries to auto-match an unmounted refill to a tray.

## Rebuilding after a failure

1. Set up a new Pi with Docker and clone your private copy to `~/3dprint-stack`.
2. Download the newest archives and unpack them:

   ```bash
   mkdir -p ~/restore/db ~/restore/cfg
   tar xzf apps-db-*.tar.gz -C ~/restore/db
   tar xzf stack-config-*.tar.gz -C ~/restore/cfg
   cp ~/restore/cfg/.env ~/3dprint-stack/.env
   cd ~/3dprint-stack && python3 setup.py
   cp ~/restore/db/prints/prints.db files/db/prints.db
   ```

3. Create the containers without starting them, then load the databases. Skip the second command if you have no Bambu:

   ```bash
   docker compose create
   docker run --rm -v 3dprint-stack_spoolman_data:/data -v ~/restore/db/spoolman:/src:ro python:3.12-alpine \
     sh -c 'cp /src/spoolman.db /data/ && chown -R 1000:1000 /data'
   docker run --rm -v 3dprint-stack_spoolmansync_data:/data -v ~/restore/db/spoolmansync:/src:ro python:3.12-alpine \
     cp /src/spoolmansync.db /data/
   docker compose up -d
   ```

4. Open Home Assistant, choose **Restore from backup** on the welcome screen, and use your emergency kit key.
5. Copy your `files/` folder back if you had an off-site copy, then run `crontab ops/crontab.txt` and `./verify-stack.sh`.
