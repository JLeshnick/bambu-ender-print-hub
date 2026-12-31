# Bambu + Ender Print Hub

A 3D printing dashboard for your home, running on a Raspberry Pi. It works with a Bambu Lab printer, a Klipper-based Ender, or both on one screen.

![The Bambu view: spool shelf on the left, printer with loaded AMS spools and a print in progress on the right](docs/images/dashboard-bambu.webp)

**[→ Setup guide](docs/SETUP.md)**: step by step from a blank SD card, with pictures.

## What it does

- **Print log:** every print recorded automatically, with filament used, cost, duration, photo and pauses
- **Spools:** what is loaded where and how much is left, through [Spoolman](https://github.com/Donkie/Spoolman)
- **Queue, analytics and temperature history**
- **`.3mf` library** with an in-browser 3D and G-code viewer
- **Discord alerts** (optional) for pauses, errors, low spools and failed backups
- **Nightly backups**, on the Pi or also off-site

Built on [Home Assistant](https://www.home-assistant.io/). Bambu Handy and Bambu Cloud keep working.

| Ender view | Print log |
|---|---|
| ![Ender view with a print in progress](docs/images/dashboard-ender.webp) | ![Print log with filament, cost and result for each print](docs/images/print-log.webp) |

<sub>Pictures show sample data. The printers are drawings; yours will look the same.</sub>

## Will it work with my printer?

| Printer | Status |
|---|---|
| Bambu Lab X2D with one AMS | What this was built on |
| Other Bambu models | Untested. Logging and alerts read standard `ha-bambulab` entities, but the printer graphic, dual-nozzle fields and right-side external spool are X2D-specific |
| Ender 3 S1 Plus on Klipper/Moonraker | What this was built on |
| Other Klipper printers | Should mostly work. The name and picture will still say Ender 3 S1 Plus |
| Ender on stock Marlin firmware | Not supported; it needs Klipper and Moonraker |

This started as one person's home setup, so you may need to do some troubleshooting.

## How it fits together

```mermaid
flowchart LR
    B["Bambu Lab printer"] --> HA
    E["Ender with Klipper"] --> HA
    subgraph Pi["Raspberry Pi"]
        HA["Home Assistant<br/>dashboard and alerts"]
        V["Project Vault<br/>print log and .3mf files"]
        S["Spoolman<br/>filament inventory"]
        HA <--> V
        HA <--> S
    end
    Pi --> P["Your phone or computer"]
```

## Install

You need a Raspberry Pi 4 or 5 with 4 GB of memory, a 64 GB SD card, a free GitHub account, and an evening. An Ender must already be running Klipper and Moonraker.

**Follow the [setup guide](docs/SETUP.md).** An automated test follows its main steps on a clean Linux machine for each combination of printers, using a real Home Assistant, a virtual Klipper printer and a simulated Bambu.

## Everyday use

| Task | Command |
|---|---|
| Check that everything is healthy | `./verify-stack.sh` |
| Change printers, addresses or units | See [Changing things later](docs/SETUP.md#changing-things-later) |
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
