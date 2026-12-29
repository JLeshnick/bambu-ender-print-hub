# Bambu + Ender Print Hub

A self-hosted 3D printing dashboard that runs on a Raspberry Pi. It works with a Bambu Lab printer, a Klipper-based Ender, or both on one screen.

- **Print log:** every print recorded automatically, with filament used, cost, duration, photo and pauses
- **Spools:** what is loaded where and how much is left, through [Spoolman](https://github.com/Donkie/Spoolman)
- **Queue, analytics and temperature history**
- **`.3mf` library** with an in-browser 3D and G-code viewer
- **Discord alerts** (optional) for pauses, errors, low spools and failed backups
- **Nightly backups**, on the Pi or also off-site

Built on [Home Assistant](https://www.home-assistant.io/). Bambu Handy and Bambu Cloud keep working.

## Will it work with my printer?

| Printer | Status |
|---|---|
| Bambu Lab X2D with one AMS | What this was built on |
| Other Bambu models | Untested. Logging and alerts read standard `ha-bambulab` entities, but the printer graphic, dual-nozzle fields and right-side external spool are X2D-specific |
| Ender 3 S1 Plus on Klipper/Moonraker | What this was built on |
| Other Klipper printers | Should mostly work. The name and picture will still say Ender 3 S1 Plus |
| Ender on stock Marlin firmware | Not supported; it needs Klipper and Moonraker |

This started as one person's home setup. Expect to do some troubleshooting.

## What you need

- A Raspberry Pi 4 or newer with 4 GB of RAM, running 64-bit Raspberry Pi OS (another Debian-based machine should work)
- [Docker](https://docs.docker.com/engine/install/) with the Compose plugin, plus `git`, `curl` and `python3`
- Your user in the `docker` group, with user ID 1000 (check with `id -u`)
- For an Ender: Klipper and Moonraker already running on the printer's own host

## Install

### 1. Make your own private copy

Click **Use this template → Create a new repository** and choose **Private**. Your copy will hold your printer's serial number and home network addresses. `deploy.sh` also updates the Pi from your copy, so you need one you can push to.

On the Pi, clone it to exactly this folder:

```bash
git clone git@github.com:YOU/YOUR-COPY.git ~/3dprint-stack
cd ~/3dprint-stack
```

### 2. Choose your printers and start

```bash
python3 setup.py
python3 ops/migrate_db.py
docker compose up -d
```

If you don't know the Bambu prefix yet, press Enter to skip it.

### 3. Connect the printers in Home Assistant

1. Open `http://<pi-address>:8123` and create your account.
2. Install [HACS](https://hacs.xyz/docs/use/download/download/) (use the Container instructions).
3. **Bambu:** in HACS, install [Bambu Lab](https://github.com/greghesp/ha-bambulab), restart Home Assistant, then add the integration. Leave LAN-only mode off if you want Bambu Handy to keep working.
4. **Ender:** in HACS, install [Moonraker](https://github.com/marcolivierarsenault/moonraker-home-assistant), restart, then add the integration. **Name the printer `Ender S1 Plus`**, because the dashboard looks for entities starting with `ender_s1_plus`.
5. Make every temperature sensor use the unit you chose in `setup.py`.

### 4. Add your access token

In Home Assistant, open your profile, then **Security → Long-lived access tokens → Create token**. Paste it into `.env` as `HA_TOKEN=...`.

**Bambu:** run `python3 setup.py` again. For the prefix, open **Developer tools → States**, search for `print_status`, and paste that entity ID.

### 5. Save your settings and deploy

`deploy.sh` always installs what is on GitHub, so commit and push first. `.env` is ignored and stays on the Pi.

```bash
docker compose up -d
python3 ops/bootstrap_ha.py
git add -A && git commit -m "Configure my printers" && git push
./deploy.sh master
```

Open **3D Printing** in the Home Assistant sidebar.

### 6. Schedule the background jobs

These handle backups, the System tab and the Deploy button. This **replaces** your current crontab, so check `crontab -l` first and merge by hand if it isn't empty.

```bash
crontab ops/crontab.txt
```

### 7. Finish spool tracking

- **Spoolman** (`http://<pi-address>:7912`): add your filaments and spools.
- **Bambu:** open SpoolmanSync at `http://<pi-address>:3000`, connect it to Home Assistant and Spoolman, and assign spools to AMS trays.
- **Ender:** add this to `moonraker.conf`, then restart Moonraker:

  ```ini
  [spoolman]
  server: http://<pi-address>:7912
  ```

  Also add your Home Assistant address to `cors_domains` and your network to `trusted_clients` under `[authorization]`, so the dashboard buttons can reach the printer.

## Everyday use

| Task | Command |
|---|---|
| Check that everything is healthy | `./verify-stack.sh` |
| Change printers, addresses or units | `python3 setup.py`, then commit, push and deploy |
| Deploy your latest changes | `./deploy.sh master` |
| Preview a branch without touching the live dashboard | `./deploy.sh my-branch --dev` |
| Roll back | `./deploy.sh deploy-<date>` (see `git tag`) |
| Back up now | `./backup-3dprints.sh` |

`deploy.sh` refuses to run during a print.

See [docs/BACKUPS.md](docs/BACKUPS.md) for off-site copies and recovery.

## Security

This is meant for a trusted home network. **Don't forward any of these ports to the internet.** For access away from home, use a VPN such as [Tailscale](https://tailscale.com/).

- Spoolman and SpoolmanSync have no login, so anyone on your network can open them.
- Home Assistant serves everything in `ha-config/www/` without a login. That includes your print history, queue, snapshots and recent log lines.
- Syncthing (optional) has no password until you set one at `:8384`.
- `.env` holds your Home Assistant token. It is also inside the config backups, so turn on encryption before copying them off-site.

## Services

| Service | Port | Used for |
|---|---|---|
| Home Assistant | 8123 | Dashboard, printer connections, automations |
| Project Vault (`vault/`) | 8124 | Print log, queue and `.3mf` library API |
| Spoolman | 7912 | Filament inventory |
| SpoolmanSync | 3000 | AMS tray sync (Bambu only) |
| Syncthing | 8384 | Shared `.3mf` folder (optional) |

## Development

```bash
pip install -r requirements-dev.txt
make check    # lint and tests, no printer needed
make dev      # offline dashboard at http://127.0.0.1:8765/dev/harness.html
```

Add `?printers=ender` or `?printers=bambu` to preview a single-printer install. [AGENTS.md](AGENTS.md) has the technical notes.

## License

[MIT](LICENSE). Three.js and fflate in `ha-config/www/vendor/` are also MIT, under their own copyrights.

Not affiliated with Bambu Lab, Creality or Home Assistant. Product names belong to their owners. The printer illustrations are original drawings made by `dev/make_art.py`.
