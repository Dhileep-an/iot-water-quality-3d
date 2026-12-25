import { ContactShadows, Html, Line, OrbitControls, RoundedBox } from '@react-three/drei'
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { Suspense, type JSX, useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib'
import { GlbTwinLoader } from './GlbTwinLoader'

const USE_GLB_TWIN = import.meta.env.VITE_USE_GLB_TWIN === 'true'
import {
  computeWaterAppearance,
  type CameraPreset,
  type ComponentId,
  type SystemTelemetry,
  type WaterParams,
} from '../types'

export interface LiveTwinState {
  params: WaterParams
  pumpActive: boolean
  delta: number
  isStale: boolean
  highestVarianceNode: ComponentId | null
}

interface WaterTwinSceneProps {
  params: WaterParams
  telemetry: SystemTelemetry
  selectedComponent: ComponentId
  onSelectComponent: (id: ComponentId) => void
  cameraPreset: CameraPreset
  cameraTrigger: number
  pumpActive: boolean
  onTogglePump: () => void
  liveStateRef?: React.MutableRefObject<LiveTwinState>
  isStale?: boolean
  highestVarianceNode?: ComponentId | null
  xrayMode?: boolean
  explodedMode?: boolean
  explodeDepth?: number
  heatmapMode?: boolean
  autoOrbit?: boolean
}

interface CameraTargetConfig {
  position: [number, number, number]
  target: [number, number, number]
}

const HEX_RADIUS = 1.62
const WALL_THICKNESS = 0.08
const WATER_RADIUS = HEX_RADIUS - WALL_THICKNESS - 0.02
const HEX_ROTATION_Y = Math.PI / 6
const BASEPLATE_TOP_Y = -1.0
const PCB_REST_Y = BASEPLATE_TOP_Y + 0.22

const CAMERA_PRESETS: Record<CameraPreset, CameraTargetConfig> = {
  overview: {
    position: [3.0, 2.25, 3.8],
    target: [0.35, 0.25, 0],
  },
  probes: {
    position: [-1.45, 1.9, 3.6],
    target: [-1.45, 0.35, 0],
  },
  pcb: {
    position: [2.75, 2.25, 3.2],
    target: [2.55, 0.0, 0.05],
  },
}

const PROBE_POSITIONS = {
  ph: [-2.1, 0.35, 0.15] as [number, number, number],
  turbidity: [-1.42, 0.38, -0.18] as [number, number, number],
  temp: [-0.75, 0.35, 0.18] as [number, number, number],
}

function CameraRig({
  preset,
  trigger,
  autoOrbit = false,
}: {
  preset: CameraPreset
  trigger: number
  autoOrbit?: boolean
}) {
  const { camera } = useThree()
  const controlsRef = useRef<OrbitControlsImpl | null>(null)
  const desiredPos = useRef(new THREE.Vector3(...CAMERA_PRESETS.overview.position))
  const desiredTarget = useRef(new THREE.Vector3(...CAMERA_PRESETS.overview.target))
  const isAnimating = useRef(false)

  useEffect(() => {
    const cfg = CAMERA_PRESETS[preset]
    desiredPos.current.set(...cfg.position)
    desiredTarget.current.set(...cfg.target)
    isAnimating.current = true
  }, [preset, trigger])

  useFrame((_, delta) => {
    const controls = controlsRef.current
    if (!controls) return

    if (isAnimating.current) {
      const alpha = 1 - Math.exp(-5.5 * delta)
      camera.position.lerp(desiredPos.current, alpha)
      controls.target.lerp(desiredTarget.current, alpha)

      if (
        camera.position.distanceTo(desiredPos.current) < 0.03 &&
        controls.target.distanceTo(desiredTarget.current) < 0.03
      ) {
        isAnimating.current = false
      }
    }
    controls.update()
  })

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.07}
      autoRotate={autoOrbit}
      autoRotateSpeed={0.9}
      minDistance={2.4}
      maxDistance={13}
      minAzimuthAngle={-Math.PI * 0.45}
      maxAzimuthAngle={Math.PI * 0.45}
      maxPolarAngle={Math.PI / 2 - 0.04}
      onStart={() => {
        isAnimating.current = false
      }}
    />
  )
}

function SelectionHalo({
  visible,
  radius = 0.25,
  y = -0.5,
}: {
  visible: boolean
  radius?: number
  y?: number
}) {
  const ringRef = useRef<THREE.Mesh>(null)

  useFrame(({ clock }) => {
    if (!ringRef.current || !visible) return
    const s = 1 + Math.sin(clock.elapsedTime * 5) * 0.08
    ringRef.current.scale.set(s, s, 1)
  })

  if (!visible) return null

  return (
    <mesh ref={ringRef} position={[0, y, 0]} rotation={[-Math.PI / 2, 0, 0]}>
      <ringGeometry args={[radius * 0.78, radius, 36]} />
      <meshBasicMaterial color="#38BDF8" transparent opacity={0.9} side={THREE.DoubleSide} />
    </mesh>
  )
}

function HotspotBadge({
  label,
  selected,
  position,
  onClick,
}: {
  label: string
  selected: boolean
  position: [number, number, number]
  onClick: () => void
}) {
  return (
    <Html position={position} center distanceFactor={8} zIndexRange={[10, 0]}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          onClick()
        }}
        className={`cursor-pointer whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wide transition-all duration-150 select-none ${
          selected
            ? 'border-sky-300 bg-sky-500/90 text-slate-950 shadow-[0_0_14px_rgba(56,189,248,0.85)]'
            : 'border-slate-700/90 bg-slate-950/85 text-slate-200 hover:border-sky-400 hover:text-sky-300'
        }`}
      >
        {label}
      </button>
    </Html>
  )
}

