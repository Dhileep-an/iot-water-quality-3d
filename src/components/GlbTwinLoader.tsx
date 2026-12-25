import { useGLTF } from '@react-three/drei'
import { useEffect, useMemo, useRef, type JSX } from 'react'
import * as THREE from 'three'
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js'

/**
 * Blender -> GLB Export Checklist:
 * - Coordinate system: Y-up, +Z forward, meters (1 unit = 1 m)
 * - Apply all transforms (Ctrl+A -> All Transforms) before export
 * - Bake AO + PBR roughness/metallic into a single 2K texture atlas where possible
 * - Enable Draco or Meshopt compression
 * - Required named nodes:
 *   - tank_vessel, water_volume
 *   - probe_ph, probe_turbidity, probe_temp
 *   - amp_dock_base, amp_pcb_layers (for Explode 0% / 50% / 100%)
 *   - esp32_dock_base, esp32_shield_layers
 */
export interface GlbTwinNodes {
  tank_vessel?: THREE.Object3D
  water_volume?: THREE.Object3D
  probe_ph?: THREE.Object3D
  probe_turbidity?: THREE.Object3D
  probe_temp?: THREE.Object3D
  amp_dock_base?: THREE.Object3D
  amp_pcb_layers?: THREE.Object3D
  esp32_dock_base?: THREE.Object3D
  esp32_shield_layers?: THREE.Object3D
}

export function GlbTwinLoader({
  url = '/models/water-twin-smoke.glb',
  explodeDepth = 0,
}: {
  url?: string
  explodeDepth?: number
}): JSX.Element {
  const gltf = useGLTF(url, true)
  const clonedScene = useMemo(() => clone(gltf.scene), [gltf.scene])
  const restingYRef = useRef<Map<string, number>>(new Map())

  useEffect(() => {
    const resting = new Map<string, number>()
    for (const key of ['amp_pcb_layers', 'esp32_shield_layers'] as const) {
      const obj = clonedScene.getObjectByName(key)
      if (obj) {
        resting.set(key, obj.position.y)
      }
    }
    restingYRef.current = resting
  }, [clonedScene])

  useEffect(() => {
    for (const key of ['amp_pcb_layers', 'esp32_shield_layers'] as const) {
      const obj = clonedScene.getObjectByName(key)
      const baseY = restingYRef.current.get(key)
      if (obj && baseY !== undefined) {
        obj.position.y = baseY + explodeDepth * 0.55
      }
    }
  }, [clonedScene, explodeDepth])

  useEffect(() => {
    // Only dispose per-instance cloned materials/textures; keep shared useGLTF geometries cached
    const clonedMats: THREE.Material[] = []
    clonedScene.traverse((obj: THREE.Object3D) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh
        if (Array.isArray(mesh.material)) {
          mesh.material = mesh.material.map((m) => {
            const c = m.clone()
            clonedMats.push(c)
            return c
          })
        } else if (mesh.material) {
          const c = mesh.material.clone()
          clonedMats.push(c)
          mesh.material = c
        }
      }
    })
    return () => {
      clonedMats.forEach((m) => m.dispose())
    }
  }, [clonedScene])

  return <primitive object={clonedScene} />
}
