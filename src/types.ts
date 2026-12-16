export type CameraPreset = 'overview' | 'probes' | 'pcb'

export type ComponentId =
  | 'ph-probe'
  | 'turbidity-probe'
  | 'temp-probe'
  | 'amplifier-pcb'
  | 'esp32-mcu'

export interface WaterParams {
  ph: number // 0 - 14
  turbidity: number // 0 - 1000 NTU
  temperature: number // 5 - 50 °C
}

export interface WaterPreset {
  id: string
  name: string
  subtitle: string
  params: WaterParams
}

export interface ComponentTelemetry {
  id: ComponentId
  name: string
  shortName: string
  subtitle: string
  rawMv: number
  amplifiedV: number
  adcCounts: number
  conversionFormula: string
  conditioningStage: string
  blynkPins: readonly string[]
  description: string
}

export interface SystemTelemetry {
  channels: Record<ComponentId, ComponentTelemetry>
  waterQualityStatus: {
    label: string
    tone: 'optimal' | 'warning' | 'critical'
  }
}

export const WATER_PRESETS: readonly WaterPreset[] = [
  {
    id: 'drinking',
    name: 'RO Drinking',
    subtitle: 'pH 7.2 · 4 NTU · 22°C',
    params: { ph: 7.2, turbidity: 4, temperature: 22 },
  },
  {
    id: 'acidic',
    name: 'Acid Runoff',
    subtitle: 'pH 3.1 · 180 NTU · 28°C',
    params: { ph: 3.1, turbidity: 180, temperature: 28 },
  },
  {
    id: 'alkaline',
    name: 'Algal Bloom',
    subtitle: 'pH 10.6 · 460 NTU · 34°C',
    params: { ph: 10.6, turbidity: 460, temperature: 34 },
  },
  {
    id: 'effluent',
    name: 'Effluent Load',
    subtitle: 'pH 5.4 · 890 NTU · 41°C',
    params: { ph: 5.4, turbidity: 890, temperature: 41 },
  },
]

export const COMPONENT_ORDER: readonly ComponentId[] = [
  'ph-probe',
  'turbidity-probe',
  'temp-probe',
  'amplifier-pcb',
  'esp32-mcu',
]

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function toAdcCounts(voltage: number): number {
  return Math.round((clamp(voltage, 0, 3.3) / 3.3) * 4095)
}

export function computeWaterAppearance(params: WaterParams): {
  hex: string
  opacity: number
  beamIntensity: number
} {
  // Base hue shifts by pH: acidic = warm amber/red, neutral = clean cyan-blue, alkaline = teal/violet
  let r = 20
  let g = 165
  let b = 225

  if (params.ph < 6.5) {
    const t = clamp((6.5 - params.ph) / 6.5, 0, 1)
    r = Math.round(20 + t * 185)
    g = Math.round(165 - t * 90)
    b = Math.round(225 - t * 175)
  } else if (params.ph > 7.5) {
    const t = clamp((params.ph - 7.5) / 6.5, 0, 1)
    r = Math.round(20 + t * 75)
    g = Math.round(165 - t * 60)
    b = Math.round(225 + t * 20)
  }

  // Turbidity shifts water toward muddy olive-brown and increases optical opacity
  const turbNorm = clamp(params.turbidity / 1000, 0, 1)
  const mudR = 115
  const mudG = 96
  const mudB = 54

  r = Math.round(r * (1 - turbNorm * 0.72) + mudR * (turbNorm * 0.72))
  g = Math.round(g * (1 - turbNorm * 0.72) + mudG * (turbNorm * 0.72))
  b = Math.round(b * (1 - turbNorm * 0.72) + mudB * (turbNorm * 0.72))

  const toHex = (n: number) => clamp(n, 0, 255).toString(16).padStart(2, '0')
  const hex = `#${toHex(r)}${toHex(g)}${toHex(b)}`
  const opacity = 0.28 + turbNorm * 0.48
  const beamIntensity = clamp(1 - turbNorm * 0.85, 0.15, 1)

  return { hex, opacity, beamIntensity }
}