function AnimatedWater({
  params,
  pumpActive,
  liveStateRef,
}: {
  params: WaterParams
  pumpActive: boolean
  liveStateRef?: React.MutableRefObject<LiveTwinState>
}) {
  const surfaceRef = useRef<THREE.Mesh>(null)
  const particlesRef = useRef<THREE.Points>(null)
  const bodyMatRef = useRef<THREE.MeshStandardMaterial>(null)

  const appearance = useMemo(() => computeWaterAppearance(params), [params])

  const { geometry, baseY } = useMemo(() => {
    const geom = new THREE.PlaneGeometry(2.68, 1.88, 28, 22)
    geom.rotateX(-Math.PI / 2)
    const posAttr = geom.attributes.position as THREE.BufferAttribute
    const yArr = new Float32Array(posAttr.count)
    for (let i = 0; i < posAttr.count; i++) {
      yArr[i] = posAttr.getY(i)
    }
    return { geometry: geom, baseY: yArr }
  }, [])

  // Suspended turbidity particulates inside the tank
  const particlePositions = useMemo(() => {
    const count = 220
    const arr = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      arr[i * 3] = (Math.random() - 0.5) * 2.45
      arr[i * 3 + 1] = (Math.random() - 0.5) * 1.45
      arr[i * 3 + 2] = (Math.random() - 0.5) * 1.65
    }
    return arr
  }, [])

  const turbidityRatio = Math.min(1, Math.max(0, params.turbidity / 1000))

  useFrame(({ clock }, delta) => {
    const t = clock.elapsedTime
    const live = liveStateRef?.current
    const activePump = live ? live.pumpActive : pumpActive
    const liveTurb = live ? live.params.turbidity : params.turbidity
    const liveDelta = live ? live.delta : 0
    const turbNorm = Math.min(1, Math.max(0, liveTurb / 1000))
    const turbulenceBoost = 1 + turbNorm * 0.9 + Math.min(1, liveDelta) * 1.4

    const waveSpeed = (activePump ? 3.8 : 1.7) * turbulenceBoost
    const waveAmp = (activePump ? 0.032 : 0.015) * (1 + Math.min(1, liveDelta) * 0.9)

    if (bodyMatRef.current) {
      bodyMatRef.current.emissiveIntensity = 0.08 + turbNorm * 0.18 + Math.min(1, liveDelta) * 0.35
    }

    if (surfaceRef.current) {
      const posAttr = geometry.attributes.position as THREE.BufferAttribute
      for (let i = 0; i < posAttr.count; i++) {
        const x = posAttr.getX(i)
        const z = posAttr.getZ(i)
        const wave =
          Math.sin(x * 3.1 + t * waveSpeed) * waveAmp +
          Math.cos(z * 3.6 + t * (waveSpeed * 0.85)) * (waveAmp * 0.75)
        posAttr.setY(i, baseY[i] + wave)
      }
      posAttr.needsUpdate = true
      geometry.computeVertexNormals()
    }

    if (particlesRef.current) {
      particlesRef.current.rotation.y += delta * (activePump ? 0.38 : 0.06) * turbulenceBoost
      const pGeom = particlesRef.current.geometry
      const drawCount = Math.max(24, Math.round(220 * (0.12 + turbNorm * 0.88)))
      pGeom.setDrawRange(0, drawCount)
      if (activePump) {
        const pAttr = pGeom.attributes.position as THREE.BufferAttribute
        for (let i = 0; i < drawCount; i++) {
          let y = pAttr.getY(i) + delta * (0.45 + (i % 5) * 0.08) * turbulenceBoost
          if (y > 0.72) y = -0.72
          pAttr.setY(i, y)
        }
        pAttr.needsUpdate = true
      }
    }
  })

  return (
    <group position={[-1.4, -0.05, 0]}>
      {/* Main translucent hexagonal water body */}
      <mesh position={[0, -0.05, 0]} rotation={[0, HEX_ROTATION_Y, 0]} renderOrder={2}>
        <cylinderGeometry args={[WATER_RADIUS, WATER_RADIUS, 1.56, 6]} />
        <meshStandardMaterial
          ref={bodyMatRef}
          color={appearance.hex}
          emissive={appearance.hex}
          emissiveIntensity={0.08}
          transparent
          opacity={appearance.opacity}
          roughness={0.18 + turbidityRatio * 0.45}
          metalness={0.05}
          depthWrite={false}
        />
      </mesh>

      {/* Bright Edge Meniscus Highlight */}
      <mesh position={[0, 0.725, 0]} rotation={[-Math.PI / 2, 0, Math.PI / 6]}>
        <ringGeometry args={[1.38, 1.44, 6]} />
        <meshBasicMaterial color="#38BDF8" transparent opacity={0.55} side={THREE.DoubleSide} />
      </mesh>
      {/* Animated wave top surface */}
      <mesh ref={surfaceRef} geometry={geometry} position={[0, 0.73, 0]} renderOrder={3}>
        <meshPhysicalMaterial
          color={appearance.hex}
          transparent
          opacity={Math.min(0.85, appearance.opacity + 0.25)}
          roughness={0.12}
          metalness={0.08}
          clearcoat={0.85}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>

      {/* Suspended particles driven by NTU */}
      {/* Animated volumetric caustics / light-ray projection on tank floor */}
      <mesh position={[0, -0.82, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={1}>
        <planeGeometry args={[2.56, 1.76]} />
        <meshBasicMaterial
          color={appearance.hex}
          transparent
          opacity={0.28 * appearance.beamIntensity}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>

      <points ref={particlesRef} position={[0, -0.05, 0]}>
        <bufferGeometry>
          <bufferAttribute
            attach="attributes-position"
            args={[particlePositions, 3]}
          />
        </bufferGeometry>
        <pointsMaterial
          color="#d6b984"
          size={0.02 + turbidityRatio * 0.032}
          transparent
          opacity={0.05 + turbidityRatio * 0.75}
          depthWrite={false}
        />
      </points>
    </group>
  )
}

function AcrylicTank({ xrayMode = false }: { xrayMode?: boolean }) {
  const frameColor = '#334155'
  const cornerPosts: [number, number][] = [
    [-1.42, -1.0],
    [1.42, -1.0],
    [-1.42, 1.0],
    [1.42, 1.0],
  ]

  return (
    <group position={[-1.4, 0, 0]}>
      {/* Base Tray */}
      <RoundedBox args={[2.96, 0.14, 2.12]} radius={0.03} position={[0, -0.97, 0]}>
        <meshStandardMaterial color="#0F172A" metalness={0.5} roughness={0.35} />
      </RoundedBox>

      {/* Beveled Hexagonal Glass Vessel */}
      <mesh position={[0, 0.02, 0]} rotation={[0, HEX_ROTATION_Y, 0]} renderOrder={4}>
        <cylinderGeometry args={[HEX_RADIUS, HEX_RADIUS, 1.92, 6]} />
        <meshPhysicalMaterial
          key={xrayMode ? 'xray' : 'solid'}
          color="#BAE6FD"
          transparent
          opacity={xrayMode ? 0.18 : 0.15}
          wireframe={xrayMode}
          roughness={0.06}
          metalness={0.04}
          ior={1.5}
          thickness={0.18}
          attenuationColor="#38BDF8"
          attenuationDistance={2.5}
          clearcoat={1}
          clearcoatRoughness={0.06}
          depthWrite={false}
        />
      </mesh>
      {/* Machined Dark-Slate Top Clamping Collar */}
      <mesh position={[0, 0.98, 0]} rotation={[-Math.PI / 2, 0, HEX_ROTATION_Y]}>
        <ringGeometry args={[HEX_RADIUS - 0.12, HEX_RADIUS + 0.06, 6]} />
        <meshStandardMaterial color="#1e2329" metalness={0.78} roughness={0.35} side={THREE.DoubleSide} />
      </mesh>

      {/* Bevelled silicone corner seams */}
      {cornerPosts.map(([x, z], idx) => (
        <mesh key={`seam-${idx}`} position={[x * 0.99, 0.02, z * 0.99]}>
          <cylinderGeometry args={[0.022, 0.022, 1.9, 8]} />
          <meshStandardMaterial color="#38BDF8" transparent opacity={0.22} roughness={0.3} />
        </mesh>
      ))}

      {/* Acrylic Lid Bridge / Probe Holder Rack */}
      <RoundedBox args={[2.1, 0.06, 0.56]} radius={0.015} position={[0, 1.01, 0]}>
        <meshPhysicalMaterial color="#38BDF8" transparent opacity={0.32} roughness={0.15} />
      </RoundedBox>
      {[-0.7, 0, 0.65].map((px, idx) => (
        <mesh key={`thumb-${idx}`} position={[px, 1.06, 0.22]}>
          <cylinderGeometry args={[0.032, 0.032, 0.05, 12]} />
          <meshStandardMaterial color="#94A3B8" metalness={0.85} roughness={0.25} />
        </mesh>
      ))}

      {/* Structural Top & Bottom Rim Bars */}
      <mesh position={[0, 0.99, 0.99]}>
        <boxGeometry args={[2.88, 0.05, 0.05]} />
        <meshStandardMaterial color={frameColor} metalness={0.7} roughness={0.25} />
      </mesh>
      <mesh position={[0, 0.99, -0.99]}>
        <boxGeometry args={[2.88, 0.05, 0.05]} />
        <meshStandardMaterial color={frameColor} metalness={0.7} roughness={0.25} />
      </mesh>
      <mesh position={[-1.42, 0.99, 0]}>
        <boxGeometry args={[0.05, 0.05, 2.02]} />
        <meshStandardMaterial color={frameColor} metalness={0.7} roughness={0.25} />
      </mesh>
      <mesh position={[1.42, 0.99, 0]}>
        <boxGeometry args={[0.05, 0.05, 2.02]} />
        <meshStandardMaterial color={frameColor} metalness={0.7} roughness={0.25} />
      </mesh>

      {/* Vertical Corner Posts */}
      {cornerPosts.map(([x, z], idx) => (
        <mesh key={idx} position={[x, 0.02, z]}>
          <boxGeometry args={[0.045, 1.96, 0.045]} />
          <meshStandardMaterial color={frameColor} metalness={0.7} roughness={0.28} />
        </mesh>
      ))}

      {/* Probe Mounting Bridge Bar */}
      <RoundedBox args={[2.6, 0.08, 0.65]} radius={0.02} position={[0, 1.05, 0.02]}>
        <meshStandardMaterial color="#1E293B" metalness={0.55} roughness={0.3} />
      </RoundedBox>
    </group>
  )
}

function TankPump({
  active,
  onToggle,
}: {
  active: boolean
  onToggle: () => void
}) {
  const rotorRef = useRef<THREE.Group>(null)
  const bubblesRef = useRef<THREE.Group>(null)
  const rippleRef = useRef<THREE.Mesh>(null)

  const bubbleSeeds = useMemo(
    () =>
      Array.from({ length: 14 }, (_, i) => ({
        offset: i * 0.45,
        x: (Math.sin(i * 2.3) * 0.11),
        z: (Math.cos(i * 1.9) * 0.11),
        speed: 0.9 + (i % 4) * 0.25,
      })),
    []
  )

  useFrame(({ clock }, delta) => {
    const t = clock.elapsedTime
    if (rotorRef.current && active) {
      rotorRef.current.rotation.y += delta * 14
    }

    if (bubblesRef.current) {
      bubblesRef.current.children.forEach((child, idx) => {
        const seed = bubbleSeeds[idx]
        if (!seed) return
        if (!active) {
          child.visible = false
          return
        }
        child.visible = true
        const cycle = ((t * seed.speed + seed.offset) % 1.35) / 1.35
        child.position.set(
          seed.x + Math.sin(t * 5 + seed.offset) * 0.025,
          0.25 + cycle * 1.25,
          seed.z + Math.cos(t * 4 + seed.offset) * 0.025
        )
        const s = 0.6 + (1 - cycle) * 0.6
        child.scale.setScalar(s)
      })
    }

    if (rippleRef.current) {
      if (!active) {
        rippleRef.current.visible = false
      } else {
        rippleRef.current.visible = true
        const pulse = (t * 1.4) % 1
        rippleRef.current.scale.setScalar(0.5 + pulse * 1.4)
        const mat = rippleRef.current.material as THREE.MeshBasicMaterial
        mat.opacity = (1 - pulse) * 0.55
      }
    }
  })

  return (
    <group
      position={[-0.45, -0.68, -0.58]}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation()
        onToggle()
      }}
    >
      {/* Pump Housing */}
      <RoundedBox args={[0.38, 0.34, 0.34]} radius={0.04}>
        <meshStandardMaterial color="#1E293B" metalness={0.6} roughness={0.3} />
      </RoundedBox>

      {/* Status LED on Pump */}
      <mesh position={[0.14, 0.1, 0.175]}>
        <sphereGeometry args={[0.025, 12, 12]} />
        <meshStandardMaterial
          color={active ? '#10B981' : '#64748B'}
          emissive={active ? '#10B981' : '#000000'}
          emissiveIntensity={active ? 2.4 : 0}
        />
      </mesh>

      {/* Discharge Nozzle */}
      <mesh position={[0, 0.24, 0]}>
        <cylinderGeometry args={[0.055, 0.07, 0.2, 16]} />
        <meshStandardMaterial color="#475569" metalness={0.75} roughness={0.25} />
      </mesh>

      {/* Spinning Impeller visible at top intake */}
      <group ref={rotorRef} position={[0, 0.34, 0]}>
        <mesh>
          <boxGeometry args={[0.14, 0.02, 0.025]} />
          <meshStandardMaterial color="#38BDF8" emissive="#0284C7" emissiveIntensity={0.6} />
        </mesh>
        <mesh rotation={[0, Math.PI / 2, 0]}>
          <boxGeometry args={[0.14, 0.02, 0.025]} />
          <meshStandardMaterial color="#38BDF8" emissive="#0284C7" emissiveIntensity={0.6} />
        </mesh>
      </group>

      {/* Rising Aeration Bubbles when V4 = ON */}
      <group ref={bubblesRef}>
        {bubbleSeeds.map((_, idx) => (
          <mesh key={idx}>
            <sphereGeometry args={[0.024, 10, 10]} />
            <meshStandardMaterial
              color="#7DD3FC"
              emissive="#38BDF8"
              emissiveIntensity={0.65}
              transparent
              opacity={0.75}
            />
          </mesh>
        ))}
      </group>

      {/* Surface Ripple Ring */}
      <mesh ref={rippleRef} position={[0, 1.38, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.14, 0.18, 28]} />
        <meshBasicMaterial color="#38BDF8" transparent opacity={0.4} side={THREE.DoubleSide} />
      </mesh>
    </group>
  )
}

