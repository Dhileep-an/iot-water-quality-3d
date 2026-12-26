import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Bot,
  Camera,
  Cpu,
  Download,
  Droplets,
  Gauge,
  Power,
  Radio,
  Sliders,
  Thermometer,
  Waves,
} from 'lucide-react'
import type { LiveTwinState } from './components/WaterTwinScene'

const WaterTwinScene = lazy(() =>
  import('./components/WaterTwinScene').then((m) => ({ default: m.WaterTwinScene }))
)
import {
  COMPONENT_ORDER,
  WATER_PRESETS,
  computeSystemTelemetry,
  type CameraPreset,
  type ComponentId,
  type WaterParams,
} from './types'
import {
  evaluateLinkHealth,
  parseV0V4Packet,
  type TelemetryPacket,
  type TransportMode,
} from './telemetry/packet'
import {
  appendTelemetryRecord,
  getTelemetryHistory,
  telemetryToCsv,
} from './telemetry/historyStore'
import {
  SignalFilter,
  evaluatePumpGuardrail,
  evaluateSignalFlags,
  loadCalibrationProfile,
  saveCalibrationProfile,
  type PhCalibrationProfile,
} from './signal/calibration'
import {
  runDeterministicDiagnostics,
  runOfflineDiagnostics,
  type DiagnosticReport,
} from './ai/diagnostics'
import {
  PIN_CONTRACT,
  clampRailVoltage,
  isRailClipped,
} from './contracts/telemetry'

const PRESET_LABELS: Record<string, string> = {
  drinking: 'Clean (RO)',
  effluent: 'Polluted',
  acidic: 'Acidic',
  alkaline: 'Algal',
}

function OscilloscopeSparkline({
  voltage,
  turbidity,
  ph,
  label,
}: {
  voltage: number
  turbidity: number
  ph: number
  label: string
}) {
  const [phase, setPhase] = useState(0)

  useEffect(() => {
    const id = window.setInterval(() => {
      setPhase((p) => (p + 0.35) % (Math.PI * 20))
    }, 50)
    return () => window.clearInterval(id)
  }, [])

  const points = useMemo(() => {
    const width = 260
    const height = 56
    const midY = height / 2
    const amp = Math.max(4, (clampRailVoltage(voltage) / 3.3) * 20)
    const noiseAmp = (turbidity / 1000) * 5
    const freq = 0.14 + Math.abs(ph - 7) * 0.018

    const coords: string[] = []
    for (let x = 0; x <= width; x += 4) {
      const wave = Math.sin(x * freq + phase) * amp
      const harmonic = Math.cos(x * freq * 2.3 - phase * 1.4) * (amp * 0.25)
      const jitter = Math.sin(x * 0.9 + phase * 3.1) * noiseAmp
      const y = Math.max(3, Math.min(height - 3, midY - (wave + harmonic + jitter) * 0.65))
      coords.push(`${x},${y.toFixed(1)}`)
    }
    return coords.join(' ')
  }, [phase, voltage, turbidity, ph])

  return (
    <div className="rounded-xl border border-cyan-500/20 bg-[#05080F]/90 p-3">
      <div className="mb-1.5 flex items-center justify-between text-[11px]">
        <span className="flex items-center gap-1.5 font-medium tracking-wide text-cyan-300 uppercase">
          <Activity className="h-3.5 w-3.5 text-[#00F0FF]" />
          Oscilloscope · {label}
        </span>
        <span className="font-mono text-[#00F0FF]">
          {clampRailVoltage(voltage).toFixed(2)} V{isRailClipped(voltage) ? ' · CLIP' : ''}
        </span>
      </div>
      <svg
        viewBox="0 0 260 56"
        className="h-14 w-full overflow-visible rounded border border-slate-800/80 bg-[#03050A]"
      >
        <line x1="0" y1="28" x2="260" y2="28" stroke="#1E293B" strokeDasharray="3 3" strokeWidth="1" />
        <line x1="65" y1="0" x2="65" y2="56" stroke="#0F172A" strokeWidth="1" />
        <line x1="130" y1="0" x2="130" y2="56" stroke="#0F172A" strokeWidth="1" />
        <line x1="195" y1="0" x2="195" y2="56" stroke="#0F172A" strokeWidth="1" />
        <polyline
          fill="none"
          stroke="#00F0FF"
          strokeWidth="1.8"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={points}
        />
      </svg>
    </div>
  )
}

