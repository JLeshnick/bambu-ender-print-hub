#!/usr/bin/env python3
"""Print a tiny file on the virtual Klipper printer and check it reaches the print log (install test only)."""
import sqlite3
import sys
import time
import urllib.request

moonraker, db = sys.argv[1:3]
NAME = "calibration_square.gcode"
moves = "\n".join(f"G1 X{60 + 40 * (i % 2)} Y{60 + 40 * (i // 2 % 2)} E1 F1800" for i in range(120))
gcode = f"; filament used [g] = 1.20\nM140 S50\nM109 S200\nG28\nG90\nM83\nG1 Z0.3 F600\n{moves}\nM104 S0\nM140 S0\n"


def post(path, data=b"", ctype="application/x-www-form-urlencoded"):
    req = urllib.request.Request(moonraker + path, data=data, method="POST", headers={"Content-Type": ctype})
    urllib.request.urlopen(req, timeout=90).close()


b = "x-install-test"
body = (f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="{NAME}"\r\n'
        f"Content-Type: application/octet-stream\r\n\r\n{gcode}\r\n--{b}--\r\n").encode()
post("/server/files/upload", body, f"multipart/form-data; boundary={b}")
post(f"/printer/print/start?filename={NAME}")
for _ in range(100):
    time.sleep(5)
    con = sqlite3.connect(db)
    rows = con.execute("SELECT id, print_name, status, printer_id FROM prints").fetchall()
    con.close()
    if rows:
        print("Logged:", rows)
        sys.exit(0 if rows[0][2] == "Success" and rows[0][3] == "ender_s1_plus" else 1)
with urllib.request.urlopen(moonraker + "/printer/objects/query?print_stats&webhooks", timeout=10) as resp:
    print(resp.read().decode())
sys.exit("The print never reached the print log")