function PhProbe({
  ph,
  selected,
  onSelect,
}: {
  ph: number
  selected: boolean
  onSelect: () => void
}) {
  const bulbColor = ph < 5.5 ? '#FB7185' : ph > 8.5 ? '#A78BFA' : '#00F0FF'

  const glassLathe = useMemo(() => {
    const pts = [
      new THREE.Vector2(0.015, -0.64),
      new THREE.Vector2(0.052, -0.58),
      new THREE.Vector2(0.052, -0.15),
      new THREE.Vector2(0.062, -0.12),
      new THREE.Vector2(0.062, 0.48),
      new THREE.Vector2(0.075, 0.52),
    ]
    return new THREE.LatheGeometry(pts, 24)
  }, [])

  return (
    <group
      position={PROBE_POSITIONS.ph}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation()
        onSelect()
      }}
    >
      {/* Strain-relief boot */}
      <mesh position={[0, 0.88, 0]}>
        <cylinderGeometry args={[0.032, 0.048, 0.14, 16]} />
        <meshStandardMaterial color="#0F172A" roughness={0.6} />
      </mesh>
      {/* Knurled BNC Connector Top */}
      <mesh position={[0, 0.72, 0]}>
        <cylinderGeometry args={[0.088, 0.088, 0.22, 16]} />
        <meshStandardMaterial color="#94A3B8" metalness={0.85} roughness={0.25} />
      </mesh>
      {/* Anodized Cyan Collar */}
      <mesh position={[0, 0.56, 0]}>
        <cylinderGeometry args={[0.105, 0.095, 0.09, 24]} />
        <meshStandardMaterial color="#0284C7" metalness={0.65} roughness={0.25} />
      </mesh>
      {/* Stepped Borosilicate Glass Body (LatheGeometry) */}
      <mesh geometry={glassLathe}>
        <meshPhysicalMaterial
          color="#BAE6FD"
          transparent
          opacity={0.48}
          roughness={0.08}
          clearcoat={1}
          ior={1.47}
        />
      </mesh>
      {/* Internal Coiled Ag/AgCl Silver Reference Wire */}
      <mesh position={[0, -0.02, 0]}>
        <cylinderGeometry args={[0.016, 0.016, 1.02, 16]} />
        <meshStandardMaterial color="#E2E8F0" metalness={0.92} roughness={0.15} />
      </mesh>
      {/* Glowing Hemispherical KCl Bulb Tip */}
      <mesh position={[0, -0.68, 0]}>
        <sphereGeometry args={[0.075, 24, 24]} />
        <meshStandardMaterial
          color={bulbColor}
          emissive={bulbColor}
          emissiveIntensity={selected ? 1.5 : 0.8}
          roughness={0.12}
        />
      </mesh>

      <SelectionHalo visible={selected} radius={0.22} y={-0.78} />
      <HotspotBadge
        label="pH Probe (V0)"
        selected={selected}
        position={[-0.12, 1.08, 0.1]}
        onClick={onSelect}
      />
    </group>
  )
}

