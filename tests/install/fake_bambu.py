#!/usr/bin/env python3
"""Keep a believable idle Bambu X2D in Home Assistant's state machine (install test only)."""
import json
import sys
import time
import urllib.request

base, token_file, prefix = sys.argv[1:4]
F = {"unit_of_measurement": "°F", "device_class": "temperature"}
PCT = {"unit_of_measurement": "%"}


def tray(name, color, filament_type):
    return ("Loaded", {"name": name, "color": color + "FF", "type": filament_type, "empty": False, "active": False})


STATES = {
    "sensor.{p}_print_status": ("idle", {}),
    "sensor.{p}_current_stage": ("idle", {}),
    "sensor.{p}_task_name": ("Benchy", {}),
    "sensor.{p}_print_progress": ("0", PCT),
    "sensor.{p}_current_layer": ("0", {}),
    "sensor.{p}_total_layer_count": ("0", {}),
    "sensor.{p}_print_type": ("idle", {}),
    "sensor.{p}_gcode_filename": ("", {}),
    "sensor.{p}_left_nozzle_temperature": ("77", F),
    "sensor.{p}_right_nozzle_temperature": ("77", F),
    "sensor.{p}_bed_temperature": ("75", F),
    "sensor.{p}_chamber_temperature": ("76", F),
    "sensor.{p}_ams_1_temperature": ("75", F),
    "sensor.{p}_ams_1_humidity": ("22", PCT),
    "sensor.{p}_left_nozzle_size": ("0.4", {}),
    "sensor.{p}_right_nozzle_size": ("0.4", {}),
    "sensor.{p}_mqtt_connection_mode": ("local", {}),
    "sensor.{p}_ams_1_tray_1": tray("Bambu PLA Matte", "#334155", "PLA"),
    "sensor.{p}_ams_1_tray_2": tray("Generic PLA", "#F97316", "PLA"),
    "sensor.{p}_ams_1_tray_3": tray("Bambu PLA Basic", "#E2E8F0", "PLA"),
    "sensor.{p}_ams_1_tray_4": tray("Generic PETG", "#14B8A6", "PETG"),
    "sensor.{p}_externalspool2_external_spool": tray("Generic PETG", "#2563EB", "PETG"),
    "binary_sensor.{p}_online": ("on", {}),
    "binary_sensor.{p}_developer_lan_mode": ("off", {}),
    "binary_sensor.{p}_door": ("off", {}),
    "binary_sensor.{p}_print_error": ("off", {}),
    "binary_sensor.{p}_hms_errors": ("off", {"Count": 0}),
    "light.{p}_chamber_light": ("off", {}),
    "switch.{p}_camera": ("off", {}),
}

while True:
    token = open(token_file, encoding="utf-8").read().strip()
    for eid, (state, attrs) in STATES.items():
        eid = eid.format(p=prefix)
        name = eid.split(".", 1)[1].replace(prefix, prefix.upper()).replace("_", " ")
        body = json.dumps({"state": state, "attributes": {**attrs, "friendly_name": name}}).encode()
        req = urllib.request.Request(f"{base}/api/states/{eid}", data=body, method="POST",
                                     headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
        try:
            urllib.request.urlopen(req, timeout=5).close()
        except OSError as exc:  # Home Assistant restarting
            print(exc, flush=True)
            break
    time.sleep(4)
