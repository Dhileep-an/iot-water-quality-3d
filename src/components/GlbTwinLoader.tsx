import { useGLTF } from '@react-three/drei'
import { useEffect, type JSX } from 'react'
import * as THREE from 'three'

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
  url = '/models/water-twin-v2.glb',
  explodeDepth = 0,
}: {
  url?: string
  explodeDepth?: number
}): JSX.Element {
  const gltf = useGLTF(url, true)

  useEffect(() => {
    const nodes = gltf.nodes as unknown as GlbTwinNodes
    if (nodes.amp_pcb_layers) {
      nodes.amp_pcb_layers.position.y = explodeDepth * 0.55
    }
    if (nodes.esp32_shield_layers) {
      nodes.esp32_shield_layers.position.y = explodeDepth * 0.55
    }
  }, [gltf.nodes, explodeDepth])

  useEffect(() => {
    return () => {
      gltf.scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh
          mesh.geometry?.dispose()
          if (Array.isArray(mesh.material)) {
            mesh.material.forEach((m) => m.dispose())
          } else {
            mesh.material?.dispose()
          }
        }
      })
    }
  }, [gltf.scene])

  return <primitive object={gltf.scene} />
}
