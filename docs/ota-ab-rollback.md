# Safe OTA A/B Rollback Runbook (ESP32-WROOM-32)

## Partition Layout
Use dual OTA partitions (`ota_0`, `ota_1`) plus `otadata` in `partitions.csv` so a failed boot automatically reverts to the last known-good slot:

- `otadata` (8 KB)
- `ota_0` (1.5 MB) — Active slot A
- `ota_1` (1.5 MB) — Staging slot B

## Pre-Flight Checks
1. Verify `V0–V4` telemetry contract against `tests/v0v4-contract.test.mjs`.
2. Confirm `device_ts`, `seq`, and `rssi` metadata are present in the staging firmware.
3. Ensure pump relay (`GPIO26` / `V4`) defaults to safe state (`0` / OFF) during bootloader handoff.

## Rollout & Automatic Rollback
1. Flash staging image to inactive slot (`ota_1`) and set `esp_ota_set_boot_partition()`.
2. Reboot into `ota_1` with ESP-IDF / Arduino `esp_ota_mark_app_valid_cancel_rollback()` **deferred** until:
   - Wi-Fi connects (`rssi > -85 dBm`), AND
   - At least 3 consecutive `V0–V4` packets are acknowledged by Blynk or the WS-MQTT bridge.
3. If the watchdog timer (WDT) resets before validation, the bootloader automatically rolls back to `ota_0`.

## Manual Rollback
If post-boot telemetry shows amplifier clipping (`V3 <= 0.05V` or `>= 3.25V`) or `STALE LINK`:
- Trigger `esp_ota_mark_app_invalid_rollback_and_reboot()` via serial/OTA command, or
- Switch the dashboard transport toggle to `BLYNK` fallback while `ota_0` is restored.