function TurbidityProbe({
  turbidity,
  selected,
  onSelect,
}: {
  turbidity: number
  selected: boolean
  onSelect: () => void
}) {
  const beamRef = useRef<THREE.Mesh>(null)
  const norm = Math.min(1, Math.max(0, turbidity / 1000))
  const beamOpacity = 0.88 - norm * 0.72

  useFrame(({ clock }) => {
    if (!beamRef.current) return
    const pulse = 0.9 + Math.sin(clock.elapsedTime * 6) * 0.1
    beamRef.current.scale.set(1, pulse, pulse)
  })

  return (
    <group
      position={PROBE_POSITIONS.turbidity}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation()
        onSelect()
      }}
    >
      {/* Upper Sensor Housing */}
      <RoundedBox args={[0.24, 0.24, 0.18]} radius={0.03} position={[0, 0.68, 0]}>
        <meshStandardMaterial color="#0F172A" metalness={0.5} roughness={0.35} />
      </RoundedBox>
      {/* Upper Shaft */}
      <mesh position={[0, 0.15, 0]}>
        <cylinderGeometry args={[0.048, 0.048, 0.85, 20]} />
        <meshStandardMaterial color="#1E293B" metalness={0.55} roughness={0.3} />
      </mesh>
      {/* Fork Crossbar */}
      <RoundedBox args={[0.34, 0.11, 0.14]} radius={0.02} position={[0, -0.28, 0]}>
        <meshStandardMaterial color="#1E293B" metalness={0.5} roughness={0.35} />
      </RoundedBox>
      {/* Left Prong (IR Emitter) */}
      <RoundedBox args={[0.075, 0.42, 0.12]} radius={0.02} position={[-0.13, -0.52, 0]}>
        <meshStandardMaterial color="#0F172A" metalness={0.45} roughness={0.35} />
      </RoundedBox>
      {/* Right Prong (Phototransistor) */}
      <RoundedBox args={[0.075, 0.42, 0.12]} radius={0.02} position={[0.13, -0.52, 0]}>
        <meshStandardMaterial color="#0F172A" metalness={0.45} roughness={0.35} />
      </RoundedBox>
      {/* Emitter & Receiver Lenses */}
      <mesh position={[-0.088, -0.58, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.026, 0.026, 0.02, 16]} />
        <meshStandardMaterial color="#38BDF8" emissive="#38BDF8" emissiveIntensity={1.8} />
      </mesh>
      <mesh position={[0.088, -0.58, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.026, 0.026, 0.02, 16]} />
        <meshStandardMaterial
          color="#22D3EE"
          emissive="#22D3EE"
          emissiveIntensity={1.2 - norm * 0.85}
        />
      </mesh>
      {/* Optical Light Beam + Volumetric Scattering Haze */}
      <mesh ref={beamRef} position={[0, -0.58, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.015, 0.015, 0.175, 14]} />
        <meshBasicMaterial color="#00F0FF" transparent opacity={beamOpacity} />
      </mesh>
      <mesh position={[0, -0.58, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.042, 0.042, 0.17, 14]} />
        <meshBasicMaterial
          color="#38BDF8"
          transparent
          opacity={0.08 + norm * 0.28}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
        />
      </mesh>
      {/* Protective Metal Guard Cage Rings */}
      <mesh position={[0, -0.44, 0]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.16, 0.008, 8, 24]} />
        <meshStandardMaterial color="#64748B" metalness={0.8} roughness={0.25} />
      </mesh>

      <SelectionHalo visible={selected} radius={0.28} y={-0.78} />
      <HotspotBadge
        label="Turbidity Fork (V1)"
        selected={selected}
        position={[0, 1.38, -0.14]}
        onClick={onSelect}
      />
    </group>
  )
}

function TempProbe({
  temperature,
  selected,
  onSelect,
}: {
  temperature: number
  selected: boolean
  onSelect: () => void
}) {
  const heatNorm = Math.min(1, Math.max(0, (temperature - 5) / 45))
  const tipColor = useMemo(() => {
    const c = new THREE.Color('#38BDF8')
    const warm = new THREE.Color('#F97316')
    c.lerp(warm, heatNorm)
    return `#${c.getHexString()}`
  }, [heatNorm])

  return (
    <group
      position={PROBE_POSITIONS.temp}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation()
        onSelect()
      }}
    >
      {/* Ribbed Heat-Shrink Sleeve */}
      <mesh position={[0, 0.72, 0]}>
        <cylinderGeometry args={[0.055, 0.07, 0.22, 20]} />
        <meshStandardMaterial color="#0F172A" roughness={0.55} />
      </mesh>
      {/* Hexagonal Brass Mounting Nut */}
      <mesh position={[0, 0.57, 0]}>
        <cylinderGeometry args={[0.085, 0.085, 0.07, 6]} />
        <meshStandardMaterial color="#D97706" metalness={0.88} roughness={0.22} />
      </mesh>
      {/* Stepped Stainless-Steel 316L Sheath */}
      <mesh position={[0, -0.02, 0]}>
        <cylinderGeometry args={[0.038, 0.038, 1.32, 24]} />
        <meshStandardMaterial color="#CBD5E1" metalness={0.92} roughness={0.18} />
      </mesh>
      {/* Glowing Thermal Ring Band */}
      <mesh position={[0, -0.58, 0]} rotation={[Math.PI / 2, 0, 0]}>
        <torusGeometry args={[0.042, 0.008, 8, 24]} />
        <meshStandardMaterial color={tipColor} emissive={tipColor} emissiveIntensity={1.2} />
      </mesh>
      {/* Thermal Sensing Tip */}
      <mesh position={[0, -0.69, 0]}>
        <cylinderGeometry args={[0.04, 0.032, 0.14, 24]} />
        <meshStandardMaterial
          color={tipColor}
          emissive={tipColor}
          emissiveIntensity={selected ? 1.4 : 0.75}
          metalness={0.6}
          roughness={0.22}
        />
      </mesh>

      <SelectionHalo visible={selected} radius={0.2} y={-0.78} />
      <HotspotBadge
        label="Temp Probe (V2)"
        selected={selected}
        position={[0.14, 0.82, 0.14]}
        onClick={onSelect}
      />
    </group>
  )
}

