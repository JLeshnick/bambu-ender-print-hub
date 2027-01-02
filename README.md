<div align="center">

<img src="assets/icon.svg" width="56" height="56" alt="Bambu + Ender Print Hub icon">

# Bambu + Ender Print Hub

**One calm, sharp home for all your 3D printing.**<br>
Watch every print live, know every spool, plate and nozzle, and keep the whole history — on a Raspberry Pi you own.

[**Set it up**](docs/SETUP.md) &nbsp;·&nbsp; [See the features](#a-look-around) &nbsp;·&nbsp; [Spool labels](#thermal-spool-labels-optional) &nbsp;·&nbsp; [Will it work with my printer?](#will-it-work-with-my-printer) &nbsp;·&nbsp; [How it fits together](#how-it-fits-together)

[![CI](https://github.com/JLeshnick/bambu-ender-print-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/JLeshnick/bambu-ender-print-hub/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-14533a?style=flat)](LICENSE)
![Raspberry Pi 4 / 5](https://img.shields.io/badge/Raspberry%20Pi-4%20%2F%205-0f1b33?style=flat)
![Home Assistant](https://img.shields.io/badge/Home%20Assistant-custom%20dashboard-2b3f7a?style=flat)
![Local-only](https://img.shields.io/badge/privacy-local--only-14532d?style=flat)

<br>

<img src="docs/images/showcase/hero.webp" width="100%" alt="Dashboard on a laptop showing the realistic Bambu X2D with live 3D chamber, etched Z/layer gauge, and engineering spool shelf alongside the Ender 3 S1 Plus on a phone">

</div>

## A look around

Everything lives inside Home Assistant with a custom industrial UI tuned for desktop and phone — fast, tabular, zero clutter, and built to stay private on your home network.

- **Realistic live printer stages:** photorealistic X2D & Ender 3 S1 Plus views (with a one-tap **Vector SVG** fallback in the System tab), live toolhead animation, and an open-lid AMS 2 Pro drag-and-drop loader
- **Live 3D chamber & etched Z gauge:** renders your actual G-code growing layer-by-layer inside the build chamber alongside a clickable **mm / layer** gauge locked to the full build height
- **Unified live modals:** jump between **Live Camera** and **Live 3D** from one segmented header, track live plate/nozzle mismatches, and scrub layers with live ETA and cost previews
- **Hardware & filament tracking:** track physical spools (including CF/engineering rolls), build plates, nozzles, cold pulls, plate washes, and paused mid-print runout swaps

### Watch it print, live

<img align="right" src="docs/images/showcase/print-growing.webp" width="42%" alt="Animation of a teal twisted planter growing layer by layer inside the realistic X2D chamber with the left-pillar etched Z gauge">

The model inside the chamber is **your actual print**, parsed straight from its `.gcode.3mf` in the browser and built up layer by layer in the filament color you loaded — zero CPU load on the Pi.

- Click the etched left-pillar gauge anytime to toggle **mm ↔ layers** across the full 0–256 mm build height
- Switch between **3D Part** and **Benchy** progress mode (and **Realistic** vs. **Vector SVG** artwork) per device in **System**
- Active AMS slots, external spool (`PETG-CF`, `TPU`, etc.), dual-nozzle temps, and finish ETA stay readable at a glance
- Bambu and Ender sit one tap apart at the top of the screen

<br clear="right">

### Live chamber camera & 3D, one click apart

Tap the chamber to open the unified live modal — flip straight between the **Live Camera** feed and the interactive **Live 3D** view without losing chamber temps, lighting/camera controls, door status, or plate/nozzle verification. In **Live 3D**, scrub to any earlier layer to inspect internal infill and preview elapsed time, filament, and cost — a translucent plane and live marker stay locked at the printer's current layer with a one-tap **Back to L###** link.

<table>
<tr>
<td width="50%"><img src="docs/images/showcase/camera.webp" width="100%" alt="Live chamber camera modal showing a teal twisted planter mid-print on a textured PEI plate with Live Camera and Live 3D header toggle"><br><b>Live Chamber Camera</b><br><sub>Sample chamber frame generated for the README; modal UI, toggle, and telemetry panel are captured live.</sub></td>
<td width="50%"><img src="docs/images/showcase/live-3d.webp" width="100%" alt="Live 3D modal scrubbed to layer 106 of 240 while the live layer plane floats at layer 163 with internal gyroid infill and live preview cost/weight stats"><br><b>Live 3D, scrubbed off the live layer</b><br><sub>Translucent plane marks live <b>L163</b> while inspecting <b>L106</b> infill, ETA, filament used, and estimated cost.</sub></td>
</tr>
</table>

### Full Ender 3 S1 Plus view

The same crisp experience for Klipper/Moonraker printers — complete with a 4-state readiness classifier (**Pi Offline** / **PSU Off** / **Ready · Printing · Paused** / **Fault**), live temps, layer progress, spool swapping, and one-tap controls.

<img src="docs/images/showcase/ender.webp" width="100%" alt="Realistic Ender 3 S1 Plus view in light mode with a print in progress, temperatures, progress bar, and one-tap controls">

### Light or dark

Both themes are designed by hand — down to every chart, axis, tooltip, and modal — and follow your Home Assistant appearance automatically.

<img src="docs/images/showcase/light-and-dark.webp" width="100%" alt="Analytics dashboard split diagonally between the light theme on the left and the dark theme on the right">

### Every spool, on a shelf

Drag a roll straight onto any AMS slot, external holder, or the Ender. The shelf handles everyday PLA/PETG right alongside engineering rolls (`PA6-CF`, `PC-CF`, `PETG-CF`, `PAHT-CF`, `ASA`, `ABS`, `TPU 95A HF`, support filaments), flags low stock and staple gaps, and prompts cleanly before moving a spool between printers.

<img src="docs/images/showcase/shelf.webp" width="100%" alt="Expanded spool shelf showing engineering materials including PA6-CF, PETG-CF, PC-CF, ABS, ASA, and TPU next to the realistic X2D and open AMS">

### Every print, remembered

Nothing to fill in. Every filament logs as **Brand Material - Name**, alongside cost, duration, build plate, nozzles, pauses, colorful multi-tags, and mid-print **AMS auto-refills** — with instant search, multi-filter pills, `.3mf` vault linking, and CSV/JSON export.

<img src="docs/images/showcase/log.webp" width="100%" alt="Print log showing 342 sample prints across both printers with thumbnails, color-coded tags, full Brand Material - Name filaments, Auto-Refill badges, weight, and cost">

### Inspect complex 3D prints — or check their heat history

Orbit dual-extruder engineering models with solid 3D beads (lifted cleanly for dark carbon-fiber filaments), scrub through any layer, or inspect temperature, fan, and humidity curves with staggered **AMS Auto-Refill** and **HMS** event markers.

<table>
<tr>
<td width="50%"><img src="docs/images/showcase/detail-impeller.webp" width="100%" alt="Interactive 3D view of a dual-material PA6-CF and Signal Orange centrifugal turbine impeller sliced at layer 84 of 116 revealing 11 curved blades"><br><b>Dual-material engineering previews</b><br><sub><b>PA6-CF + Signal Orange</b> turbine impeller sliced at <b>L84</b>, keeping dark carbon-fiber beads and curved blades crisp.</sub></td>
<td width="50%"><img src="docs/images/showcase/detail-gears.webp" width="100%" alt="Interactive 3D view of a dual-material planetary gear set with outer ring gear, 3 planet gears, and contrasting central sun gear"><br><b>Multi-gear assemblies &amp; pauses</b><br><sub>Outer ring, 3 planet gears, and contrasting sun gear with linked <b>AMS Auto-Refill</b> and pause history.</sub></td>
</tr>
</table>

<img src="docs/images/showcase/detail-curves.webp" width="100%" alt="Single-print telemetry curves showing nozzle, bed, and chamber temperatures with staggered AMS Auto-Refill and HMS event markers">

<sub>Four-lane staggered event pills keep closely-spaced AMS auto-refills and HMS alerts readable right on top of the heat curves.</sub>

### Crisp custom controls & tooltips

No generic browser `<select>` menus or plain native hover popups — every dropdown and tooltip matches the industrial UI in both light and dark modes.

<table>
<tr>
<td width="50%"><img src="docs/images/showcase/custom-dropdown.webp" width="100%" alt="Print Log with the custom color-coded tag dropdown open showing Engineering, Functional, Workshop, Prototype, Household, and Gift"><br><b>Color-coded custom dropdowns</b><br><sub>Switch tags, printers, plates, nozzles, and sort modes with clean keyboard-friendly menus and swatch dots.</sub></td>
<td width="50%"><img src="docs/images/showcase/custom-tooltip.webp" width="100%" alt="Spool Shelf with rich custom hover tooltip over a PA6-CF spool showing remaining weight, price, K-values, Last Print, and recommended temps"><br><b>Rich spool &amp; row tooltips</b><br><sub>Hover any roll to see remaining weight, cost/g, spent so far, K-values, recommended temps, and last print result.</sub></td>
</tr>
</table>

### Right where you expect it

<table>
<tr>
<td width="50%"><img src="docs/images/showcase/hardware.webp" width="100%" alt="Inventory Hardware tab listing build plates and nozzles for both printers with usage counts and maintenance actions"><br><b>Build plates &amp; nozzles</b><br><sub>Track every plate and nozzle under <b>Inventory → Hardware</b>, log washes/cold pulls, warn on active-print swaps, and flag slicer mismatches.</sub></td>
<td width="50%"><img src="docs/images/showcase/queue.webp" width="100%" alt="Print queue with engineering jobs, priorities, nozzle sizes, and loaded spool checks"><br><b>A queue that checks what's loaded</b><br><sub>Prioritize upcoming X2D and Ender prints and spot right away whether the needed spool and nozzle are already installed.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/showcase/breakdown.webp" width="100%" alt="Breakdown dashboard showing filament usage, 11-material share including engineering CF rolls, nozzle wear, build plate reliability, and color mix waffle"><br><b>Where filament, wear &amp; money go</b><br><sub>See cost, waste, color mix, material reliability, lifetime nozzle wear, and build plate success rates across both printers.</sub></td>
<td width="50%"><img src="docs/images/showcase/schedule.webp" width="100%" alt="Schedule timeline plotting prints across days and hours for both printers"><br><b>Every print on a timeline</b><br><sub>Spot overnight jobs, printer utilization, and multi-day streaks at a glance.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/showcase/telemetry.webp" width="100%" alt="Telemetry Explorer showing dual-printer temperatures, targets, fans, and AMS humidity"><br><b>Dual-printer environment &amp; thermals</b><br><sub>Live curves and long-term hourly stats for both printers, with AMS humidity and fan speeds synced together.</sub></td>
<td width="50%"><img src="docs/images/showcase/system.webp" width="100%" alt="System health dashboard with backup status, DB schema v12 readiness, automations, and Raspberry Pi metrics"><br><b>Health, backups &amp; toggles in one place</b><br><sub>Live Pi and Klipper metrics, DB readiness, nightly backup verification, automations, and per-device visual toggles.</sub></td>
</tr>
</table>

### In your pocket

The whole dashboard works on your phone through the free Home Assistant app — live realistic printer stage, camera & 3D modal, full 3D viewer, and analytics.

<img src="docs/images/showcase/phones.webp" width="100%" alt="Four phones showing the realistic X2D printer view, live chamber camera modal, interactive 3D viewer, and light-mode analytics">

### And also

- **Discord alerts** when a print pauses, fails, hits an HMS code, detects a nozzle mismatch, or a spool runs low
- **Paused runout swaps:** swap empty spools while paused on either printer and automatically split filament weight and cost across both rolls in the log
- **A `.3mf` library** with optional Syncthing sync linking editable project files directly to finished prints
- **Automatic nightly backups**, on the Pi or encrypted to Google Drive ([setup & recovery](docs/BACKUPS.md))
- **Private & hybrid-safe:** runs in your house while Bambu Handy keeps working as normal

<sub>Screens show sample data generated by <code>dev/showcase/demo_data.py</code> (328 prints, 20 filaments, 11 hardware items). The sample chamber camera frame is illustrative.</sub>

## Thermal spool labels *(optional)*

Keep your physical dryboxes and rack organized with crisp 203 DPI monochrome labels generated straight from Spoolman — ready for **Niimbot D11 / D110 (`40×12 mm`)** and **B1 / B21 (`48×30 mm`)**, with an offline Web Bluetooth batch printer built in.

<table>
<tr>
<td width="50%"><img src="tools/niimbot-labels/images/hero.webp" width="100%" alt="Side-by-side preview of compact Niimbot D11/D110 and full-height B1/B21 thermal spool labels"><br><b>Native D11 &amp; B1 layouts</b><br><sub>Spool ID, material, name, and brand scaled cleanly from 1- to 3-digit IDs — plus editable Spoolman template sync.</sub></td>
<td width="50%"><img src="tools/niimbot-labels/images/batch-printer.webp" width="100%" alt="Niimbot Batch Printer offline Web Bluetooth web app showing live print log, progress bar, label cards, and From # range selector"><br><b>Offline Web Bluetooth batch printer</b><br><sub>Auto-detects your printer, waits for firmware ACKs so zero labels skip, and includes <b>From #</b> resume &amp; Abort.</sub></td>
</tr>
</table>

### [→ See the Niimbot spool labels guide](tools/niimbot-labels/README.md)

## Will it work with my printer?

| Setup | Status | Notes |
|---|---|---|
| Bambu Lab X2D + AMS 2 Pro | **Built on this** | Full realistic + vector artwork, dual-nozzle fields, right external spool, live 3D chamber & camera |
| Other Bambu models | Untested | Logging and alerts read standard `ha-bambulab` entities; artwork, dual nozzles & right external spool are X2D-specific |
| Ender 3 S1 Plus (Klipper/Moonraker) | **Built on this** | Realistic + vector sprites, 4-state power classifier, live controls & hardware tracking |
| Other Klipper printers | Should mostly work | Names and sprites still say Ender 3 S1 Plus |
| Ender on stock Marlin | Not supported | Requires Klipper and Moonraker |

This started as one person's home setup, so you may need a little tuning for other models.

## Set it up

<img align="right" src="docs/images/showcase/pi-cutaway.webp" width="42%" alt="A Raspberry Pi in a matte black and brushed aluminum enclosure cutaway">

You need a Raspberry Pi 4 or 5 (4 GB), a 64 GB SD card, a free GitHub account, and an evening. An Ender must already be running Klipper.

### [→ Follow the illustrated setup guide](docs/SETUP.md)

No Linux experience needed: every command is ready to copy. An automated CI job follows the main steps on a clean Linux machine for **Bambu-only**, **Ender-only**, and **both**.

<br clear="right">

## How it fits together

Built on [Home Assistant](https://www.home-assistant.io/) and [Spoolman](https://github.com/Donkie/Spoolman), both free and open source.

```mermaid
flowchart LR
    B["Bambu Lab printer"] --> HA
    E["Ender with Klipper"] --> HA
    subgraph Pi["Raspberry Pi"]
        HA["Home Assistant<br/>dashboard & alerts"]
        V["Project Vault<br/>print log, hardware & .3mf"]
        S["Spoolman<br/>filament inventory"]
        HA <--> V
        HA <--> S
    end
    Pi --> P["Your phone or computer"]
    S -. "optional CLI" .-> L["Niimbot labels<br/>D11 · D110 · B1 · B21"]
```

## Everyday use

| Task | Command |
|---|---|
| Check that everything is healthy | `./verify-stack.sh` |
| Change printers, addresses or units | See [Changing things later](docs/SETUP.md#changing-things-later) |
| Deploy your latest changes | `./deploy.sh master` |
| Preview a branch without touching live | `./deploy.sh my-branch --dev` |
| Roll back | `./deploy.sh deploy-<date>` (see `git tag`) |
| Back up now | `./backup-3dprints.sh` |
| Generate spool labels | `python3 tools/niimbot-labels/print_spool_labels.py --size b1` |

`deploy.sh` refuses to run while a print is active. See [docs/BACKUPS.md](docs/BACKUPS.md) for off-site copies and recovery.

## Security & privacy

Built for a trusted home network. **Don't forward any of these ports to the internet.** For access away from home, use a VPN such as [Tailscale](https://tailscale.com/).

- **Authenticated private feeds:** print history, queue, system health, and hardware inventory are served through Project Vault (`:8124`) using your Home Assistant token — stored outside `ha-config/www/` under `files/state/`.
- **Spoolman & SpoolmanSync have no login:** anyone on your LAN can open them.
- **Unauthenticated static files:** Home Assistant still serves assets and snapshots inside `ha-config/www/` without a login — never place secrets there.
- **Syncthing (optional):** has no password until you set one at `:8384`.
- **Secrets stay local:** `.env` holds your Home Assistant token and is included in config backups, so enable encryption before uploading off-site.

## Services

| Service | Port | Used for |
|---|---|---|
| Home Assistant | 8123 | Dashboard, printer connections, automations |
| Project Vault (`vault/`) | 8124 | Print log, queue, hardware inventory & `.3mf` library API |
| Spoolman | 7912 | Filament inventory |
| SpoolmanSync | 3000 | AMS tray sync (Bambu only) |
| Syncthing | 8384 | Shared `.3mf` folder (optional) |

<details>
<summary><b>Project layout &amp; development</b></summary>

```text
bambu-ender-print-hub/
├── assets/
│   └── icon.svg                    # Project icon
├── ha-config/
│   ├── dashboard-3d-printing.json  # 7-tab Lovelace dashboard (Printer..System)
│   ├── prints_schema.py            # SQLite v12 schema (prints, spools, pauses, events, hardware)
│   ├── log_print.py / log_ender_print.py
│   ├── stack_stats.py              # Writes private print_timeline.json & harvests timelapses
│   ├── themes/bambu_dark.yaml      # Hand-tuned light & dark industrial theme
│   └── www/
│       ├── bambu-3d-viewer.js      # Browser-GPU Three.js G-code & .3mf viewer
│       ├── vendor/three/           # Self-hosted Three.js r170 + fflate
│       └── bambu-hub/              # Modular ES cards, core helpers, modals & assets (.webp + .svg)
├── vault/
│   ├── server.py                   # Authenticated stdlib API server (:8124)
│   ├── hardware_store.py           # Build plate & nozzle inventory backend
│   ├── queue_store.py / feeds.py / spool_events.py
├── tools/
│   └── niimbot-labels/             # D11/D110 & B1/B21 label generator + Web Bluetooth batch printer
├── dev/
│   ├── make_art.py                 # Generates vector SVG fallback printer drawings
│   ├── harness.html / fixtures.js  # Offline UI preview harness
│   └── showcase/                   # Demo data seeder, Playwright capture & Pillow framing scripts
├── tests/                          # Python, JS unit, Playwright UI & clean-install tests
├── setup.py / deploy.sh / verify-stack.sh / backup-3dprints.sh
└── docs/                           # SETUP.md, BACKUPS.md & framed showcase images
```

```bash
pip install -r requirements-dev.txt
make check    # lint and unit tests, no printer needed
make dev      # offline dashboard at http://127.0.0.1:8765/dev/harness.html
```

To refresh the README images, run the **README screenshots** GitHub Action (`showcase.yml`), download its `showcase` artifact, and run `python3 dev/showcase/frame.py <dir>`. Add `?printers=ender` or `?printers=bambu` to preview a single-printer install. Technical notes live in [AGENTS.md](AGENTS.md).

</details>

## License

[MIT](LICENSE). Three.js and fflate in `ha-config/www/vendor/` are MIT, and `niimbluelib.min.js` in `tools/niimbot-labels/` is MIT, under their own copyrights.

Not affiliated with Bambu Lab, Creality, Niimbot, or Home Assistant. Product names and trademarks belong to their owners. Vector SVG fallback drawings are original art generated by `dev/make_art.py`; realistic WebP printer renders are visual references for the dashboard UI.
