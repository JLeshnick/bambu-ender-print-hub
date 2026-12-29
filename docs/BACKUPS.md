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
