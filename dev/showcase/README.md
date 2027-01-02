# Showcase Demo Data & Screenshot Pipeline

Everything that drives the README screenshots is reusable and lives in this folder:

| File | Purpose |
|---|---|
| `demo_config.json` | **Edit this first.** Spools (brands, engineering materials, colors, remaining weight, prices, loaded slots), build plates & nozzles, X2D & Ender print jobs, tags, queue items, random seed, and live print state. |
| `demo_data.py` | Loads `demo_config.json`, seeds Spoolman (including `last_used` timestamps matched to seeded history), seeds `prints.db` + hardware + events/pauses, and procedurally builds `.gcode.3mf` models & covers. |
| `sample-chamber-cam.jpg` | Sample chamber camera feed intercepted for `**/api/camera_proxy/**` during capture. |
| `capture.mjs` | Playwright capture script covering desktop + phone, light + dark, live 3D scrubbing, custom dropdowns, and tooltips. Supports `ONLY=<regex>` for partial recaptures. |
| `frame.py` | Wraps captured PNGs into laptop, phone, and rounded window frames under `docs/images/showcase/*.webp`. |
| `guide_images.py` | Crops and highlights `docs/images/*.webp` for `docs/SETUP.md` from the `install-shots-both` CI artifact. |

## Updating screenshots later

1. Tweak `dev/showcase/demo_config.json` (or replace `sample-chamber-cam.jpg`) and push your branch.
2. Run the **README screenshots** GitHub Action (`workflow_dispatch`):
   - Leave `only` blank to regenerate every image.
   - Or pass a regex like `custom-dropdown|custom-tooltip|live-3d` to recapture specific shots faster.
3. Download the `showcase` artifact and frame it locally:
   ```bash
   python3 dev/showcase/frame.py ~/Downloads/showcase
   ```
4. To update the `docs/SETUP.md` pictures after changing the UI or `tests/install/seed_spools.py`, download `install-shots-both` from **Full install test** and run:
   ```bash
   python3 dev/showcase/guide_images.py ~/Downloads/install-shots-both
   ```
