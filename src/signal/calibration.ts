import type { WaterParams } from '../types'

export interface PhCalibrationPoint {
  bufferPh: number
  measuredMv: number
}

export interface PhCalibrationProfile {
  mode: '2-point' | '3-point'
  points: PhCalibrationPoint[]
  updatedAt: number
}

export interface SignalFlags {
  amplifierClipping: boolean
  adcSaturation: boolean
  clippingChannel: string | null
}

export interface PumpGuardrailState {
  canToggle: boolean
  cooldownRemainingMs: number
  reason: string | null
}

const CALIBRATION_STORAGE_KEY = 'iot-water-quality-3d:ph-calibration-v1'
export const PUMP_MIN_DWELL_MS = 5_000

export const DEFAULT_CALIBRATION_PROFILE: PhCalibrationProfile = {
  mode: '2-point',
  points: [
    { bufferPh: 4.01, measuredMv: 176.9 },
    { bufferPh: 7.0, measuredMv: 0.0 },
  ],
  updatedAt: 0,
}

export function loadCalibrationProfile(): PhCalibrationProfile {
  if (typeof localStorage === 'undefined') return DEFAULT_CALIBRATION_PROFILE
  try {
    const raw = localStorage.getItem(CALIBRATION_STORAGE_KEY)
    if (!raw) return DEFAULT_CALIBRATION_PROFILE
    const parsed = JSON.parse(raw) as PhCalibrationProfile
    if (!Array.isArray(parsed.points) || parsed.points.length < 2) {
      return DEFAULT_CALIBRATION_PROFILE
    }
    return parsed
  } catch {
    return DEFAULT_CALIBRATION_PROFILE
  }
}

export function saveCalibrationProfile(profile: PhCalibrationProfile): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(profile))
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Computes temperature-compensated pH from raw electrode mV using 2-point or 3-point
 * linear regression calibration, scaled by Nernstian thermal ratio (T_K / 298.15).
 */
export function computeCalibratedPh(
  rawMv: number,
  temperatureC: number,
  profile: PhCalibrationProfile
): number {
  const pts = profile.points
  if (pts.length < 2) return 7.0

  // Least-squares linear fit: pH = intercept + slope * mV
  const n = pts.length
  let sumX = 0
  let sumY = 0
  let sumXX = 0
  let sumXY = 0
  for (const p of pts) {
    sumX += p.measuredMv
    sumY += p.bufferPh
    sumXX += p.measuredMv * p.measuredMv
    sumXY += p.measuredMv * p.bufferPh
  }

  const denom = n * sumXX - sumX * sumX
  if (Math.abs(denom) < 1e-6) return 7.0

  const slopeAt25C = (n * sumXY - sumX * sumY) / denom
  const intercept = (sumY - slopeAt25C * sumX) / n

  // Nernst temperature compensation relative to 25°C (298.15 K)
  const tempRatio = (temperatureC + 273.15) / 298.15
  const compensatedSlope = slopeAt25C / tempRatio

  const ph = intercept + compensatedSlope * rawMv
  return Math.min(14, Math.max(0, Number(ph.toFixed(2))))
}

/**
 * Detects op-amp rail clipping (<=0.05V or >=3.25V) and 12-bit ESP32 ADC saturation.
 */
export function evaluateSignalFlags(
  channels: Array<{ name: string; amplifiedV: number; adcCounts: number }>
): SignalFlags {
  for (const ch of channels) {
    const clipping = ch.amplifiedV <= 0.05 || ch.amplifiedV >= 3.25
    const saturated = ch.adcCounts <= 62 || ch.adcCounts >= 4033
    if (clipping || saturated) {
      return {
        amplifierClipping: clipping,
        adcSaturation: saturated,
        clippingChannel: ch.name,
      }
    }
  }
  return {
    amplifierClipping: false,
    adcSaturation: false,
    clippingChannel: null,
  }
}

/**
 * Median + moving-average filter for noisy sensor streams.
 */
export class SignalFilter {
  private windowSize: number
  private buffers: { ph: number[]; turbidity: number[]; temperature: number[] } = {
    ph: [],
    turbidity: [],
    temperature: [],
  }

  constructor(windowSize = 5) {
    this.windowSize = Math.max(3, windowSize)
  }

  push(sample: WaterParams): WaterParams {
    const pushVal = (arr: number[], v: number) => {
      arr.push(v)
      if (arr.length > this.windowSize) arr.shift()
    }
    pushVal(this.buffers.ph, sample.ph)
    pushVal(this.buffers.turbidity, sample.turbidity)
    pushVal(this.buffers.temperature, sample.temperature)

    return {
      ph: Number(this.medianAverage(this.buffers.ph).toFixed(2)),
      turbidity: Math.round(this.medianAverage(this.buffers.turbidity)),
      temperature: Number(this.medianAverage(this.buffers.temperature).toFixed(1)),
    }
  }

  reset(): void {
    this.buffers = { ph: [], turbidity: [], temperature: [] }
  }

  private medianAverage(values: number[]): number {
    if (values.length === 0) return 0
    if (values.length < 3) {
      return values.reduce((a, b) => a + b, 0) / values.length
    }
    const sorted = [...values].sort((a, b) => a - b)
    // Trim min and max (median-trimmed moving average)
    const trimmed = sorted.slice(1, sorted.length - 1)
    return trimmed.reduce((a, b) => a + b, 0) / trimmed.length
  }
}

/**
 * Safe pump timing guardrails: enforces minimum dwell time between relay toggles
 * to prevent short-cycling the tank pump.
 */
export function evaluatePumpGuardrail(
  lastToggleAt: number | null,
  nowMs: number = Date.now()
): PumpGuardrailState {
  if (lastToggleAt === null) {
    return { canToggle: true, cooldownRemainingMs: 0, reason: null }
  }
  const elapsed = nowMs - lastToggleAt
  if (elapsed < PUMP_MIN_DWELL_MS) {
    const remaining = PUMP_MIN_DWELL_MS - elapsed
    return {
      canToggle: false,
      cooldownRemainingMs: remaining,
      reason: `Pump dwell guardrail (${Math.ceil(remaining / 1000)}s cooldown)`,
    }
  }
  return { canToggle: true, cooldownRemainingMs: 0, reason: null }
}
