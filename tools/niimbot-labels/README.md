<div align="center">

# Niimbot Spool Labels

**Crisp, at-a-glance thermal labels straight from Spoolman.**<br>
Generate D11 / D110 and B1 / B21 layouts in one command and batch-print offline over Web Bluetooth.

![Niimbot D11 / D110](https://img.shields.io/badge/D11%20%2F%20D110-40%C3%9712%20mm-14533a?style=flat)
![Niimbot B1 / B21](https://img.shields.io/badge/B1%20%2F%20B21-48%C3%9730%20mm-2b3f7a?style=flat)
![Web Bluetooth](https://img.shields.io/badge/Web%20Bluetooth-100%25%20offline-0f1b33?style=flat)

<img src="images/hero.webp" width="100%" alt="Side-by-side preview of compact Niimbot D11/D110 labels (40x12 mm) and full-height Niimbot B1/B21 stock labels (48x30 mm)">

</div>

## Batch print, minus the pain

Open the standalone HTML app in Chrome or Edge, connect your printer, and print the whole rack with verified completion per label — no skipping, no CDN, no installs.

<img src="images/batch-printer.webp" width="100%" alt="Niimbot Batch Printer offline Web Bluetooth app showing live log, progress bar, label cards, From # selector, and Abort button">

- **Auto-detects your printer** (`D11`, `D110`, `B1`, `B21`), canvas size, print direction, and density range
- **Never skips labels** — waits for firmware completion before advancing and auto-unchecks finished rolls
- **`From #` range selector** to jump straight back in after a paper-out roll change
- **Clean Abort & Resume** — stops right after the current label with zero wasted queue

## Files

| File | Purpose |
|---|---|
| `sync_spoolman_designs.py` | Saves/updates both **`Niimbot T12×40 (12×40mm)`** and **`Niimbot B1 (48×30mm)`** inside Spoolman's `label_designs` setting in one command. |
| `print_spool_labels.py` | Pulls active spools from Spoolman and renders crisp 203 DPI monochrome PNGs + `_preview_sheet.png` into `~/Downloads/spool-labels/` (D11) or `~/Downloads/spool-labels-b1/` (B1). Keeps generated PNGs out of git. |
| `Niimbot-Batch-Printer.html` | Offline Chrome/Edge Web Bluetooth batch printer powered by local `niimbluelib`. |
| `niimbluelib.min.js` | Vendored UMD bundle of [`@mmote/niimbluelib`](https://github.com/MultiMote/niimbluelib) (~93 KB) so printing works 100% offline. |

## Quick Start

### 1. Save label templates into Spoolman (optional, one-time)
```bash
python3 tools/niimbot-labels/sync_spoolman_designs.py
# Or for a different Spoolman host:
python3 tools/niimbot-labels/sync_spoolman_designs.py --url http://your-spoolman:7912
```

This adds both editable templates inside Spoolman's **Print Labels** designer:
- **`Niimbot T12×40 (12×40mm)`** (`id: d-niimbot-t12x40-155`) — compact horizontal layout for D11 / D110 rolls.
- **`Niimbot B1 (48×30mm)`** (`id: d-niimbot-b1-48x30`) — full-height layout for B1 / B21 `50×30 mm` stock rolls (48 mm = B1's 384 px printhead width).

You can tweak text, fonts, or positions directly in Spoolman's visual designer anytime.

### 2. Generate label PNGs
Requires Python 3.9+ and `Pillow` (`pip install pillow`):

```bash
# D11 / D110 (40×12 mm, 320×96 px) -> ~/Downloads/spool-labels/
python3 tools/niimbot-labels/print_spool_labels.py

# B1 / B21 stock (48×30 mm, 384×240 px, full height) -> ~/Downloads/spool-labels-b1/
python3 tools/niimbot-labels/print_spool_labels.py --size b1

# Specific spools or filters (combine with --size d11 or --size b1)
python3 tools/niimbot-labels/print_spool_labels.py --spool 45,46,47
python3 tools/niimbot-labels/print_spool_labels.py --location "AMS 1"
python3 tools/niimbot-labels/print_spool_labels.py --material PLA
```

Override the Spoolman URL with `--url` or `SPOOLMAN_URL`. Override the output folder with `--out`.

### 3. Batch print over Web Bluetooth
1. Open **`tools/niimbot-labels/Niimbot-Batch-Printer.html`** in **Chrome or Edge** (Web Bluetooth is required).
2. Click **Connect Printer** and select your **D11**, **D110**, **B1**, or **B21** — the app auto-selects the matching label canvas, print direction, and density range.
3. Click **Load PNGs** (or drag & drop `spool-*.png` from `~/Downloads/spool-labels/` or `~/Downloads/spool-labels-b1/`; `_preview_sheet.png` is skipped automatically).
4. Optional: enter a spool number in **From #** and click **Select ≥** to resume right where a roll ran out.
5. Click **Print Selected**.
   - Each label is verified complete by the printer firmware before advancing and automatically unchecked once printed.
   - Click **Abort** anytime to stop cleanly after the current label; re-clicking **Print Selected** resumes with the remaining labels.

## Learned Niimbot Gotchas

- **Use `niimbluelib`, not hand-rolled BLE packets:** Newer D11 units report `model=D11, task=D110, dir=left, head=96px, proto=1`. Raw packets without `printClear()`, proper dimension byte width, or firmware ACK polling silently skip labels when feeding back-to-back.
- **B1 printhead limit is 384 px (48 mm):** Stock `50×30 mm` B1 labels should use `384×240 px` (`48×30 mm`) so nothing gets clipped.
- **`ImageEncoder.encodeCanvas(canvas, 0, printDir)`:** `pageColor` **`0`** is single-color (black-on-white thermal). Passing `1` selects double-color (black + red) and fails on D11/D110 with `Page color 1 is not supported by this print task`.
- **Pause heartbeat during printing:** Calling `client.stopHeartbeat()` before the batch loop and `client.startHeartbeat()` in `finally` prevents BLE contention between status polls and bitmap packets.
- **Native size beats scaling:** Always render tall B1 labels with `--size b1` rather than scaling skinny `320×96` D11 PNGs onto `384×240`, so there's no wasted top/bottom margin.
