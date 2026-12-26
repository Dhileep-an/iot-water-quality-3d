export const ADC_MAX_COUNTS = 4095
export const RAIL_MIN_V = 0
export const RAIL_MAX_V = 3.3
export const CLIP_LOW_V = 0.05
export const CLIP_HIGH_V = 3.25

export const PIN_CONTRACT = {
  V0: { pin: 'V0', label: 'pH', unit: 'pH', min: 0, max: 14, adc: 'GPIO34 / ADC1' },
  V1: { pin: 'V1', label: 'Turbidity', unit: 'NTU', min: 0, max: 1000, adc: 'GPIO35 / ADC1' },
  V2: { pin: 'V2', label: 'Temp', unit: '°C', min: 5, max: 50, adc: 'GPIO32 / ADC1' },
  V3: { pin: 'V3', label: 'Amp', unit: 'V', min: RAIL_MIN_V, max: RAIL_MAX_V, adc: 'TL072 Bus' },
  V4: { pin: 'V4', label: 'Pump Relay', unit: '0|1', min: 0, max: 1, gpio: 'GPIO26' },
} as const

export function clampRailVoltage(voltage: number): number {
  return Math.min(RAIL_MAX_V, Math.max(RAIL_MIN_V, Number(voltage.toFixed(3))))
}

export function isRailClipped(voltage: number): boolean {
  return voltage <= CLIP_LOW_V || voltage >= CLIP_HIGH_V
}