function AmplifierPcb({
  selected,
  onSelect,
}: {
  selected: boolean
  onSelect: () => void
}) {
  const silkscreenTex = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#065F46'
      ctx.fillRect(0, 0, 256, 256)
      ctx.strokeStyle = '#34D399'
      ctx.lineWidth = 4
      ctx.strokeRect(8, 8, 240, 240)
      ctx.fillStyle = '#E2E8F0'
      ctx.font = 'bold 24px monospace'
      ctx.fillText('TL072', 20, 42)
      ctx.font = '16px monospace'
      ctx.fillText('0-3.3V AFE', 20, 68)
      ctx.fillText('V3 OUT', 170, 232)
    }
    const tex = new THREE.CanvasTexture(canvas)
    tex.needsUpdate = true
    return tex
  }, [])

  return (
    <group
      position={[1.72, PCB_REST_Y, 0.1]}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation()
        onSelect()
      }}
    >
      {/* Standoff Pillars */}
      {[
        [-0.52, -0.1, -0.45],
        [0.52, -0.1, -0.45],
        [-0.52, -0.1, 0.45],
        [0.52, -0.1, 0.45],
      ].map(([x, y, z], i) => (
        <mesh key={i} position={[x, y, z]}>
          <cylinderGeometry args={[0.028, 0.028, 0.22, 12]} />
          <meshStandardMaterial color="#D97706" metalness={0.8} roughness={0.25} />
        </mesh>
      ))}

      {/* Low-Profile CNC-Machined Anodized Aluminum Tray + Side Cooling Fins */}
      <RoundedBox args={[1.34, 0.08, 1.18]} radius={0.02} position={[0, -0.05, 0]}>
        <meshStandardMaterial color="#1E293B" metalness={0.82} roughness={0.28} />
      </RoundedBox>
      {[-0.4, -0.2, 0, 0.2, 0.4].map((fz, i) => (
        <mesh key={`fin-${i}`} position={[0, -0.05, fz]}>
          <boxGeometry args={[1.4, 0.05, 0.04]} />
          <meshStandardMaterial color="#475569" metalness={0.85} roughness={0.25} />
        </mesh>
      ))}
      {/* Glowing #00F0FF Frosted Acrylic Under-Plate */}
      <RoundedBox args={[1.38, 0.025, 1.22]} radius={0.01} position={[0, -0.1, 0]}>
        <meshBasicMaterial color="#00F0FF" transparent opacity={0.45} />
      </RoundedBox>

      {/* PCB Substrate with CanvasTexture Silkscreen */}
      <RoundedBox args={[1.22, 0.06, 1.08]} radius={0.015}>
        <meshStandardMaterial
          map={silkscreenTex}
          color="#065F46"
          metalness={0.25}
          roughness={0.45}
          emissive={selected ? '#047857' : '#000000'}
          emissiveIntensity={0.4}
        />
      </RoundedBox>

      {/* 3 Input Screw Terminals (from pH, NTU, Temp) */}
      {[-0.3, 0, 0.3].map((zPos, i) => (
        <mesh key={i} position={[-0.48, 0.075, zPos]}>
          <boxGeometry args={[0.14, 0.09, 0.16]} />
          <meshStandardMaterial color="#0284C7" roughness={0.35} />
        </mesh>
      ))}

      {/* 2 Signal Conditioning TL072 Op-Amp ICs with 8 Metallic Legs */}
      {[-0.2, 0.22].map((zPos, i) => (
        <group key={i} position={[0, 0.06, zPos]}>
          <mesh>
            <boxGeometry args={[0.24, 0.055, 0.18]} />
            <meshStandardMaterial color="#0F172A" roughness={0.4} metalness={0.3} />
          </mesh>
          {[-0.08, -0.025, 0.025, 0.08].map((lx, li) => (
            <group key={li}>
              <mesh position={[lx, -0.015, 0.1]}>
                <boxGeometry args={[0.018, 0.025, 0.03]} />
                <meshStandardMaterial color="#CBD5E1" metalness={0.9} roughness={0.2} />
              </mesh>
              <mesh position={[lx, -0.015, -0.1]}>
                <boxGeometry args={[0.018, 0.025, 0.03]} />
                <meshStandardMaterial color="#CBD5E1" metalness={0.9} roughness={0.2} />
              </mesh>
            </group>
          ))}
        </group>
      ))}
      {/* SMD Resistor/Capacitor Arrays */}
      {[-0.36, -0.12, 0.12, 0.36].map((zPos, i) => (
        <mesh key={`smd-${i}`} position={[-0.24, 0.042, zPos]}>
          <boxGeometry args={[0.05, 0.02, 0.03]} />
          <meshStandardMaterial color="#D97706" metalness={0.5} roughness={0.35} />
        </mesh>
      ))}

      {/* Gain Trimmer Potentiometers */}
      {[-0.25, 0, 0.25].map((zPos, i) => (
        <group key={i} position={[0.28, 0.07, zPos]}>
          <mesh>
            <boxGeometry args={[0.1, 0.08, 0.1]} />
            <meshStandardMaterial color="#2563EB" roughness={0.35} />
          </mesh>
          <mesh position={[0, 0.045, 0]}>
            <cylinderGeometry args={[0.025, 0.025, 0.02, 12]} />
            <meshStandardMaterial color="#FBBF24" metalness={0.85} roughness={0.2} />
          </mesh>
        </group>
      ))}

      {/* Copper Output Traces */}
      {[-0.26, 0, 0.26].map((zPos, i) => (
        <mesh key={i} position={[0.45, 0.036, zPos]}>
          <boxGeometry args={[0.26, 0.012, 0.022]} />
          <meshStandardMaterial color="#38BDF8" emissive="#0284C7" emissiveIntensity={0.8} />
        </mesh>
      ))}

      <SelectionHalo visible={selected} radius={0.82} y={-0.16} />
      <HotspotBadge
        label="Amplifier PCB (0–3.3V)"
        selected={selected}
        position={[0, 0.56, -0.18]}
        onClick={onSelect}
      />
    </group>
  )
}