export function App() {
  const [params, setParams] = useState<WaterParams>({
    ph: 7.2,
    turbidity: 18,
    temperature: 23,
  })
  const [selectedComponent, setSelectedComponent] = useState<ComponentId>('ph-probe')
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('overview')
  const [cameraTrigger, setCameraTrigger] = useState(0)
  const [pumpActive, setPumpActive] = useState(true)
  const [blynkToken, setBlynkToken] = useState('')
  const [blynkLive, setBlynkLive] = useState(false)
  const [blynkStatus, setBlynkStatus] = useState<'idle' | 'ok' | 'err'>('idle')

  // Transport, metadata & staleness state
  const [transportMode, setTransportMode] = useState<TransportMode>('blynk')
  const [wsUrl, setWsUrl] = useState('ws://localhost:8080/telemetry')
  const [fallbackToBlynk, setFallbackToBlynk] = useState(true)
  const [lastPacketAt, setLastPacketAt] = useState<number | null>(null)
  const [lastSeq, setLastSeq] = useState<number | null>(null)
  const [lastRssi, setLastRssi] = useState<number | null>(null)
  const [droppedPackets, setDroppedPackets] = useState(0)
  const [seqGap, setSeqGap] = useState(0)
  const [nowTick, setNowTick] = useState(() => Date.now())

  // Signal-chain calibration, filter & pump guardrails
  const [filterEnabled, setFilterEnabled] = useState(true)
  const signalFilterRef = useRef(new SignalFilter(5))
  const [calibration, setCalibration] = useState<PhCalibrationProfile>(() =>
    loadCalibrationProfile()
  )
  const [lastPumpToggleAt, setLastPumpToggleAt] = useState<number | null>(null)
  const [pumpGuardrailMsg, setPumpGuardrailMsg] = useState<string | null>(null)

  // Sandbox drift & offline AI diagnostics
  const [sandboxDrift, setSandboxDrift] = useState(false)
  const [paused, setPaused] = useState(false)
  const [xrayMode, setXrayMode] = useState(false)
  const [explodeDepth, setExplodeDepth] = useState<0 | 0.5 | 1>(0)
  const [heatmapMode, setHeatmapMode] = useState(false)
  const [autoOrbit, setAutoOrbit] = useState(false)
  const [aiReport, setAiReport] = useState<DiagnosticReport | null>(null)
  const [aiLoading, setAiLoading] = useState(false)

  // Decoupled 3D Twin live state ref + pure render state
  const [liveDelta, setLiveDelta] = useState(0)
  const [highestVarianceNode, setHighestVarianceNode] = useState<ComponentId | null>(null)
  const prevParamsRef = useRef<WaterParams>(params)
  const lastSeqRef = useRef<number | null>(null)
  const pausedRef = useRef(paused)
  const filterEnabledRef = useRef(filterEnabled)
  useEffect(() => {
    pausedRef.current = paused
  }, [paused])
  useEffect(() => {
    filterEnabledRef.current = filterEnabled
  }, [filterEnabled])
  const liveStateRef = useRef<LiveTwinState>({
    params,
    pumpActive,
    delta: 0,
    isStale: false,
    highestVarianceNode: null,
  })

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 2000)
    return () => window.clearInterval(id)
  }, [])

  const ingestPacket = useCallback((packet: TelemetryPacket) => {
    if (pausedRef.current) return
    const filtered = filterEnabledRef.current
      ? signalFilterRef.current.push({
          ph: packet.ph,
          turbidity: packet.turbidity,
          temperature: packet.temperature,
        })
      : { ph: packet.ph, turbidity: packet.turbidity, temperature: packet.temperature }

    const prev = prevParamsRef.current
    const phDelta = Math.abs(filtered.ph - prev.ph) / 14
    const turbDelta = Math.abs(filtered.turbidity - prev.turbidity) / 1000
    const tempDelta = Math.abs(filtered.temperature - prev.temperature) / 45
    const maxDelta = Math.max(phDelta, turbDelta, tempDelta)
    const nextDelta = Math.min(1, maxDelta * 8)
    const highestNode: ComponentId | null =
      maxDelta < 0.01
        ? null
        : phDelta >= turbDelta && phDelta >= tempDelta
          ? 'ph-probe'
          : turbDelta >= tempDelta
            ? 'turbidity-probe'
            : 'temp-probe'

    prevParamsRef.current = filtered
    liveStateRef.current = {
      params: filtered,
      pumpActive: packet.pumpActive,
      delta: nextDelta,
      isStale: false,
      highestVarianceNode: highestNode,
    }

    setLiveDelta(nextDelta)
    setHighestVarianceNode(highestNode)
    setParams(filtered)
    setPumpActive(packet.pumpActive)
    setLastPacketAt(packet.received_at)
    const prevSeq = lastSeqRef.current
    if (prevSeq !== null && packet.seq > prevSeq + 1) {
      const gap = packet.seq - prevSeq - 1
      setSeqGap(gap)
      setDroppedPackets((d) => d + gap)
    } else {
      setSeqGap(0)
    }
    lastSeqRef.current = packet.seq
    setLastSeq(packet.seq)
    setLastRssi(packet.rssi)
    void appendTelemetryRecord(packet)
  }, [])

  // WebSocket/MQTT bridge transport with optional Blynk fallback
  useEffect(() => {
    if (!blynkLive || transportMode !== 'ws-mqtt') return
    let ws: WebSocket | null = null
    let closed = false
    try {
      ws = new WebSocket(wsUrl)
      ws.onmessage = (evt) => {
        try {
          const raw = JSON.parse(String(evt.data)) as Record<string, unknown>
          const pkt = parseV0V4Packet(raw, 'ws-mqtt')
          if (pkt) {
            ingestPacket(pkt)
            setBlynkStatus('ok')
          }
        } catch {
          // ignore malformed frame
        }
      }
      ws.onerror = () => {
        if (closed) return
        setBlynkStatus('err')
        if (fallbackToBlynk && blynkToken.trim()) {
          setTransportMode('blynk')
        }
      }
    } catch {
      /* handled by onerror */
    }
    return () => {
      closed = true
      ws?.close()
    }
  }, [blynkLive, transportMode, wsUrl, fallbackToBlynk, blynkToken, ingestPacket])

  // Sandbox synthetic drift generator
  useEffect(() => {
    if (!sandboxDrift) return
    let step = 0
    const id = window.setInterval(() => {
      step += 1
      const pkt = parseV0V4Packet(
        {
          V0: 7.1 + Math.sin(step * 0.35) * 2.4,
          V1: 45 + Math.abs(Math.cos(step * 0.25)) * 420,
          V2: 24 + Math.sin(step * 0.15) * 6,
          V3: 1.65,
          V4: pumpActive ? 1 : 0,
          seq: step,
          rssi: -58 - (step % 15),
        },
        'sandbox'
      )
      if (pkt) ingestPacket(pkt)
    }, 1200)
    return () => window.clearInterval(id)
  }, [sandboxDrift, pumpActive, ingestPacket])

  useEffect(() => {
    if (!blynkLive || transportMode !== 'blynk' || !blynkToken.trim()) {
      return
    }
    let cancelled = false
    const fetchBlynk = async () => {
      try {
        const res = await fetch(
          `https://blynk.cloud/external/api/get?token=${encodeURIComponent(blynkToken.trim())}&V0&V1&V2&V3&V4`
        )
        if (!res.ok) throw new Error('Blynk HTTP error')
        const data = (await res.json()) as Record<string, unknown>
        if (cancelled) return
        const pkt = parseV0V4Packet(data, 'blynk')
        if (pkt) ingestPacket(pkt)
        setBlynkStatus('ok')
      } catch {
        if (!cancelled) setBlynkStatus('err')
      }
    }
    void fetchBlynk()
    const id = window.setInterval(fetchBlynk, 3000)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [blynkLive, transportMode, blynkToken, ingestPacket])

  const telemetry = useMemo(
    () => computeSystemTelemetry(params, pumpActive),
    [params, pumpActive]
  )

  const linkHealth = useMemo(
    () =>
      evaluateLinkHealth(
        lastPacketAt,
        lastSeq,
        lastRssi,
        droppedPackets,
        seqGap,
        blynkStatus === 'err',
        nowTick
      ),
    [lastPacketAt, lastSeq, lastRssi, droppedPackets, seqGap, blynkStatus, nowTick]
  )

  const signalFlags = useMemo(
    () =>
      evaluateSignalFlags(
        Object.values(telemetry.channels).map((c) => ({
          name: c.shortName,
          amplifiedV: c.amplifiedV,
          adcCounts: c.adcCounts,
        }))
      ),
    [telemetry]
  )

  const deterministicFlags = useMemo(
    () =>
      runDeterministicDiagnostics(
        params,
        liveDelta,
        signalFlags,
        linkHealth
      ),
    [params, liveDelta, signalFlags, linkHealth]
  )

  const handleTogglePump = () => {
    const guard = evaluatePumpGuardrail(lastPumpToggleAt)
    if (!guard.canToggle) {
      setPumpGuardrailMsg(guard.reason)
      return
    }
    setPumpGuardrailMsg(null)
    setLastPumpToggleAt(Date.now())
    setPumpActive((p) => !p)
  }

  const handleExportCsv = async () => {
    const records = await getTelemetryHistory(2000)
    const csv = telemetryToCsv(records)
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `water-telemetry-${Date.now()}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleRunAiDiagnostics = async () => {
    setAiLoading(true)
    const report = await runOfflineDiagnostics(
      params,
      liveStateRef.current.delta,
      signalFlags,
      linkHealth
    )
    setAiReport(report)
    setAiLoading(false)
  }

  const handleSnapshotPng = () => {
    const canvas = document.querySelector('canvas')
    if (!canvas) return
    const url = canvas.toDataURL('image/png')
    const a = document.createElement('a')
    a.href = url
    a.download = `water-twin-${Date.now()}.png`
    a.click()
  }

  const activeChannel = telemetry.channels[selectedComponent]

  const handleCameraPreset = (preset: CameraPreset) => {
    setCameraPreset(preset)
    setCameraTrigger((t) => t + 1)
  }

  const statusBadgeClass =
    telemetry.waterQualityStatus.tone === 'optimal'
      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
      : telemetry.waterQualityStatus.tone === 'warning'
        ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
        : 'border-rose-500/40 bg-rose-500/10 text-rose-300'

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#05080F] text-slate-100 select-none">
      {/* 3D Digital Twin Canvas */}
      <div className="absolute inset-0">
        <Suspense
          fallback={
            <div className="flex h-full w-full items-center justify-center bg-[#05080F] text-xs font-mono tracking-widest text-[#00F0FF] uppercase">
              Initializing AETHER // OS 3D Lab Bay...
            </div>
          }
        >
          <WaterTwinScene
            params={params}
            telemetry={telemetry}
            selectedComponent={selectedComponent}
            onSelectComponent={setSelectedComponent}
            cameraPreset={cameraPreset}
            cameraTrigger={cameraTrigger}
            pumpActive={pumpActive}
            onTogglePump={handleTogglePump}
            liveStateRef={liveStateRef}
            isStale={linkHealth.isStale}
            highestVarianceNode={highestVarianceNode}
            xrayMode={xrayMode}
            explodeDepth={explodeDepth}
            heatmapMode={heatmapMode}
            autoOrbit={autoOrbit}
          />
        </Suspense>
      </div>

      {/* Top HUD Bar */}
      <header className="pointer-events-none absolute top-0 right-0 left-0 z-10 flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="pointer-events-auto flex items-center gap-3 rounded-2xl border border-slate-800/90 bg-[#080D1A]/85 px-4 py-2.5 backdrop-blur-md">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-cyan-500/30 bg-cyan-500/10 text-[#00F0FF]">
            <Droplets className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-wide text-slate-100">
              IoT Water Quality 3D Digital Twin
            </h1>
            <p className="text-[11px] text-slate-400">
              ESP32-WROOM-32 · 3-Probe Analog Front-End · Blynk Cloud
            </p>
          </div>
          <span
            className={`ml-2 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold tracking-wider uppercase ${statusBadgeClass}`}
          >
            {telemetry.waterQualityStatus.label}
          </span>
          {linkHealth.isStale && (
            <span className="rounded-full border border-amber-500/50 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-semibold tracking-wider text-amber-300 uppercase">
              STALE LINK
            </span>
          )}
          <span className="whitespace-nowrap rounded-full border border-slate-700 bg-[#05080F] px-2.5 py-1 font-mono text-[10px] leading-none text-slate-300">
            seq {lastSeq !== null ? `#${lastSeq}` : '—'} · {lastRssi !== null ? `${lastRssi} dBm` : '— dBm'}
          </span>
          {(signalFlags.amplifierClipping || signalFlags.adcSaturation) && (
            <span className="rounded-full border border-rose-500/50 bg-rose-500/15 px-2.5 py-0.5 text-[10px] font-semibold tracking-wider text-rose-300 uppercase">
              ADC CLIP
            </span>
          )}
        </div>

        <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl border border-slate-800/90 bg-[#080D1A]/85 p-1.5 backdrop-blur-md">
          <span className="flex items-center gap-1 px-2 text-[11px] font-medium text-slate-400">
            <Camera className="h-3.5 w-3.5 text-[#38BDF8]" />
            View
          </span>
          {(['overview', 'probes', 'pcb'] as CameraPreset[]).map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => handleCameraPreset(preset)}
              className={`rounded-xl px-3 py-1.5 text-xs font-medium capitalize transition ${
                cameraPreset === preset
                  ? 'bg-[#00F0FF]/15 text-[#00F0FF] ring-1 ring-[#00F0FF]/50'
                  : 'text-slate-300 hover:bg-slate-800/80'
              }`}
            >
              {preset === 'pcb' ? 'PCB & MCU' : preset}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setXrayMode((v) => !v)}
            className={`rounded-lg px-2 py-1 text-[10px] font-medium transition ${
              xrayMode ? 'bg-[#00F0FF]/20 text-[#00F0FF] ring-1 ring-[#00F0FF]/50' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            X-Ray
          </button>
          <button
            type="button"
            onClick={() => setExplodeDepth((d) => (d === 0 ? 0.5 : d === 0.5 ? 1 : 0))}
            className={`rounded-lg px-2 py-1 text-[10px] font-medium transition ${
              explodeDepth > 0 ? 'bg-[#00F0FF]/20 text-[#00F0FF] ring-1 ring-[#00F0FF]/50' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            Explode {explodeDepth > 0 ? `${Math.round(explodeDepth * 100)}%` : ''}
          </button>
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className={`rounded-lg px-2 py-1 text-[10px] font-medium transition ${
              paused ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/50' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            onClick={handleSnapshotPng}
            className="rounded-lg px-2 py-1 text-[10px] font-medium text-slate-300 transition hover:bg-slate-800"
          >
            Snapshot
          </button>
          <button
            type="button"
            onClick={() => setHeatmapMode((v) => !v)}
            className={`rounded-lg px-2 py-1 text-[10px] font-medium transition ${
              heatmapMode ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/50' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            Heatmap
          </button>
          <button
            type="button"
            onClick={() => setAutoOrbit((v) => !v)}
            className={`rounded-lg px-2 py-1 text-[10px] font-medium transition ${
              autoOrbit ? 'bg-[#00F0FF]/20 text-[#00F0FF] ring-1 ring-[#00F0FF]/50' : 'text-slate-300 hover:bg-slate-800'
            }`}
          >
            Orbit
          </button>
          <div className="mx-1 h-5 w-px bg-slate-800" />
          <button
            type="button"
            onClick={() =>
              setTransportMode((m) => (m === 'blynk' ? 'ws-mqtt' : 'blynk'))
            }
            className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 font-mono text-[10px] font-semibold text-[#00F0FF] hover:bg-cyan-500/20"
          >
            {transportMode === 'ws-mqtt' ? 'WS-MQTT' : 'BLYNK'}
          </button>
          <button
            type="button"
            onClick={() => setFallbackToBlynk((f) => !f)}
            className="rounded-lg border border-slate-700 bg-[#05080F] px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
          >
            Fallback: {fallbackToBlynk ? 'ON' : 'OFF'}
          </button>
          <input
            type="password"
            value={blynkToken}
            onChange={(e) => setBlynkToken(e.target.value)}
            placeholder="Blynk Token"
            className="w-28 rounded-lg border border-slate-800 bg-[#05080F] px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-[#00F0FF]/60 focus:outline-none"
          />
          <button
            type="button"
            disabled={!blynkToken.trim()}
            onClick={() => setBlynkLive((v) => !v)}
            className={`rounded-xl px-2.5 py-1.5 text-[11px] font-semibold tracking-wide transition disabled:opacity-40 ${
              blynkLive
                ? blynkStatus === 'err'
                  ? 'bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/50'
                  : 'bg-[#00F0FF]/20 text-[#00F0FF] ring-1 ring-[#00F0FF]/60'
                : 'bg-slate-800/70 text-slate-300 hover:bg-slate-800'
            }`}
          >
            {blynkLive ? (blynkStatus === 'err' ? 'BLYNK ERR' : 'LIVE BLYNK') : 'LIVE BLYNK'}
          </button>
          <div className="mx-1 h-5 w-px bg-slate-800" />
          <button
            type="button"
            onClick={handleTogglePump}
            className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition ${
              pumpActive
                ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40'
                : 'bg-slate-800/70 text-slate-400 hover:bg-slate-800'
            }`}
          >
            <Power className="h-3.5 w-3.5" />
            Pump {pumpActive ? 'ON' : 'OFF'}
          </button>
        </div>
      </header>

      {/* Left HUD: Live Telemetry Controls & Oscilloscope */}
      <aside className="hud-scroll pointer-events-auto absolute top-22 bottom-4 left-4 z-10 flex w-80 flex-col gap-3 overflow-y-auto rounded-2xl border border-cyan-500/20 bg-[#080D1A]/85 p-4 backdrop-blur-md">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-200 uppercase">
            <Sliders className="h-4 w-4 text-[#00F0FF]" />
            Live Water Telemetry
          </h2>
          <span className="font-mono text-[10px] text-cyan-400">SIMULATION</span>
        </div>

        {/* Quick Presets */}
        <div className="grid grid-cols-2 gap-1.5">
          {WATER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => setParams(preset.params)}
              className="rounded-xl border border-slate-800 bg-[#05080F]/80 px-2.5 py-2 text-left transition hover:border-[#38BDF8]/50 hover:bg-slate-900"
            >
              <div className="text-xs font-semibold text-slate-100">
                {PRESET_LABELS[preset.id] ?? preset.name}
              </div>
              <div className="text-[10px] text-slate-400">{preset.subtitle}</div>
            </button>
          ))}
        </div>

        {/* Sliders */}
        <div className="space-y-3 rounded-xl border border-slate-800/80 bg-[#05080F]/70 p-3">
          <div>
            <div className="mb-1 flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 text-slate-300">
                <Gauge className="h-3.5 w-3.5 text-[#38BDF8]" />
                pH Level
              </span>
              <span className="font-mono font-semibold text-[#00F0FF]">
                {params.ph.toFixed(1)} pH
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={14}
              step={0.1}
              value={params.ph}
              onChange={(e) =>
                setParams((prev) => ({ ...prev, ph: Number(e.target.value) }))
              }
              className="telemetry-slider w-full bg-slate-800"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 text-slate-300">
                <Waves className="h-3.5 w-3.5 text-[#38BDF8]" />
                Turbidity
              </span>
              <span className="font-mono font-semibold text-[#00F0FF]">
                {params.turbidity.toFixed(0)} NTU
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1000}
              step={5}
              value={params.turbidity}
              onChange={(e) =>
                setParams((prev) => ({ ...prev, turbidity: Number(e.target.value) }))
              }
              className="telemetry-slider w-full bg-slate-800"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 text-slate-300">
                <Thermometer className="h-3.5 w-3.5 text-[#38BDF8]" />
                Temperature
              </span>
              <span className="font-mono font-semibold text-[#00F0FF]">
                {params.temperature.toFixed(1)} °C
              </span>
            </div>
            <input
              type="range"
              min={5}
              max={50}
              step={0.5}
              value={params.temperature}
              onChange={(e) =>
                setParams((prev) => ({ ...prev, temperature: Number(e.target.value) }))
              }
              className="telemetry-slider w-full bg-slate-800"
            />
          </div>
        </div>

        {/* Oscilloscope Sparkline */}
        <OscilloscopeSparkline
          voltage={activeChannel.amplifiedV}
          turbidity={params.turbidity}
          ph={params.ph}
          label={activeChannel.shortName}
        />

        {/* Sandbox Drift & History Export */}
        <div className="flex items-center gap-2 rounded-xl border border-slate-800/90 bg-[#05080F]/90 p-2.5">
          <button
            type="button"
            onClick={() => setSandboxDrift((s) => !s)}
            className={`flex-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              sandboxDrift
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800'
            }`}
          >
            {sandboxDrift ? 'Stop Drift Sandbox' : 'Drift Sandbox'}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2.5 py-1.5 text-xs font-medium text-[#38BDF8] hover:bg-cyan-500/20"
          >
            <Download className="h-3.5 w-3.5" />
            CSV
          </button>
        </div>
      </aside>

      {/* Right HUD: Component Inspector & Blynk Virtual Pins */}
      <aside className="hud-scroll pointer-events-auto absolute top-22 right-4 bottom-4 z-10 flex w-84 flex-col gap-3 overflow-y-auto rounded-2xl border border-cyan-500/20 bg-[#080D1A]/85 p-4 backdrop-blur-md">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wider text-slate-200 uppercase">
            <Cpu className="h-4 w-4 text-[#00F0FF]" />
            Hardware Inspector
          </h2>
          <span className="text-[10px] text-slate-400">Click 3D Hotspots</span>
        </div>

        {/* Component Selector Pills */}
        <div className="grid grid-cols-5 gap-1">
          {COMPONENT_ORDER.map((id) => (
            <button
              key={id}
              type="button"
              onClick={() => setSelectedComponent(id)}
              className={`truncate rounded-lg px-1.5 py-1 text-center text-[10px] font-medium transition ${
                selectedComponent === id
                  ? 'bg-[#00F0FF]/15 text-[#00F0FF] ring-1 ring-[#00F0FF]/50'
                  : 'border border-slate-800 bg-[#05080F]/80 text-slate-400 hover:text-slate-200'
              }`}
            >
              {telemetry.channels[id].shortName}
            </button>
          ))}
        </div>

        {/* Active Component Card */}
        <div className="space-y-2.5 rounded-xl border border-cyan-500/20 bg-[#05080F]/85 p-3">
          <div>
            <div className="text-sm font-semibold text-slate-100">{activeChannel.name}</div>
            <div className="text-[11px] text-[#38BDF8]">{activeChannel.subtitle}</div>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg border border-slate-800 bg-[#080D1A] p-2">
              <div className="text-[10px] text-slate-400">Raw mV</div>
              <div className="font-mono text-xs font-semibold text-slate-100">
                {activeChannel.rawMv}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#080D1A] p-2">
              <div className="text-[10px] text-slate-400">Amp Out</div>
              <div className="font-mono text-xs font-semibold text-[#00F0FF]">
                {activeChannel.amplifiedV.toFixed(2)}V
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#080D1A] p-2">
              <div className="text-[10px] text-slate-400">12-bit ADC</div>
              <div className="font-mono text-xs font-semibold text-slate-100">
                {activeChannel.adcCounts}
              </div>
            </div>
          </div>

          <div className="space-y-1 text-[11px]">
            <div className="text-slate-400">
              <span className="font-medium text-slate-300">Stage:</span>{' '}
              {activeChannel.conditioningStage}
            </div>
            <div className="rounded bg-[#080D1A] px-2 py-1 font-mono text-[10px] text-cyan-300">
              {activeChannel.conversionFormula}
            </div>
            <p className="leading-relaxed text-slate-400">{activeChannel.description}</p>
          </div>
        </div>

        {/* Blynk Virtual Pin Readouts (V0 - V4) */}
        <div className="rounded-xl border border-slate-800/90 bg-[#05080F]/85 p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-slate-200 uppercase">
              <Radio className="h-3.5 w-3.5 text-[#00F0FF]" />
              Blynk Virtual Pins
            </span>
            <span className="font-mono text-[10px] text-slate-400">
              {linkHealth.statusLabel === 'ONLINE' ? 'LIVE' : 'STANDBY'}
            </span>
          </div>

          <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[10px]">
            <button
              type="button"
              onClick={() => setFilterEnabled((f) => !f)}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-300"
            >
              Filter: {filterEnabled ? 'MED' : 'RAW'}
            </button>
            <button
              type="button"
              onClick={() => {
                const next: PhCalibrationProfile = {
                  ...calibration,
                  mode: calibration.mode === '2-point' ? '3-point' : '2-point',
                  updatedAt: Date.now(),
                }
                setCalibration(next)
                saveCalibrationProfile(next)
              }}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-300"
            >
              Cal: {calibration.mode}
            </button>
          </div>

          {transportMode === 'ws-mqtt' && (
            <input
              type="text"
              value={wsUrl}
              onChange={(e) => setWsUrl(e.target.value)}
              placeholder="ws://localhost:8080/telemetry"
              className="mb-2 w-full rounded border border-slate-800 bg-[#080D1A] px-2 py-1 font-mono text-[10px] text-slate-200 focus:border-[#00F0FF] focus:outline-none"
            />
          )}

          {pumpGuardrailMsg && (
            <div className="mb-2 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] text-amber-300">
              {pumpGuardrailMsg}
            </div>
          )}

          <div className="mb-2 rounded-lg border border-slate-800 bg-[#080D1A] p-2 text-[10px]">
            <div className="mb-1 flex items-center justify-between">
              <span className="flex items-center gap-1 font-semibold text-cyan-300">
                <Bot className="h-3 w-3 text-[#00F0FF]" />
                Diagnostics ({aiReport?.provider ?? 'deterministic'})
              </span>
              <button
                type="button"
                onClick={handleRunAiDiagnostics}
                disabled={aiLoading}
                className="rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[#00F0FF] hover:bg-cyan-500/20 disabled:opacity-50"
              >
                {aiLoading ? 'Analyzing...' : 'Ask Ollama'}
              </button>
            </div>
            <div className="space-y-0.5 text-slate-300">
              {deterministicFlags.slice(0, 2).map((f) => (
                <div key={f.id} className="truncate">
                  <span
                    className={
                      f.severity === 'critical'
                        ? 'text-rose-400'
                        : f.severity === 'warning'
                          ? 'text-amber-300'
                          : 'text-emerald-400'
                    }
                  >
                    ●
                  </span>{' '}
                  {f.title}
                </div>
              ))}
              {aiReport?.aiSummary && (
                <p className="mt-1 border-t border-slate-800 pt-1 text-slate-300">
                  {aiReport.aiSummary}
                </p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#080D1A] px-2.5 py-1.5">
              <span className="font-mono text-slate-400">{PIN_CONTRACT.V0.pin} · {PIN_CONTRACT.V0.label}</span>
              <span className="font-mono font-semibold text-[#00F0FF]">
                {params.ph.toFixed(1)}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#080D1A] px-2.5 py-1.5">
              <span className="font-mono text-slate-400">{PIN_CONTRACT.V1.pin} · NTU</span>
              <span className="font-mono font-semibold text-[#00F0FF]">
                {params.turbidity.toFixed(0)}
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#080D1A] px-2.5 py-1.5">
              <span className="font-mono text-slate-400">{PIN_CONTRACT.V2.pin} · {PIN_CONTRACT.V2.label}</span>
              <span className="font-mono font-semibold text-[#00F0FF]">
                {params.temperature.toFixed(1)}°C
              </span>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#080D1A] px-2.5 py-1.5">
              <span className="font-mono text-slate-400">{PIN_CONTRACT.V3.pin} · {PIN_CONTRACT.V3.label}</span>
              <span className="font-mono font-semibold text-[#38BDF8]">
                {clampRailVoltage(activeChannel.amplifiedV).toFixed(2)}V
              </span>
            </div>
            <div className="col-span-2 flex items-center justify-between rounded-lg border border-slate-800 bg-[#080D1A] px-2.5 py-1.5">
              <span className="font-mono text-slate-400">{PIN_CONTRACT.V4.pin} · {PIN_CONTRACT.V4.label}</span>
              <span
                className={`font-mono font-semibold ${
                  pumpActive ? 'text-emerald-400' : 'text-slate-500'
                }`}
              >
                {pumpActive ? 'Relay FB: ON (1)' : 'Relay FB: OFF (0)'}
              </span>
            </div>
          </div>
        </div>
      </aside>
    </div>
  )
}

export default App
