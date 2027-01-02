# Setup guide

From a blank SD card to a working dashboard. You don't need Linux experience: every command is here to copy and paste.

**Plan on an evening.** Most of it is waiting for downloads. Following along on a computer, with the printer switched on, works best.

| Step | Bambu | Ender |
|---|:---:|:---:|
| [Before you start](#before-you-start) | ✓ | ✓ |
| [1. Set up the Raspberry Pi](#1-set-up-the-raspberry-pi) | ✓ | ✓ |
| [2. Make your own private copy](#2-make-your-own-private-copy) | ✓ | ✓ |
| [3. Start everything](#3-start-everything) | ✓ | ✓ |
| [4. Create your Home Assistant account](#4-create-your-home-assistant-account) | ✓ | ✓ |
| [5a. Connect the Bambu](#5a-connect-the-bambu) | ✓ | |
| [5b. Connect the Ender](#5b-connect-the-ender) | | ✓ |
| [6. Turn on the dashboard](#6-turn-on-the-dashboard) | ✓ | ✓ |
| [7. Turn on backups](#7-turn-on-backups) | ✓ | ✓ |
| [8. Add your filament](#8-add-your-filament) | ✓ | ✓ |

Stuck? See [Troubleshooting](#troubleshooting).

---

## Before you start

**Hardware**

- Raspberry Pi 4 or 5 with at least 4 GB of memory, and its official power supply
- microSD card, 64 GB or larger
- The Pi, your computer and your printers all on the same home network

**Accounts**

- A free [GitHub](https://github.com/signup) account
- For a Bambu: your Bambu Lab login

**For an Ender: Klipper first.** The dashboard talks to Klipper through a program called Moonraker, so your Ender must already be running both. You're ready if you can open **Mainsail** or **Fluidd** in a browser and control the printer from there. If not, set that up first with [MainsailOS](https://docs-os.mainsail.xyz/) on a second small Pi (a Zero 2 W is enough). It means reflashing the printer's firmware, so do it on a separate day.

**Write these down as you go.** In the commands below, replace the example with your own.

| What | Example | Where to find it |
|---|---|---|
| Pi address | `192.168.1.10` | Step 1 |
| Ender address | `192.168.1.20` | The address you open Mainsail or Fluidd with |

> [!TIP]
> Reserve a fixed address for the Pi (and the Ender) in your router's settings, usually called "DHCP reservation". If the address changes later, the dashboard stops finding things.

---

## 1. Set up the Raspberry Pi

1. On your computer, install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) and insert the SD card.
2. Choose your Pi model, then **Raspberry Pi OS (other) → Raspberry Pi OS Lite (64-bit)**, then the SD card.
3. When it offers to customize the settings, set:
   - **Hostname:** `print-pi`
   - **Username and password:** your choice. Write them down.
   - **Wi-Fi:** your network name and password (skip this if you're using a cable)
   - **SSH:** on, with password login
4. Write the card, put it in the Pi, and plug it in. Give it about three minutes.
5. Open **Terminal** (Mac) or **PowerShell** (Windows) on your computer and connect, using the username you chose:

   ```bash
   ssh yourname@print-pi.local
   ```

   Type `yes` if it asks about authenticity, then your password. Nothing appears while you type a password; that's normal.

   *Can't find it?* Look up the Pi's address in your router's device list and use `ssh yourname@192.168.1.10`.

**From here on, every command is typed in this window.** Install what's needed:

```bash
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y git gh curl python3
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
sudo reboot
```

The Pi restarts and disconnects you. Wait a minute, connect again with the same `ssh` command, then find your Pi's address:

```bash
hostname -I
```

The first number, such as `192.168.1.10`, is your **Pi address**.

---

## 2. Make your own private copy

Your copy will hold your printer's serial number and home addresses, so it needs to be **private**.

Sign the Pi in to GitHub:

```bash
gh auth login
```

Choose **GitHub.com → HTTPS → Yes → Login with a web browser**. It shows a one-time code: open <https://github.com/login/device> on your computer and type it in.

Tell Git who you are. This only labels your changes:

```bash
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
```

Create your private copy and download it. The folder must be called `3dprint-stack`:

```bash
gh repo create my-print-hub --private --template JLeshnick/bambu-ender-print-hub
gh repo clone my-print-hub ~/3dprint-stack
cd ~/3dprint-stack
```

If the second command says the repository is empty, wait ten seconds, run `rm -rf ~/3dprint-stack`, and try it again.

---

## 3. Start everything

```bash
python3 setup.py
```

Answer the questions. Press Enter to accept the suggestion in `[brackets]`.

| Question | What to enter |
|---|---|
| Which printers? | `bambu`, `ender` or `both` |
| Bambu entity prefix | Press Enter. You'll fill this in at step 6 |
| Moonraker address | Your Ender's address plus `:7125`, such as `http://192.168.1.20:7125` |
| Mainsail/Fluidd address | Press Enter if the suggestion looks right |
| Home Assistant address | Your Pi's address plus `:8123`, such as `http://192.168.1.10:8123` |
| Time zone | Such as `America/New_York` or `Europe/London` |
| Temperature unit | `F` or `C`, whichever Home Assistant will use |
| Run Syncthing? | `n`, unless you want a `.3mf` folder shared with your computer |

Then start it:

```bash
python3 ops/migrate_db.py
docker compose up -d
```

The first start has a lot to download and can take 10 minutes or more on a Pi.

---

## 4. Create your Home Assistant account

On your computer, open your Pi's address with `:8123` on the end, such as `http://192.168.1.10:8123`. If it doesn't load yet, wait two minutes and refresh.

<img src="images/01-welcome.webp" width="420" alt="Home Assistant welcome screen with the Create my smart home button highlighted">

1. Click **Create my smart home** and make an account. This stays on your Pi.
2. Set your location and country. The country also sets °F or °C, so check that it matches what you chose in step 3.
3. Click through to **Finish**.

---

## 5a. Connect the Bambu

*Only have an Ender? Skip to [5b](#5b-connect-the-ender).*

**On the printer,** two settings are worth turning on if your model has them:

- **LAN Only Liveview**, so the dashboard can show the camera and save a photo of each finished print
- **Store sent files on external storage**, with a USB drive or SD card inserted, for cover images and filament weights

Leave **LAN Only Mode** itself **off**, or the Bambu Handy app will stop working.

**In Home Assistant:**

1. Open **Settings → Marketplace**.

   <img src="images/02-settings-marketplace.webp" width="640" alt="Home Assistant settings page with Marketplace highlighted">

2. The first time only, tick **I understand the risks and agree**, then **Continue**.

   <img src="images/03-marketplace-agree.webp" width="380" alt="Marketplace warning with the checkbox and Continue button highlighted">

3. Search for **Bambu Lab** and open the first result.

   <img src="images/04-search-bambu.webp" width="640" alt="Marketplace search results with Bambu Lab highlighted">

4. Click **Install**, then **Install** again.

   <img src="images/05-install.webp" width="600" alt="Bambu Lab page with the Install button highlighted">

5. A setup window opens by itself. Keep **Bambu Lab cloud** selected and click **Next**.

   <img src="images/06-bambu-wizard.webp" width="400" alt="Bambu Lab setup window with Bambu Lab cloud selected">

6. Sign in with your Bambu account and pick your printer. If it asks for the printer's IP address, enter it; you'll find it in the printer's network settings.

> [!NOTE]
> If you use Google, Apple or Facebook to sign in to Bambu, enter that email address, leave the password blank, and use the code Bambu emails you.

If the setup window doesn't open, go to **Settings → Devices & services → Add integration** and search for **Bambu Lab**.

---

## 5b. Connect the Ender

*Only have a Bambu? Skip to [step 6](#6-turn-on-the-dashboard).*

1. In Home Assistant, open **Settings → Marketplace**. The first time only, tick **I understand the risks and agree**, then **Continue**.
2. Search for **Moonraker**, open it, then click **Install** and **Install** again.
3. In the window that opens, enter your Ender's address in **Host**, without `http://` or a port number.
4. Scroll down and set **Printer's Name** to exactly **`Ender S1 Plus`**, whatever model you have. The dashboard looks for that name.
5. Click **Submit**, then **Skip and finish**.

| Host: your Ender's address | Name: exactly `Ender S1 Plus` |
|---|---|
| <img src="images/07-moonraker-host.webp" width="360" alt="Moonraker setup window with the Host field highlighted"> | <img src="images/08-moonraker-name.webp" width="360" alt="Moonraker setup window with the printer name field highlighted"> |

**Let the dashboard control the Ender.** In Mainsail or Fluidd, open `moonraker.conf` and add these lines, using **your Pi's address** in both places. If there's already an `[authorization]` section, add the `cors_domains` lines to it instead of making a second one.

```ini
[authorization]
cors_domains:
    http://192.168.1.10:8123

[spoolman]
server: http://192.168.1.10:7912
```

Save and restart Moonraker.

---

## 6. Turn on the dashboard

**Create an access token.** This lets the dashboard's background programs talk to Home Assistant.

1. Click your name at the bottom left, open the **Security** tab, scroll to the bottom, and click **Create token**.

   <img src="images/09-token-page.webp" width="640" alt="Security page with the Create token button highlighted">

2. Name it `print-hub` and click **Create token**. Copy the long code it shows. **You only see it once.**

3. Back in the Pi window, open the settings file:

   ```bash
   nano ~/3dprint-stack/.env
   ```

   Find the line `HA_TOKEN=` and paste the code straight after the `=`. Save with **Ctrl+O**, **Enter**, then **Ctrl+X**.

> [!IMPORTANT]
> Treat this code like a password. The `.env` file stays on your Pi and is never uploaded to GitHub.

**Bambu only: tell it which printer is yours.** In Home Assistant, open **Settings → Tools → States**. Type `print_status` under **Filter entities** and copy the name that appears.

<img src="images/11-find-prefix.webp" width="600" alt="States page filtered by print_status with the matching entity highlighted">

Run setup again and paste that name when it asks for the **Bambu entity prefix**. Press Enter for everything else:

```bash
cd ~/3dprint-stack
python3 setup.py
```

**Everyone: save your settings and switch it on.** Run these one at a time:

```bash
cd ~/3dprint-stack
docker compose up -d
```

Wait two minutes for Home Assistant to restart, then:

```bash
python3 ops/bootstrap_ha.py
git add -A
git commit -m "Configure my printers"
git push
./deploy.sh master
```

It finishes with a list of checks and `verify=PASS`. Refresh Home Assistant and click **3D Printing** on the left:

<img src="images/12-dashboard.webp" width="700" alt="The finished dashboard inside Home Assistant, with 3D Printing highlighted in the sidebar">

A yellow "No backup yet" bar and "mismatches" on the AMS are normal at this point. Steps 7 and 8 clear them.

---

## 7. Turn on backups

SD cards do fail. This saves your print history every night.

1. In Home Assistant, open **Settings → System → Backups** and turn on automatic daily backups. **Download the emergency kit** and keep it somewhere other than the Pi. Without it, those backups can't be opened.
2. On the Pi, make a first backup and turn on the schedule:

   ```bash
   cd ~/3dprint-stack
   ./backup-3dprints.sh
   crontab ops/crontab.txt
   ```

   The last line replaces any scheduled jobs you already have. On a new Pi there aren't any.

The warning changes to "HA backup stale" until Home Assistant has made its first backup and the next nightly backup has run.

To keep a copy off the Pi as well, such as on Google Drive, see [Backups and recovery](BACKUPS.md).

---

## 8. Add your filament

**Everyone: list your spools.** Open Spoolman at your Pi's address plus `:7912`, such as `http://192.168.1.10:7912`. Click **Add spools** and search. It already knows thousands of common filaments. Add the price if you want to see what each print costs.

<img src="images/13-spoolman-add.webp" width="460" alt="Spoolman's Add spools window">

**Ender:** on the dashboard's **Printer** tab, open the **Spool Shelf** and drag the loaded spool onto the printer.

**Bambu:** link the AMS to your spools once.

1. Open SpoolmanSync at your Pi's address plus `:3000`, and go to **Settings**.
2. **Home Assistant URL:** your Home Assistant address, such as `http://192.168.1.10:8123`. Click **Connect with Home Assistant** and sign in.
3. **Spoolman URL:** exactly `http://spoolman:8000`. Click **Connect**.

   <img src="images/14-spoolmansync.webp" width="460" alt="SpoolmanSync settings with Home Assistant and Spoolman both connected">

4. If your printer isn't listed on its **Dashboard** page, use **Settings → Add Printer**.
5. On the **Dashboard** page, click each AMS tray and choose the spool that's in it.

You can skip its **Automations** page. Usage tracking works without it.

**That's it.** Start a print, and it appears in the **Print Log** when it finishes.

---

## Optional extras

- **Live 3D Chamber & Artwork Style:** open the **System** tab to toggle **Live 3D Chamber** (`3D PART` vs. `BENCHY`) and **Artwork Style** (`REALISTIC` WebP vs. `VECTOR SVG`). Both are saved per device.
- **Track build plates & nozzles:** open the **Inventory** tab and switch to **Hardware** to log plates, nozzles, washes, cold pulls, and slicer mismatch checks.
- **Print thermal spool labels:** see [`tools/niimbot-labels/README.md`](../tools/niimbot-labels/README.md) to generate D11/D110 or B1/B21 labels straight from Spoolman and batch-print offline over Web Bluetooth.
- **On your phone:** install the Home Assistant app and enter the same address. It works while you're on your home Wi-Fi.
- **Away from home:** use [Tailscale](https://tailscale.com/), a free private VPN. Don't open ports on your router.
- **The dark look in the README pictures:** click your name at the bottom left and choose the **Bambu Studio Dark** theme.
- **Discord alerts** for pauses, errors and low filament: in Discord, open a channel's **Settings → Integrations → Webhooks**, create one and copy its URL. Paste it after `DISCORD_WEBHOOK_URL=` in `.env`, then run `docker compose up -d`.

## Changing things later

After changing printers, addresses or units:

```bash
cd ~/3dprint-stack
python3 setup.py
docker compose up -d
git add -A && git commit -m "Update settings" && git push
./deploy.sh master
```

## Troubleshooting

Start here. It checks everything and marks problems with `[FAIL]`:

```bash
cd ~/3dprint-stack && ./verify-stack.sh
```

| Problem | Try this |
|---|---|
| `permission denied` from Docker | You need to log out and back in after installing Docker. Run `sudo reboot` |
| Home Assistant page won't load | Give it a few minutes on first start. Then run `docker compose ps` and `docker compose logs --tail 50 homeassistant` |
| `Home Assistant rejected HA_TOKEN` | The code in `.env` is incomplete or has a space. Create a new token, paste it again, and run `docker compose up -d` |
| `Working tree has uncommitted changes` | Run `git add -A && git commit -m "Update settings" && git push`, then deploy again |
| `printer is not confirmed idle` | A print is running, the printer is off, or the Bambu prefix is wrong. Check the prefix in step 6 |
| `git push` asks for a password | Run `gh auth setup-git` and try again |
| No **3D Printing** in the sidebar | Run `python3 ops/bootstrap_ha.py`, then `./deploy.sh master`, and refresh with **Ctrl+Shift+R** |
| Ender shows **Pi Offline** | Check the name in step 5b. In **Settings → Tools → States**, search for `ender_s1_plus`. If nothing appears, remove the Moonraker integration and add it again with the exact name |
| Ender shows up, but its buttons do nothing | Check `cors_domains` in step 5b. It must match the address in your browser exactly |
| Bambu shows **Offline** | Check it's on and works in Bambu Handy, then check the prefix in step 6 |
| Temperature check fails in `verify-stack.sh` | Home Assistant and `setup.py` are using different units. Change one to match |
| A page works by address but not by name | Use the number address everywhere. Spoolman rejects names it doesn't recognize |

Still stuck? [Open an issue](https://github.com/JLeshnick/bambu-ender-print-hub/issues) and include the output of `./verify-stack.sh`. **Remove your printer's serial number first.** It's the part after `x2d_` or similar.