function Esp32Module({
  pumpActive,
  selected,
  onSelect,
}: {
  pumpActive: boolean
  selected: boolean
  onSelect: () => void
}) {
  const ledRef = useRef<THREE.Mesh>(null)

  const shieldTex = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 256
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#CBD5E1'
      ctx.fillRect(0, 0, 256, 256)
      ctx.strokeStyle = '#64748B'
      ctx.lineWidth = 6
      ctx.strokeRect(10, 10, 236, 236)
      ctx.fillStyle = '#334155'
      ctx.font = 'bold 26px monospace'
      ctx.fillText('ESP-WROOM-32', 26, 118)
      ctx.font = '18px monospace'
      ctx.fillText('Wi-Fi + BLE', 62, 152)
    }
    const tex = new THREE.CanvasTexture(canvas)
    tex.needsUpdate = true
    return tex
  }, [])

  useFrame(({ clock }) => {
    if (!ledRef.current) return
    const mat = ledRef.current.material as THREE.MeshStandardMaterial
    mat.emissiveIntensity = 1.1 + Math.sin(clock.elapsedTime * 5) * 0.8
  })

  return (
    <group
      position={[3.42, PCB_REST_Y, 0.1]}
      onClick={(e: ThreeEvent<MouseEvent>) => {
        e.stopPropagation()
        onSelect()
      }}
    >
      {/* Standoffs */}
      {[
        [-0.46, -0.1, -0.34],
        [0.46, -0.1, -0.34],
        [-0.46, -0.1, 0.34],
        [0.46, -0.1, 0.34],
      ].map(([x, y, z], i) => (
        <mesh key={i} position={[x, y, z]}>
          <cylinderGeometry args={[0.026, 0.026, 0.22, 12]} />
          <meshStandardMaterial color="#D97706" metalness={0.8} roughness={0.25} />
        </mesh>
      ))}

      {/* 15° Raked Matte-Slate Wedge Dock + External RP-SMA Wi-Fi Stub Antenna */}
      <group rotation={[0.26, 0, 0]}>
        <RoundedBox args={[1.22, 0.12, 0.92]} radius={0.02} position={[0, -0.06, 0]}>
          <meshStandardMaterial color="#0F172A" metalness={0.55} roughness={0.4} />
        </RoundedBox>
        {/* Glowing Cyan Status Light-Pipe Bar on Front Bezel */}
        <mesh position={[0, -0.06, 0.465]}>
          <boxGeometry args={[0.9, 0.022, 0.02]} />
          <meshBasicMaterial color="#00F0FF" />
        </mesh>
        {/* External Knurled Brass-Base RP-SMA Wi-Fi Stub Antenna */}
        <group position={[0.48, 0.22, -0.34]}>
          <mesh position={[0, -0.18, 0]}>
            <cylinderGeometry args={[0.035, 0.035, 0.08, 12]} />
            <meshStandardMaterial color="#D97706" metalness={0.88} roughness={0.22} />
          </mesh>
          <mesh>
            <cylinderGeometry args={[0.018, 0.024, 0.36, 12]} />
            <meshStandardMaterial color="#0F172A" roughness={0.45} />
          </mesh>
        </group>
      </group>

      {/* ESP32 DevKit Carrier PCB */}
      <RoundedBox args={[1.12, 0.06, 0.82]} radius={0.015}>
        <meshStandardMaterial
          color="#0F172A"
          metalness={0.35}
          roughness={0.4}
          emissive={selected ? '#1E3A8A' : '#000000'}
          emissiveIntensity={0.45}
        />
      </RoundedBox>

      {/* ESP-WROOM-32 Laser-Etched Metal RF Shield Can */}
      <RoundedBox args={[0.48, 0.09, 0.46]} radius={0.01} position={[0.14, 0.075, 0]}>
        <meshStandardMaterial map={shieldTex} color="#CBD5E1" metalness={0.9} roughness={0.2} />
      </RoundedBox>
      {/* Tactile EN & BOOT Buttons */}
      {[-0.14, 0.14].map((zPos, i) => (
        <mesh key={`btn-${i}`} position={[-0.36, 0.055, zPos]}>
          <cylinderGeometry args={[0.025, 0.025, 0.03, 12]} />
          <meshStandardMaterial color="#E2E8F0" metalness={0.7} roughness={0.25} />
        </mesh>
      ))}

      {/* PCB Meander Wi-Fi Antenna Section */}
      <mesh position={[0.46, 0.04, 0]}>
        <boxGeometry args={[0.16, 0.025, 0.44]} />
        <meshStandardMaterial color="#1E293B" roughness={0.5} />
      </mesh>
      <mesh position={[0.46, 0.056, 0]}>
        <boxGeometry args={[0.12, 0.008, 0.36]} />
        <meshStandardMaterial color="#F59E0B" metalness={0.8} roughness={0.25} />
      </mesh>

      {/* Micro-USB / USB-C Port */}
      <mesh position={[-0.5, 0.065, 0]}>
        <boxGeometry args={[0.14, 0.065, 0.2]} />
        <meshStandardMaterial color="#94A3B8" metalness={0.85} roughness={0.22} />
      </mesh>

      {/* Pin Header Rows */}
      {[-0.35, 0.35].map((zPos, i) => (
        <mesh key={i} position={[-0.08, 0.055, zPos]}>
          <boxGeometry args={[0.82, 0.05, 0.06]} />
          <meshStandardMaterial color="#1E293B" roughness={0.5} />
        </mesh>
      ))}

      {/* Telemetry Status LED */}
      <mesh ref={ledRef} position={[-0.32, 0.065, -0.22]}>
        <sphereGeometry args={[0.028, 12, 12]} />
        <meshStandardMaterial color="#38BDF8" emissive="#38BDF8" emissiveIntensity={1.6} />
      </mesh>

      {/* V4 Pump Relay Indicator LED */}
      <mesh position={[-0.32, 0.065, 0.22]}>
        <sphereGeometry args={[0.028, 12, 12]} />
        <meshStandardMaterial
          color={pumpActive ? '#10B981' : '#475569'}
          emissive={pumpActive ? '#10B981' : '#000000'}
          emissiveIntensity={pumpActive ? 1.8 : 0}
        />
      </mesh>

      <SelectionHalo visible={selected} radius={0.76} y={-0.16} />
      <HotspotBadge
        label="ESP32 MCU (Wi-Fi)"
        selected={selected}
        position={[0.12, 0.56, 0.18]}
        onClick={onSelect}
      />
    </group>
  )
}

function SignalFlowDots({
  curve,
  color,
  count = 4,
  speed = 0.55,
  active = true,
  boosted = false,
}: {
  curve: THREE.CatmullRomCurve3
  color: string
  count?: number
  speed?: number
  active?: boolean
  boosted?: boolean
}) {
  const groupRef = useRef<THREE.Group>(null)

  const linePoints = useMemo(() => curve.getPoints(44), [curve])

  useFrame(({ clock }) => {
    if (!groupRef.current) return
    const t = clock.elapsedTime * (boosted ? speed * 1.45 : speed)
    groupRef.current.children.forEach((child, idx) => {
      if (!active) {
        child.visible = false
        return
      }
      child.visible = true
      const u = (t + idx / count) % 1
      const pos = curve.getPointAt(u)
      child.position.copy(pos)
    })
  })

  return (
    <group>
      <Line
        points={linePoints}
        color={color}
        lineWidth={boosted ? 2.4 : 1.6}
        transparent
        opacity={boosted ? 0.78 : 0.42}
      />
      <group ref={groupRef}>
        {Array.from({ length: count }, (_, idx) => (
          <mesh key={idx}>
            <sphereGeometry args={[boosted ? 0.048 : 0.032, 10, 10]} />
            <meshBasicMaterial color={color} />
          </mesh>
        ))}
      </group>
    </group>
  )
}

