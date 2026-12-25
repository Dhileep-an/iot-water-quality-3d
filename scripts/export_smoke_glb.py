"""
Headless Blender export helper for iot-water-quality-3d (.glb).
Usage:
  blender --background --python scripts/export_smoke_glb.py -- public/models/water-twin-smoke.glb
"""
import sys
import bpy

REQUIRED_NODES = [
    "tank_vessel",
    "water_volume",
    "probe_ph",
    "probe_turbidity",
    "probe_temp",
    "amp_dock_base",
    "amp_pcb_layers",
    "esp32_dock_base",
    "esp32_shield_layers",
]


def main() -> None:
    argv = sys.argv
    out_path = argv[argv.index("--") + 1] if "--" in argv else "public/models/water-twin-smoke.glb"

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0

    for name in REQUIRED_NODES:
        bpy.ops.object.empty_add(type="PLAIN_AXES", location=(0.0, 0.0, 0.0))
        obj = bpy.context.active_object
        obj.name = name

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)

    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_draco_mesh_compression_enable=True,
        export_apply=True,
    )


if __name__ == "__main__":
    main()