export function computeSystemTelemetry(
  params: WaterParams,
  pumpActive: boolean
): SystemTelemetry {
  // 1. pH Glass Electrode: Nernst equation (-59.16 mV/pH at 25°C, centered at pH 7.0 = 0 mV)
  const tempK = params.temperature + 273.15
  const nernstSlope = -59.16 * (tempK / 298.15)
  const phRawMv = (params.ph - 7.0) * nernstSlope
  // Signal amplifier shifts 0 mV -> 1.65V mid-rail and scales ±414 mV into 0.00 - 3.30 V
  const phAmplifiedV = clamp(1.65 + (phRawMv / 414.12) * 1.55, 0.05, 3.25)

  // 2. Optical Turbidity Fork: Phototransistor output drops with higher NTU scattering
  const turbNorm = clamp(params.turbidity / 1000, 0, 1)
  const turbRawMv = clamp(920 - turbNorm * 780, 140, 920)
  // Op-amp buffer + 3.3x gain conditioning for ESP32 ADC
  const turbAmplifiedV = clamp((turbRawMv / 1000) * 3.3, 0.25, 3.25)

  // 3. Stainless-Steel RTD/NTC Temp Probe: Wheatstone bridge differential mV (5°C -> 50°C)
  const tempNorm = clamp((params.temperature - 5) / 45, 0, 1)
  const tempRawMv = 85 + tempNorm * 415 // 85 mV at 5°C to 500 mV at 50°C
  const tempAmplifiedV = clamp(0.32 + tempNorm * 2.75, 0.2, 3.25)

  // 4. Signal Amplifier PCB summary (bus rail / active buffered average)
  const ampAvgV = Number(((phAmplifiedV + turbAmplifiedV + tempAmplifiedV) / 3).toFixed(2))
  const ampAvgRawMv = Number(((Math.abs(phRawMv) + turbRawMv + tempRawMv) / 3).toFixed(1))

  // 5. ESP32 MCU ADC & Telemetry Link
  const phAcceptable = params.ph >= 6.5 && params.ph <= 8.5
  const turbAcceptable = params.turbidity <= 50
  const tempAcceptable = params.temperature >= 10 && params.temperature <= 35

  let waterQualityStatus: SystemTelemetry['waterQualityStatus'] = {
    label: 'POTABLE / NOMINAL',
    tone: 'optimal',
  }
  if (!phAcceptable && params.turbidity > 300) {
    waterQualityStatus = { label: 'CRITICAL CONTAMINATION', tone: 'critical' }
  } else if (!phAcceptable || !turbAcceptable || !tempAcceptable) {
    waterQualityStatus = { label: 'OUT OF SPEC WARNING', tone: 'warning' }
  }

  return {
    waterQualityStatus,
    channels: {
      'ph-probe': {
        id: 'ph-probe',
        name: 'pH Glass Electrode Probe',
        shortName: 'pH Probe',
        subtitle: 'High-Impedance H+ Ion Membrane',
        rawMv: Number(phRawMv.toFixed(1)),
        amplifiedV: Number(phAmplifiedV.toFixed(2)),
        adcCounts: toAdcCounts(phAmplifiedV),
        conversionFormula: `V_out = 1.65V + (${phRawMv.toFixed(1)} mV × 3.74×)`,
        conditioningStage: 'TL072 High-Z Follower + 1.65V Offset Bias',
        blynkPins: ['V0 (pH)', 'V3 (Amplified V)'],
        description:
          'Measures hydrogen-ion potential across the glass bulb. Bipolar millivolts (±414 mV) are level-shifted to 0–3.3V for ESP32 ADC.',
      },
      'turbidity-probe': {
        id: 'turbidity-probe',
        name: 'Optical Turbidity Fork',
        shortName: 'Turbidity Fork',
        subtitle: '890nm IR Emitter & Phototransistor',
        rawMv: Number(turbRawMv.toFixed(1)),
        amplifiedV: Number(turbAmplifiedV.toFixed(2)),
        adcCounts: toAdcCounts(turbAmplifiedV),
        conversionFormula: `V_out = (${turbRawMv.toFixed(1)} mV / 1000) × 3.30×`,
        conditioningStage: 'Transimpedance Stage + Low-Pass RC Filter',
        blynkPins: ['V1 (NTU)', 'V3 (Amplified V)'],
        description:
          'Dual-prong submerged optical gap measures suspended solids attenuation. Higher NTU scatters the IR beam and lowers receiver voltage.',
      },
      'temp-probe': {
        id: 'temp-probe',
        name: 'Stainless-Steel Temp Probe',
        shortName: 'Temp Probe',
        subtitle: '316L Waterproof Thermistor Sheath',
        rawMv: Number(tempRawMv.toFixed(1)),
        amplifiedV: Number(tempAmplifiedV.toFixed(2)),
        adcCounts: toAdcCounts(tempAmplifiedV),
        conversionFormula: `V_out = 0.32V + (${params.temperature.toFixed(1)}°C - 5) × 0.061 V/°C`,
        conditioningStage: 'Wheatstone Bridge + Instrumentation Amp',
        blynkPins: ['V2 (°C)', 'V3 (Amplified V)'],
        description:
          'Provides real-time thermal telemetry and Nernstian temperature compensation for the pH electrode slope.',
      },
      'amplifier-pcb': {
        id: 'amplifier-pcb',
        name: 'Signal Amplifier PCB',
        shortName: 'Amplifier PCB',
        subtitle: '3-Channel Analog Front-End (0–3.3V)',
        rawMv: ampAvgRawMv,
        amplifiedV: ampAvgV,
        adcCounts: toAdcCounts(ampAvgV),
        conversionFormula: 'Bipolar mV → Rail-to-Rail 0.00–3.30 V',
        conditioningStage: 'Op-Amp Gain Trimmers + Anti-Aliasing Filter',
        blynkPins: ['V3 (Amplified V)'],
        description:
          'Conditions raw millivolt probe outputs via gain trimmers, virtual-ground shifting, and RC filtering before entering ESP32 ADC pins.',
      },
      'esp32-mcu': {
        id: 'esp32-mcu',
        name: 'ESP32-WROOM-32 MCU',
        shortName: 'ESP32 MCU',
        subtitle: '12-Bit SAR ADC + Wi-Fi Blynk Bridge',
        rawMv: ampAvgRawMv,
        amplifiedV: ampAvgV,
        adcCounts: toAdcCounts(ampAvgV),
        conversionFormula: `ADC = round((V_in / 3.30V) × 4095) = ${toAdcCounts(ampAvgV)}`,
        conditioningStage: 'GPIO34 / GPIO35 / GPIO32 ADC + GPIO26 Relay',
        blynkPins: ['V0', 'V1', 'V2', 'V3', `V4 (${pumpActive ? 'PUMP ON' : 'PUMP OFF'})`],
        description:
          'Samples conditioned 0–3.3V channels at 12-bit resolution, streams V0–V3 to Blynk Cloud, and drives the tank pump via V4.',
      },
    },
  }
}