function SignalHarness({
  pumpActive,
  highlightSignalChain,
}: {
  pumpActive: boolean
  highlightSignalChain: boolean
}) {
  const curves = useMemo(() => {
    const phToAmp = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-2.1, 1.15, 0.15),
      new THREE.Vector3(-1.3, 1.42, -0.35),
      new THREE.Vector3(0.25, 0.6, -0.25),
      new THREE.Vector3(1.24, -0.17, -0.2),
    ])

    const turbToAmp = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-1.42, 1.15, -0.18),
      new THREE.Vector3(-0.65, 1.32, -0.12),
      new THREE.Vector3(0.45, 0.45, 0.05),
      new THREE.Vector3(1.24, -0.17, 0.1),
    ])

    const tempToAmp = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.75, 1.15, 0.18),
      new THREE.Vector3(-0.15, 1.2, 0.35),
      new THREE.Vector3(0.55, 0.35, 0.36),
      new THREE.Vector3(1.24, -0.17, 0.4),
    ])

    const ampToEsp = [
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(2.3, -0.21, -0.16),
        new THREE.Vector3(2.6, -0.12, -0.16),
        new THREE.Vector3(2.9, -0.21, -0.16),
      ]),
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(2.3, -0.21, 0.1),
        new THREE.Vector3(2.6, -0.12, 0.1),
        new THREE.Vector3(2.9, -0.21, 0.1),
      ]),
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(2.3, -0.21, 0.36),
        new THREE.Vector3(2.6, -0.12, 0.36),
        new THREE.Vector3(2.9, -0.21, 0.36),
      ]),
    ]

    // V4 pump command wire from ESP32 GPIO26 back to tank pump
    const espToPump = new THREE.CatmullRomCurve3([
      new THREE.Vector3(3.1, -0.18, 0.32),
      new THREE.Vector3(2.0, -0.42, -0.78),
      new THREE.Vector3(0.35, -0.58, -0.78),
      new THREE.Vector3(-0.45, -0.68, -0.58),
    ])

    return { phToAmp, turbToAmp, tempToAmp, ampToEsp, espToPump }
  }, [])

  return (
    <group>
      <SignalFlowDots curve={curves.phToAmp} color="#00F0FF" count={5} speed={0.48} boosted={highlightSignalChain} />
      <SignalFlowDots curve={curves.turbToAmp} color="#38BDF8" count={5} speed={0.52} boosted={highlightSignalChain} />
      <SignalFlowDots curve={curves.tempToAmp} color="#F59E0B" count={5} speed={0.45} boosted={highlightSignalChain} />

      {curves.ampToEsp.map((c, idx) => (
        <SignalFlowDots key={idx} curve={c} color="#00F0FF" count={4} speed={0.85} boosted={highlightSignalChain} />
      ))}

      <SignalFlowDots
        curve={curves.espToPump}
        color={pumpActive ? '#10B981' : '#334155'}
        count={4}
        speed={0.62}
        active={pumpActive}
      />
    </group>
  )
}

function LabBenchBase() {
  const breadboardTex = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 512
    canvas.height = 256
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#0D1526'
      ctx.fillRect(0, 0, 512, 256)
      ctx.fillStyle = '#04070D'
      for (let x = 16; x < 512; x += 24) {
        for (let y = 16; y < 256; y += 24) {
          ctx.beginPath()
          ctx.arc(x, y, 2.4, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    }
    const tex = new THREE.CanvasTexture(canvas)
    tex.wrapS = THREE.RepeatWrapping
    tex.wrapT = THREE.RepeatWrapping
    tex.repeat.set(3, 1.5)
    tex.needsUpdate = true
    return tex
  }, [])

  return (
    <group position={[0.45, -1.08, 0]}>
      {/* Industrial Anodized Aluminum Baseplate */}
      <RoundedBox args={[8.6, 0.16, 3.8]} radius={0.04}>
        <meshStandardMaterial map={breadboardTex} color="#1e2329" metalness={0.78} roughness={0.38} />
      </RoundedBox>
      {/* Dark Lab Bench Surface */}
      <mesh position={[0, -0.14, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[28, 28]} />
        <meshStandardMaterial color="#14181e" roughness={0.85} metalness={0.15} />
      </mesh>
      {/* Brushed-Aluminum Extrusion Rails */}
      <mesh position={[0, 0.085, 1.72]}>
        <boxGeometry args={[8.2, 0.024, 0.09]} />
        <meshStandardMaterial color="#94A3B8" metalness={0.9} roughness={0.18} />
      </mesh>
      <mesh position={[0, 0.085, -1.72]}>
        <boxGeometry args={[8.2, 0.024, 0.09]} />
        <meshStandardMaterial color="#94A3B8" metalness={0.9} roughness={0.18} />
      </mesh>
      {/* Cable-Routing Grommets */}
      {[-0.2, 1.4, 2.8].map((x, idx) => (
        <mesh key={`grommet-${idx}`} position={[x, 0.085, -1.1]} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.06, 0.095, 20]} />
          <meshStandardMaterial color="#38BDF8" metalness={0.6} roughness={0.3} />
        </mesh>
      ))}
      {/* Glowing #00F0FF Ambient Floor Strips */}
      <mesh position={[0, -0.1, 1.98]}>
        <boxGeometry args={[8.6, 0.015, 0.04]} />
        <meshBasicMaterial color="#00F0FF" transparent opacity={0.55} />
      </mesh>
      <mesh position={[0, -0.1, -1.98]}>
        <boxGeometry args={[8.6, 0.015, 0.04]} />
        <meshBasicMaterial color="#00F0FF" transparent opacity={0.55} />
      </mesh>
      {/* Corner Socket-Head Bolts */}
      {[
        [-4.05, 0.095, -1.65],
        [4.05, 0.095, -1.65],
        [-4.05, 0.095, 1.65],
        [4.05, 0.095, 1.65],
      ].map(([bx, by, bz], idx) => (
        <mesh key={`bolt-${idx}`} position={[bx, by, bz]}>
          <cylinderGeometry args={[0.045, 0.045, 0.03, 6]} />
          <meshStandardMaterial color="#CBD5E1" metalness={0.9} roughness={0.2} />
        </mesh>
      ))}
      {/* Four Adjustable Rubber Leveling Feet */}
      {[
        [-3.9, -0.14, -1.6],
        [3.9, -0.14, -1.6],
        [-3.9, -0.14, 1.6],
        [3.9, -0.14, 1.6],
      ].map(([fx, fy, fz], idx) => (
        <mesh key={`foot-${idx}`} position={[fx, fy, fz]}>
          <cylinderGeometry args={[0.12, 0.14, 0.12, 16]} />
          <meshStandardMaterial color="#0F172A" roughness={0.85} />
        </mesh>
      ))}
      {/* Curved Sci-Fi Wet-Lab Bulkhead Wall with Vertical Ribs (FrontSide culled from behind) */}
      <mesh position={[0, 1.6, -3.4]} rotation={[0, Math.PI, 0]}>
        <cylinderGeometry args={[7.2, 7.2, 5.2, 32, 1, true, -Math.PI * 0.35, Math.PI * 0.7]} />
        <meshStandardMaterial color="#0A1224" metalness={0.45} roughness={0.65} side={THREE.FrontSide} />
      </mesh>
      {[-3.2, -1.6, 0, 1.6, 3.2].map((rx, idx) => (
        <mesh key={`rib-${idx}`} position={[rx, 1.6, -3.1]}>
          <boxGeometry args={[0.08, 4.8, 0.12]} />
          <meshStandardMaterial color="#1E293B" metalness={0.7} roughness={0.35} />
        </mesh>
      ))}
      {/* Horizontal Glowing #00F0FF Accent Strips */}
      <mesh position={[0, 2.75, -3.05]}>
        <boxGeometry args={[7.4, 0.025, 0.04]} />
        <meshBasicMaterial color="#00F0FF" transparent opacity={0.65} />
      </mesh>
      <mesh position={[0, 0.45, -3.05]}>
        <boxGeometry args={[7.4, 0.025, 0.04]} />
        <meshBasicMaterial color="#00F0FF" transparent opacity={0.45} />
      </mesh>
      {/* Radial Floor Glow Disc */}
      <mesh position={[0, -0.115, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[5.8, 48]} />
        <meshBasicMaterial color="#00F0FF" transparent opacity={0.45} />
      </mesh>
      {/* Three Concentric Segmented Glowing Cyan Orbital Rings */}
      {[4.8, 5.6, 6.4].map((r, idx) => (
        <mesh key={`orb-${idx}`} position={[0, -0.1, 0]} rotation={[-Math.PI / 2, 0, idx * 0.4]}>
          <ringGeometry args={[r, r + 0.05, 64, 1, 0, Math.PI * 1.65]} />
          <meshBasicMaterial color="#00F0FF" transparent opacity={0.26 - idx * 0.05} side={THREE.DoubleSide} />
        </mesh>
      ))}
      {/* Dual Angled Volumetric Light Cones */}
      <mesh position={[-2.4, 1.8, 0]} rotation={[0, 0, -0.35]}>
        <coneGeometry args={[2.2, 4.6, 24, 1, true]} />
        <meshBasicMaterial
          color="#38BDF8"
          transparent
          opacity={0.045}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <mesh position={[2.4, 1.8, 0]} rotation={[0, 0, 0.35]}>
        <coneGeometry args={[2.2, 4.6, 24, 1, true]} />
        <meshBasicMaterial
          color="#00F0FF"
          transparent
          opacity={0.045}
          blending={THREE.AdditiveBlending}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <gridHelper args={[18, 28, '#1E293B', '#0F172A']} position={[0, -0.11, 0]} />
    </group>
  )
}

