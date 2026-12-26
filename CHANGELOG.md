# Changelog

## [Unreleased] - 2026-12-26

### Fixed
- **Hexagonal Tank & Water (`WaterTwinScene.tsx`):** Unified `HEX_RADIUS`, `WATER_RADIUS`, and `HEX_ROTATION_Y` across the 6-sided glass tank, top clamping collar, inner water volume, and meniscus ring; removed legacy square rim bars and corner posts.
- **Grounded PCBs (`WaterTwinScene.tsx`):** Derived `PCB_REST_Y = BASEPLATE_TOP_Y + 0.22` (`-0.78`) so `AmplifierPcb` and `Esp32Module` sit flush above the anodized aluminum baseplate.
- **Callouts & Horizon Seam (`WaterTwinScene.tsx`):** Removed `distanceFactor` from `HotspotBadge`, separated `Amplifier PCB (0–3.3V)` (`[-0.18, 0.68, -0.34]`) and `ESP32 MCU (Wi-Fi)` (`[0.24, 0.68, 0.34]`) anchors, matched `#05080F` fog, and replaced the 28×28 ground plane with a circular `circleGeometry` disc (`args={[14, 48]}`).
- **Telemetry & HUD (`App.tsx`, `telemetry.ts`):** Added shared `PIN_CONTRACT`, `clampRailVoltage`, and `isRailClipped` (`0–3.3V`), aligned `V3 · Amp` with `activeChannel.amplifiedV`, converted `V4` to read-only `Relay FB: ON (1) / OFF (0)`, and fitted the 5 Hardware Inspector tabs into a single `grid-cols-5` row.

### Verified
- `node --test tests/v0v4-contract.test.mjs`: 8/8 passed.
- `npm run lint` (`oxlint`): 0 errors (11 non-blocking warnings).
- `npm run build` (`tsc -b && vite build`): passed with 0 warnings.

### Notes
- Live `BLYNK` and `WS-MQTT` streaming require physical `ESP32-WROOM-32` hardware + valid Blynk token or local bridge; simulation and Drift Sandbox modes run standalone.
