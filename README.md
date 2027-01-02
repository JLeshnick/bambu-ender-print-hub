<div align="center">

# Bambu + Ender Print Hub

**One beautiful home for all your 3D printing.**<br>
Watch every print, know every spool, and keep the whole history, on a Raspberry Pi you own.

[**Set it up**](docs/SETUP.md) &nbsp;·&nbsp; [See the features](#a-look-around) &nbsp;·&nbsp; [Will it work with my printer?](#will-it-work-with-my-printer)

[![CI](https://github.com/JLeshnick/bambu-ender-print-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/JLeshnick/bambu-ender-print-hub/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-14533a?style=flat)](LICENSE)
![Raspberry Pi 4 / 5](https://img.shields.io/badge/Raspberry%20Pi-4%20%2F%205-0f1b33?style=flat)
![Home Assistant](https://img.shields.io/badge/Home%20Assistant-custom%20dashboard-2b3f7a?style=flat)

<img src="docs/images/showcase/hero.webp" width="100%" alt="The dashboard on a laptop showing the Bambu view and spool shelf, with the Ender view on a phone">

</div>

## A look around

### Watch it print, live

<img align="right" src="docs/images/showcase/print-growing.webp" width="42%" alt="Animation of a planter building up layer by layer inside the printer">

The model in the chamber is **your actual print**, drawn from its G-code and growing layer by layer in the color you loaded.

- Progress, time left and temperatures at a glance
- See what's in every AMS slot and how much is left
- Bambu and Ender one tap apart

<sub>Turn it on in the **System** tab under **Beta Features → Enable Live 3D Chamber**. Until then you see a simple drawing that grows with the print. Bambu only.</sub>

<br clear="right">

<img src="docs/images/showcase/ender.webp" width="100%" alt="Ender view with a print in progress, temperatures and controls">

<sub>The full Ender view on desktop, with live temperatures, layer progress and one-tap controls.</sub>

### Light or dark

Both themes are designed by hand, down to every chart.

<img src="docs/images/showcase/light-and-dark.webp" width="100%" alt="The analytics screen, half in the light theme and half in the dark theme">

### Every spool, on a shelf

Drag a roll onto the printer to load it. The shelf knows what's running low and what you're missing.

<img src="docs/images/showcase/shelf.webp" width="100%" alt="Spool shelf with colored rolls next to the open AMS">

### Every print, remembered

Nothing to fill in. Filament, cost, time and result are logged by themselves, and you can search and filter all of it.

<img src="docs/images/showcase/log.webp" width="100%" alt="Print log with thumbnails, filament, status, duration, weight and cost">

### Open any print in 3D

Spin the model, scrub through its layers, or replay the print.

<img src="docs/images/showcase/detail-vase.webp" width="100%" alt="Interactive 3D view of a pink spiral vase with a layer slider">

### See what your printing adds up to

<table>
<tr>
<td width="50%"><img src="docs/images/showcase/breakdown.webp" width="100%" alt="Breakdown of filament, materials, cost and color mix"><br><b>Where the filament and money go</b></td>
<td width="50%"><img src="docs/images/showcase/schedule.webp" width="100%" alt="Timeline of every print by day and hour"><br><b>Every print on a timeline</b></td>
</tr>
<tr>
<td><img src="docs/images/showcase/telemetry.webp" width="100%" alt="Temperature and humidity charts for both printers"><br><b>Temperatures and humidity, for both printers</b></td>
<td><img src="docs/images/showcase/detail-curves.webp" width="100%" alt="Temperature curves for a single print"><br><b>The heat history of any single print</b></td>
</tr>
<tr>
<td><img src="docs/images/showcase/queue.webp" width="100%" alt="Print queue with priorities and loaded filament check"><br><b>A queue that knows if the right spool is loaded</b></td>
<td><img src="docs/images/showcase/system.webp" width="100%" alt="System health page"><br><b>Backups, updates and health in one place</b></td>
</tr>
</table>

### In your pocket

The whole thing works on your phone, through the free Home Assistant app.

<img src="docs/images/showcase/phones.webp" width="100%" alt="Four phones showing the printer, print log, 3D model and analytics">

### And also

- **Discord alerts** when a print pauses, fails or a spool runs low
- **A `.3mf` library** that links your project files to the prints you made from them
- **Automatic nightly backups**, on the Pi or to the cloud ([setup & recovery](docs/BACKUPS.md))
- **Private:** it runs in your house. Bambu Handy keeps working too

[**Set it up →**](docs/SETUP.md)

<sub>Real screens from the app, filled with sample prints. The printer pictures are original drawings; the Pi enclosure image is illustrative.</sub>

## Will it work with my printer?

| Printer | Status |
|---|---|
| Bambu Lab X2D with one AMS | What this was built on |
| Other Bambu models | Untested. Logging and alerts read standard `ha-bambulab` entities, but the printer graphic, dual-nozzle fields and right-side external spool are X2D-specific |
| Ender 3 S1 Plus on Klipper/Moonraker | What this was built on |
| Other Klipper printers | Should mostly work. The name and picture will still say Ender 3 S1 Plus |
| Ender on stock Marlin firmware | Not supported; it needs Klipper and Moonraker |

This started as one person's home setup, so you may need to do some troubleshooting.

## Set it up

<img align="right" src="docs/images/showcase/pi-cutaway.webp" width="42%" alt="A Raspberry Pi in a sleek matte black and brushed aluminum case with a cutaway view">

You need a Raspberry Pi 4 or 5 (4 GB), a 64 GB SD card, a free GitHub account, and an evening. An Ender must already be running Klipper.

### [→ Follow the illustrated setup guide](docs/SETUP.md)

No Linux experience needed: every command is there to copy. An automated test follows the same main steps on a clean Linux machine, for a Bambu, an Ender, and both.

<br clear="right">

## How it fits together

It's built on [Home Assistant](https://www.home-assistant.io/) and [Spoolman](https://github.com/Donkie/Spoolman), both free and open source.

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

<details>
<summary><b>Development</b></summary>

```bash
pip install -r requirements-dev.txt
make check    # lint and tests, no printer needed
make dev      # offline dashboard at http://127.0.0.1:8765/dev/harness.html
```

To refresh the pictures in this README, run the **README screenshots** workflow, then `python3 dev/showcase/frame.py` on its download.

Add `?printers=ender` or `?printers=bambu` to preview a single-printer install. [AGENTS.md](AGENTS.md) has the technical notes.

</details>

## License

[MIT](LICENSE). Three.js and fflate in `ha-config/www/vendor/` are also MIT, under their own copyrights.

Not affiliated with Bambu Lab, Creality or Home Assistant. Product names belong to their owners. The printer illustrations are original drawings made by `dev/make_art.py`.
