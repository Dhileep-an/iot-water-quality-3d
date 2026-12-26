import test from 'node:test'
import assert from 'node:assert/strict'

import { parseV0V4Packet, evaluateLinkHealth, STALE_LINK_THRESHOLD_MS } from '../src/telemetry/packet.ts'
import {
  computeCalibratedPh,
  evaluateSignalFlags,
  SignalFilter,
  evaluatePumpGuardrail,
  DEFAULT_CALIBRATION_PROFILE,
  PUMP_MIN_DWELL_MS,
} from '../src/signal/calibration.ts'

test('parseV0V4Packet parses valid V0-V4 payload with metadata', () => {
  const now = 1_700_000_000_000
  const pkt = parseV0V4Packet(
    {
      V0: '7.42',
      V1: 120,
      V2: 26.5,
      V3: 1.72,
      V4: 1,
      device_ts: now - 250,
      seq: 42,
      rssi: -64,
    },
    'ws-mqtt',
    now
  )
  assert.ok(pkt)
  assert.equal(pkt.ph, 7.42)
  assert.equal(pkt.turbidity, 120)
  assert.equal(pkt.temperature, 26.5)
  assert.equal(pkt.amplifiedV, 1.72)
  assert.equal(pkt.pumpActive, true)
  assert.equal(pkt.seq, 42)
  assert.equal(pkt.rssi, -64)
  assert.equal(pkt.source, 'ws-mqtt')
})

test('parseV0V4Packet rejects empty payload without V0/V1/V2', () => {
  const pkt = parseV0V4Packet({ V4: 1 }, 'blynk')
  assert.equal(pkt, null)
})

test('evaluateLinkHealth flags STALE LINK after threshold', () => {
  const now = 1_700_000_020_000
  const fresh = evaluateLinkHealth(now - 2000, 10, -60, 0, 0, false, now)
  assert.equal(fresh.isStale, false)
  assert.equal(fresh.statusLabel, 'ONLINE')

  const stale = evaluateLinkHealth(now - STALE_LINK_THRESHOLD_MS - 1, 10, -60, 0, 0, false, now)
  assert.equal(stale.isStale, true)
  assert.equal(stale.statusLabel, 'STALE LINK')
})

test('computeCalibratedPh applies 2-point calibration and temperature compensation', () => {
  const ph7 = computeCalibratedPh(0.0, 25.0, DEFAULT_CALIBRATION_PROFILE)
  assert.ok(Math.abs(ph7 - 7.0) < 0.05)

  const ph4 = computeCalibratedPh(176.9, 25.0, DEFAULT_CALIBRATION_PROFILE)
  assert.ok(Math.abs(ph4 - 4.01) < 0.05)
})

test('evaluateSignalFlags detects amplifier clipping and ADC saturation', () => {
  const ok = evaluateSignalFlags([{ name: 'pH Probe', amplifiedV: 1.65, adcCounts: 2048 }])
  assert.equal(ok.amplifierClipping, false)
  assert.equal(ok.adcSaturation, false)

  const clipped = evaluateSignalFlags([{ name: 'pH Probe', amplifiedV: 3.29, adcCounts: 4080 }])
  assert.equal(clipped.amplifierClipping, true)
  assert.equal(clipped.adcSaturation, true)
})

test('SignalFilter smooths spike outliers via median-trimmed average', () => {
  const filter = new SignalFilter(5)
  filter.push({ ph: 7.0, turbidity: 10, temperature: 25 })
  filter.push({ ph: 7.1, turbidity: 12, temperature: 25 })
  filter.push({ ph: 13.5, turbidity: 900, temperature: 25 }) // outlier spike
  filter.push({ ph: 7.0, turbidity: 11, temperature: 25 })
  const out = filter.push({ ph: 7.1, turbidity: 10, temperature: 25 })
  assert.ok(out.ph < 7.5)
  assert.ok(out.turbidity < 50)
})

import {
  PIN_CONTRACT,
  clampRailVoltage,
  isRailClipped,
} from '../src/contracts/telemetry.ts'

test('PIN_CONTRACT aligns V0-V4 and clamps 3.46V rail violations to 3.3V', () => {
  assert.equal(PIN_CONTRACT.V0.label, 'pH')
  assert.equal(PIN_CONTRACT.V3.max, 3.3)
  assert.equal(clampRailVoltage(3.46), 3.3)
  assert.equal(clampRailVoltage(-0.2), 0)
  assert.equal(isRailClipped(3.46), true)
  assert.equal(isRailClipped(1.65), false)
})

test('evaluatePumpGuardrail enforces minimum dwell cooldown', () => {
  const now = 1_700_000_000_000
  const blocked = evaluatePumpGuardrail(now - 1000, now)
  assert.equal(blocked.canToggle, false)
  assert.ok(blocked.cooldownRemainingMs > 0)

  const allowed = evaluatePumpGuardrail(now - PUMP_MIN_DWELL_MS - 10, now)
  assert.equal(allowed.canToggle, true)
})
