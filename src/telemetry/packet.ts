export type TransportMode = 'blynk' | 'ws-mqtt' | 'sandbox'

export interface TelemetryPacket {
  ph: number // V0: 0 - 14
  turbidity: number // V1: 0 - 1000 NTU
  temperature: number // V2: 5 - 50 °C
  amplifiedV: number // V3: 0 - 3.3 V
  pumpActive: boolean // V4: 0 | 1
  device_ts: number // epoch ms
  seq: number // monotonic sequence number
  rssi: number // dBm (-120 to 0)
  source: TransportMode
  received_at: number // local epoch ms
}

export interface LinkHealth {
  isStale: boolean
  lastPacketAt: number | null
  lastSeq: number | null
  seqGap: number
  droppedPackets: number
  rssi: number | null
  statusLabel: 'ONLINE' | 'STALE LINK' | 'OFFLINE' | 'ERROR'
}

export const STALE_LINK_THRESHOLD_MS = 10_000

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

/**
 * Parses a raw V0-V4 telemetry payload (from Blynk HTTP, WebSocket/MQTT bridge, or replay)
 * into a validated TelemetryPacket with metadata.
 */
export function parseV0V4Packet(
  raw: Record<string, unknown>,
  source: TransportMode,
  nowMs: number = Date.now()
): TelemetryPacket | null {
  const v0 = toFiniteNumber(raw.V0 ?? raw.ph)
  const v1 = toFiniteNumber(raw.V1 ?? raw.turbidity)
  const v2 = toFiniteNumber(raw.V2 ?? raw.temperature)

  if (v0 === null && v1 === null && v2 === null) {
    return null
  }

  const v3 = toFiniteNumber(raw.V3 ?? raw.amplifiedV)
  const v4 = toFiniteNumber(raw.V4 ?? raw.pumpActive)
  const deviceTs = toFiniteNumber(raw.device_ts) ?? nowMs
  const seq = toFiniteNumber(raw.seq) ?? 0
  const rssi = toFiniteNumber(raw.rssi) ?? -62

  return {
    ph: clamp(v0 ?? 7.0, 0, 14),
    turbidity: clamp(v1 ?? 0, 0, 1000),
    temperature: clamp(v2 ?? 25, 5, 50),
    amplifiedV: clamp(v3 ?? 1.65, 0, 3.3),
    pumpActive: v4 !== null ? v4 >= 1 : true,
    device_ts: Math.max(0, Math.round(deviceTs)),
    seq: Math.max(0, Math.round(seq)),
    rssi: clamp(Math.round(rssi), -120, 0),
    source,
    received_at: nowMs,
  }
}

export function evaluateLinkHealth(
  lastPacketAt: number | null,
  lastSeq: number | null,
  rssi: number | null,
  droppedPackets: number,
  seqGap: number,
  hasError: boolean,
  nowMs: number = Date.now()
): LinkHealth {
  if (hasError) {
    return {
      isStale: true,
      lastPacketAt,
      lastSeq,
      seqGap,
      droppedPackets,
      rssi,
      statusLabel: 'ERROR',
    }
  }
  if (lastPacketAt === null) {
    return {
      isStale: false,
      lastPacketAt: null,
      lastSeq,
      seqGap,
      droppedPackets,
      rssi,
      statusLabel: 'OFFLINE',
    }
  }
  const isStale = nowMs - lastPacketAt > STALE_LINK_THRESHOLD_MS
  return {
    isStale,
    lastPacketAt,
    lastSeq,
    seqGap,
    droppedPackets,
    rssi,
    statusLabel: isStale ? 'STALE LINK' : 'ONLINE',
  }
}
