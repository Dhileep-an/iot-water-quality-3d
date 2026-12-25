# IoT Water Quality 3D Digital Twin

[![Live on Render](https://img.shields.io/badge/Live-Render-00F0FF?style=flat-square&logo=render&logoColor=white)](https://iot-water-quality-3d.onrender.com)
[![CI](https://github.com/Dhileep-an/iot-water-quality-3d/actions/workflows/ci.yml/badge.svg)](https://github.com/Dhileep-an/iot-water-quality-3d/actions/workflows/ci.yml)

Interactive **AETHER // OS** (`#05080F` / `#00F0FF` / `#38BDF8`) 3D digital twin for real-time water quality telemetry, analog signal conditioning, and offline-first diagnostics.

## Links
- **Live Demo**: https://iot-water-quality-3d.onrender.com
- **Repository**: https://github.com/Dhileep-an/iot-water-quality-3d

## Hardware Architecture
Strictly 3 submerged probes + analog front-end + ESP32-WROOM-32 + Blynk Cloud (no DO sensor, no alerting subsystem):
- **pH Glass Electrode (`V0`)**: High-impedance H+ ion membrane with TL072 follower & 1.65V mid-rail bias.
- **Optical Turbidity Fork (`V1`)**: 890nm IR emitter & phototransistor across a submerged optical gap.
- **Stainless-Steel Temp Probe (`V2`)**: Waterproof thermistor sheath for thermal telemetry and Nernstian pH compensation.
- **TL072 Amplifier PCB (`V3`)**: 3-channel 0–3.3V analog front-end with gain trimmers and anti-aliasing RC filtering.
- **ESP32-WROOM-32 MCU (`V4`)**: 12-bit SAR ADC (`0–4095`) + Wi-Fi Blynk bridge + `GPIO26` pump relay (`V4`).

## v2 Features Implemented
- **Telemetry & Transport**: `WS-MQTT` / `BLYNK` transport toggle with automatic fallback, `device_ts` / `seq` / `rssi` packet metadata, 10s `STALE LINK` guard, and an IndexedDB ring-buffer (2,000-record cap) with CSV export.
- **Signal-Chain & Calibration**: Persisted 2/3-point pH calibration with Nernstian temperature compensation, op-amp rail clipping (`<=0.05V` / `>=3.25V`) & 12-bit ADC saturation flags, median-trimmed moving average filter, and 5s pump dwell guardrail.
- **3D Digital Twin & Sandbox**: Bespoke procedural hardware (`LatheGeometry` pH electrode, guard-cage turbidity fork, stainless temp probe, `TL072` PCB & `ESP32-WROOM-32`), physical acrylic tank with volumetric caustics, `ContactShadows`, optical lab bench backdrop, decoupled `liveStateRef` `useFrame` loop, and `Drift Sandbox` mode.
- **Offline-First Diagnostics**: Deterministic range/drift/clipping/RSSI flags with local Ollama fallback (`phi4-dev` → `phi4-mini` + `nomic-embed-text` RAG).

## Tech Stack
- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS
- **3D**: Three.js, React Three Fiber, `@react-three/drei`

## Local Development & Verification
```bash
npm install
npm run dev
npm run build
node --test tests/v0v4-contract.test.mjs
node scripts/replay-telemetry.mjs --count 3 --interval-ms 50
```

## OTA Rollback Runbook
See [docs/ota-ab-rollback.md](docs/ota-ab-rollback.md) for the ESP32-WROOM-32 dual-partition (`ota_0` / `ota_1`) A/B rollback procedure.
