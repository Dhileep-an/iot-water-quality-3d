import type { SignalFlags } from '../signal/calibration'
import type { LinkHealth } from '../telemetry/packet'
import type { WaterParams } from '../types'

export interface DiagnosticFlag {
  id: string
  severity: 'info' | 'warning' | 'critical'
  title: string
  detail: string
}

export interface DiagnosticReport {
  flags: DiagnosticFlag[]
  aiSummary: string | null
  provider: 'deterministic' | 'ollama-phi4' | 'ollama-phi4-mini'
}

const RAG_KNOWLEDGE_BASE = [
  {
    id: 'ph-nernst',
    text: 'pH glass electrode follows Nernst slope -59.16 mV/pH at 25C, centered at pH 7.0 (0 mV). TL072 follower shifts 0 mV to 1.65V mid-rail. Recalibrate 2-point (4.01, 7.00) or 3-point (4.01, 7.00, 10.01) if drift exceeds 0.3 pH.',
  },
  {
    id: 'turbidity-ir',
    text: 'Optical turbidity fork uses 890nm IR emitter and phototransistor. Higher NTU scatters IR and lowers receiver voltage (920 mV clean -> 140 mV at 1000 NTU). Clean optical fork if readings stick low.',
  },
  {
    id: 'amp-adc',
    text: 'ESP32-WROOM-32 12-bit SAR ADC (0-4095 counts over 0-3.3V). Amplifier clipping occurs <=0.05V or >=3.25V (ADC <=62 or >=4033). Check gain trimmers and 1.65V virtual ground bias.',
  },
  {
    id: 'pump-guardrail',
    text: 'Pump relay on GPIO26 (Blynk V4) enforces 5s minimum dwell cooldown between toggles to prevent short-cycling.',
  },
]

/**
 * Step 1: Deterministic rule-based drift, range, signal-chain, and link flags.
 */
export function runDeterministicDiagnostics(
  params: WaterParams,
  delta: number,
  signalFlags: SignalFlags,
  linkHealth: LinkHealth
): DiagnosticFlag[] {
  const flags: DiagnosticFlag[] = []

  if (linkHealth.isStale) {
    flags.push({
      id: 'stale-link',
      severity: 'warning',
      title: 'STALE LINK',
      detail: 'No telemetry packet received within 10s threshold. Probes dimmed.',
    })
  }
  if (linkHealth.rssi !== null && linkHealth.rssi < -82) {
    flags.push({
      id: 'weak-rssi',
      severity: 'warning',
      title: `Weak Wi-Fi RSSI (${linkHealth.rssi} dBm)`,
      detail: 'Packet loss or sequence gaps may occur below -82 dBm.',
    })
  }
  if (signalFlags.amplifierClipping || signalFlags.adcSaturation) {
    flags.push({
      id: 'amp-clip',
      severity: 'critical',
      title: `Signal Clipping (${signalFlags.clippingChannel ?? 'ADC'})`,
      detail: 'Op-amp rail <=0.05V or >=3.25V / 12-bit ADC saturation detected.',
    })
  }
  if (params.ph < 6.5 || params.ph > 8.5) {
    flags.push({
      id: 'ph-range',
      severity: params.ph < 5.0 || params.ph > 9.5 ? 'critical' : 'warning',
      title: `pH Out of Spec (${params.ph.toFixed(2)})`,
      detail: 'Potable target is 6.5–8.5 pH. Verify 2/3-point buffer calibration.',
    })
  }
  if (params.turbidity > 50) {
    flags.push({
      id: 'turb-high',
      severity: params.turbidity > 300 ? 'critical' : 'warning',
      title: `Elevated Turbidity (${params.turbidity} NTU)`,
      detail: 'Suspended solids attenuating 890nm IR fork.',
    })
  }
  if (params.temperature < 10 || params.temperature > 35) {
    flags.push({
      id: 'temp-range',
      severity: 'warning',
      title: `Thermal Excursion (${params.temperature.toFixed(1)}°C)`,
      detail: 'Nernstian pH slope compensation active; check process heat.',
    })
  }
  if (delta > 0.35) {
    flags.push({
      id: 'rapid-drift',
      severity: 'warning',
      title: 'Rapid Parameter Drift',
      detail: `High rate-of-change (${(delta * 100).toFixed(0)}%) detected across signal chain.`,
    })
  }

  if (flags.length === 0) {
    flags.push({
      id: 'nominal',
      severity: 'info',
      title: 'All Channels Nominal',
      detail: 'pH, turbidity, temperature, and 0–3.3V amplifier rails within spec.',
    })
  }

  return flags
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0
}

async function retrieveRagContext(
  query: string,
  ollamaBaseUrl: string
): Promise<string> {
  try {
    const embed = async (prompt: string) => {
      const res = await fetch(`${ollamaBaseUrl}/api/embeddings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'nomic-embed-text', prompt }),
      })
      if (!res.ok) return null
      const data = (await res.json()) as { embedding?: number[] }
      return data.embedding ?? null
    }

    const qVec = await embed(query)
    if (!qVec) return RAG_KNOWLEDGE_BASE.map((k) => k.text).join('\n')

    const scored = await Promise.all(
      RAG_KNOWLEDGE_BASE.map(async (item) => {
        const vec = await embed(item.text)
        return {
          text: item.text,
          score: vec ? cosineSimilarity(qVec, vec) : 0,
        }
      })
    )
    scored.sort((a, b) => b.score - a.score)
    return scored
      .slice(0, 2)
      .map((s) => s.text)
      .join('\n')
  } catch {
    return RAG_KNOWLEDGE_BASE.map((k) => k.text).join('\n')
  }
}

/**
 * Step 2: Offline-first AI diagnostics. Runs deterministic flags first, then
 * queries local Ollama (phi4-dev -> phi4-mini fallback) with nomic-embed-text RAG.
 */
export async function runOfflineDiagnostics(
  params: WaterParams,
  delta: number,
  signalFlags: SignalFlags,
  linkHealth: LinkHealth,
  ollamaBaseUrl = 'http://localhost:11434'
): Promise<DiagnosticReport> {
  const flags = runDeterministicDiagnostics(params, delta, signalFlags, linkHealth)
  const flagSummary = flags.map((f) => `[${f.severity.toUpperCase()}] ${f.title}: ${f.detail}`).join('\n')

  const context = await retrieveRagContext(flagSummary, ollamaBaseUrl)
  const prompt = `You are an embedded water-quality hardware diagnostic assistant (pH, turbidity, temperature, TL072 amplifier, ESP32-WROOM-32).
Context:
${context}

Current Telemetry: pH=${params.ph}, Turbidity=${params.turbidity} NTU, Temp=${params.temperature}C, Link=${linkHealth.statusLabel}
Flags:
${flagSummary}

Give a concise 2-sentence root-cause & action recommendation.`

  for (const model of ['phi4-dev', 'phi4-mini'] as const) {
    try {
      const res = await fetch(`${ollamaBaseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, prompt, stream: false }),
      })
      if (!res.ok) continue
      const data = (await res.json()) as { response?: string }
      if (data.response?.trim()) {
        return {
          flags,
          aiSummary: data.response.trim(),
          provider: model === 'phi4-dev' ? 'ollama-phi4' : 'ollama-phi4-mini',
        }
      }
    } catch {
      // Try next fallback model or return deterministic
    }
  }

  return {
    flags,
    aiSummary: null,
    provider: 'deterministic',
  }
}