export function WaterTwinScene({
  params,
  selectedComponent,
  onSelectComponent,
  cameraPreset,
  cameraTrigger,
  pumpActive,
  onTogglePump,
  liveStateRef,
  isStale = false,
  highestVarianceNode = null,
  xrayMode = false,
  explodedMode = false,
  explodeDepth,
  heatmapMode = false,
  autoOrbit = false,
}: WaterTwinSceneProps): JSX.Element {
  const oledTex = useMemo(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 256
    canvas.height = 128
    const ctx = canvas.getContext('2d')
    if (ctx) {
      ctx.fillStyle = '#030712'
      ctx.fillRect(0, 0, 256, 128)
      ctx.strokeStyle = '#00F0FF'
      ctx.lineWidth = 3
      ctx.strokeRect(4, 4, 248, 120)
      ctx.fillStyle = '#00F0FF'
      ctx.font = 'bold 20px monospace'
      ctx.fillText(`pH ${params.ph.toFixed(2)}  ${params.temperature.toFixed(1)}C`, 16, 44)
      ctx.fillStyle = '#38BDF8'
      ctx.fillText(`NTU ${params.turbidity.toFixed(0)}  ${pumpActive ? 'PUMP ON' : 'IDLE'}`, 16, 82)
      ctx.fillStyle = '#94A3B8'
      ctx.font = '14px monospace'
      ctx.fillText('AETHER // OS OLED', 16, 110)
    }
    const tex = new THREE.CanvasTexture(canvas)
    tex.needsUpdate = true
    return tex
  }, [params.ph, params.turbidity, params.temperature, pumpActive])

  useEffect(() => {
    return () => {
      oledTex.dispose()
    }
  }, [oledTex])
  return (
    <div className="h-full w-full">
      <Canvas
        shadows
        dpr={[1, 2]}
        gl={{ preserveDrawingBuffer: true }}
        camera={{ position: CAMERA_PRESETS.overview.position, fov: 42, near: 0.1, far: 100 }}
      >
        <color attach="background" args={['#11151b']} />
        <fog attach="fog" args={['#11151b', 12, 26]} />

        <ambientLight intensity={0.7} />
        <directionalLight position={[6, 9, 6]} intensity={2.4} color="#E0F2FE" />
        <directionalLight position={[-5, 4, -5]} intensity={1.1} color="#FDE68A" />
        <pointLight position={[-2.5, 2.8, 2.5]} intensity={1.1} color="#E2E8F0" />
        <pointLight position={[3.5, 2.2, -2.5]} intensity={0.9} color="#38BDF8" />

        {/* Overhead Dual-Strip Studio LED Lights */}
        <group position={[0.4, 2.35, 0]}>
          <mesh position={[0, 0, -0.55]}>
            <boxGeometry args={[5.2, 0.04, 0.09]} />
            <meshStandardMaterial color="#E0F2FE" emissive="#38BDF8" emissiveIntensity={2.2} />
          </mesh>
          <mesh position={[0, 0, 0.55]}>
            <boxGeometry args={[5.2, 0.04, 0.09]} />
            <meshStandardMaterial color="#E0F2FE" emissive="#00F0FF" emissiveIntensity={2.0} />
          </mesh>
        </group>

        <CameraRig preset={cameraPreset} trigger={cameraTrigger} autoOrbit={autoOrbit} />

        {USE_GLB_TWIN ? (
          <Suspense fallback={null}>
            <GlbTwinLoader
              url="/models/water-twin-smoke.glb"
              explodeDepth={explodeDepth ?? (explodedMode ? 1 : 0)}
            />
          </Suspense>
        ) : (
          <>
            <LabBenchBase />
            {/* 0.96" Benchtop OLED Status Display */}
            <group position={[1.72, -0.94, 1.52]} rotation={[-0.35, 0, 0]}>
              <RoundedBox args={[0.72, 0.36, 0.05]} radius={0.01}>
                <meshStandardMaterial color="#0F172A" metalness={0.5} roughness={0.4} />
              </RoundedBox>
              <mesh position={[0, 0, 0.028]}>
                <planeGeometry args={[0.64, 0.3]} />
                <meshStandardMaterial
                  map={oledTex}
                  emissive="#FFFFFF"
                  emissiveMap={oledTex}
                  emissiveIntensity={1.4}
                  roughness={0.25}
                />
              </mesh>
            </group>

            <ContactShadows
              position={[0.45, -0.99, 0]}
              opacity={0.45}
              scale={12}
              blur={2.2}
              far={4}
              color="#020617"
            />
            <AcrylicTank xrayMode={xrayMode} />
            <AnimatedWater params={params} pumpActive={pumpActive} liveStateRef={liveStateRef} />
            <TankPump active={pumpActive} onToggle={onTogglePump} />

            {/* Strictly 3 submerged probes (no DO sensor) — dimmed when STALE LINK */}
            <group
              position={[0, (explodeDepth ?? (explodedMode ? 1 : 0)) * 0.45, 0]}
              scale={isStale ? 0.96 : 1}
            >
              <PhProbe
                ph={params.ph}
                selected={selectedComponent === 'ph-probe' || highestVarianceNode === 'ph-probe'}
                onSelect={() => onSelectComponent('ph-probe')}
              />
              <TurbidityProbe
                turbidity={params.turbidity}
                selected={selectedComponent === 'turbidity-probe' || highestVarianceNode === 'turbidity-probe'}
                onSelect={() => onSelectComponent('turbidity-probe')}
              />
              <TempProbe
                temperature={params.temperature}
                selected={selectedComponent === 'temp-probe' || highestVarianceNode === 'temp-probe'}
                onSelect={() => onSelectComponent('temp-probe')}
              />
            </group>

            {/* Signal Amplifier PCB + ESP32 MCU */}
            <group position={[0, (explodeDepth ?? (explodedMode ? 1 : 0)) * 0.55, 0]}>
              <AmplifierPcb
                selected={selectedComponent === 'amplifier-pcb' || highestVarianceNode === 'amplifier-pcb'}
                onSelect={() => onSelectComponent('amplifier-pcb')}
              />
              <Esp32Module
                pumpActive={pumpActive}
                selected={selectedComponent === 'esp32-mcu' || highestVarianceNode === 'esp32-mcu'}
                onSelect={() => onSelectComponent('esp32-mcu')}
              />
            </group>

            {/* Animated Signal Flow Traces */}
            <SignalHarness
              pumpActive={pumpActive}
              highlightSignalChain={
                heatmapMode ||
                cameraPreset === 'probes' ||
                cameraPreset === 'pcb' ||
                selectedComponent === 'amplifier-pcb'
              }
            />
          </>
        )}
      </Canvas>
    </div>
  )
}
