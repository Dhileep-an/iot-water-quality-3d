#!/usr/bin/env node
/**
 * Payload replay script for V0-V4 telemetry packets.
 * Usage: node scripts/replay-telemetry.mjs [--count 10] [--interval-ms 500]
 */
const args = process.argv.slice(2)
const countIdx = args.indexOf('--count')
const intervalIdx = args.indexOf('--interval-ms')
const count = countIdx !== -1 ? Number(args[countIdx + 1]) || 10 : 10
const intervalMs = intervalIdx !== -1 ? Number(args[intervalIdx + 1]) || 500 : 500

let seq = 1
const timer = setInterval(() => {
  const payload = {
    V0: Number((7.1 + Math.sin(seq * 0.4) * 1.2).toFixed(2)),
    V1: Math.round(25 + Math.abs(Math.cos(seq * 0.3)) * 220),
    V2: Number((23.5 + Math.sin(seq * 0.2) * 3.0).toFixed(1)),
    V3: 1.65,
    V4: seq % 4 === 0 ? 0 : 1,
    device_ts: Date.now(),
    seq,
    rssi: -60 - (seq % 12),
  }
  console.log(JSON.stringify(payload))
  seq += 1
  if (seq > count) {
    clearInterval(timer)
  }
}, intervalMs)
