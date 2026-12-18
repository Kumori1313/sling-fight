"""Rebuild the original game models with Blender in background mode."""
from pathlib import Path
import bpy

OUTPUT = Path(__file__).resolve().parents[1] / "public" / "models"


def material(name, color, metallic=0.05, emission=0.0):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color, 1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*color, 1)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = 0.45
    shader.inputs["Emission Color"].default_value = (*color, 1)
    shader.inputs["Emission Strength"].default_value = emission
    return mat


def solid(name, center, size, mat, parent=None, bevel=0.035):
    bpy.ops.mesh.primitive_cube_add(size=2)
    obj = bpy.context.object
    obj.name = name
    obj.scale = size
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if bevel:
        fillet = obj.modifiers.new("Edge bevel", "BEVEL")
        fillet.width = bevel
        fillet.segments = 2
        obj.modifiers.new("Normals", "WEIGHTED_NORMAL")
    obj.parent = parent
    obj.location = center
    obj.data.materials.append(mat)
    return obj


def pivot(name, center):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    obj.location = center
    return obj


def export(name):
    bpy.ops.export_scene.gltf(filepath=str(OUTPUT / f"{name}.glb"), export_format="GLB", export_apply=True)


def build_runner():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    graphite = material("Graphite", (0.033, 0.052, 0.069), 0.22)
    alloy = material("Ceramic", (0.25, 0.35, 0.39), 0.30)
    trim = material("Suit accent", (0.60, 0.86, 0.19), 0.08, 0.22)
    glass = material("Visor", (0.05, 0.77, 0.85), 0.28, 1.15)
    solid("Torso", (0, 0, 0.29), (0.29, 0.17, 0.30), graphite, bevel=0.105)
    solid("Breastplate", (0, -0.16, 0.36), (0.23, 0.055, 0.21), trim, bevel=0.047)
    solid("Chest indicator", (0, -0.22, 0.40), (0.062, 0.015, 0.040), glass, bevel=0.013)
    solid("Harness", (0, 0.17, 0.32), (0.19, 0.097, 0.21), alloy)
    solid("Belt", (0, 0, 0.012), (0.23, 0.16, 0.093), alloy)
    solid("Helmet", (0, 0, 0.75), (0.167, 0.155, 0.18), graphite, bevel=0.073)
    solid("Face shield", (0, -0.139, 0.77), (0.142, 0.032, 0.063), glass, bevel=0.027)
    solid("Helmet crest", (0, 0.015, 0.903), (0.068, 0.087, 0.021), trim, bevel=0.018)
    for sign, side in [(-1, "L"), (1, "R")]:
        arm = pivot("Arm" + side, (sign * 0.31, 0, 0.49))
        solid("Shoulder", (sign * 0.038, 0, -0.035), (0.106, 0.127, 0.111), trim, arm, 0.044)
        solid("Sleeve", (sign * 0.054, 0, -0.185), (0.080, 0.081, 0.136), graphite, arm)
        solid("Gauntlet", (sign * 0.054, 0, -0.34), (0.085, 0.10, 0.114), alloy, arm)
        solid("Web projector", (sign * 0.054, -0.08, -0.34), (0.051, 0.035, 0.052), glass, arm, 0.017)
        solid("Glove", (sign * 0.054, 0, -0.47), (0.073, 0.083, 0.062), graphite, arm)
        leg = pivot("Leg" + side, (sign * 0.145, 0, -0.047))
        solid("Thigh", (0, 0, -0.196), (0.12, 0.12, 0.218), graphite, leg, 0.048)
        solid("Knee", (0, -0.082, -0.389), (0.09, 0.065, 0.088), trim, leg, 0.024)
        solid("Shin", (0, 0, -0.563), (0.094, 0.092, 0.17), alloy, leg)
        solid("Boot", (0, -0.07, -0.75), (0.111, 0.161, 0.091), graphite, leg)
    export("runner")


def build_beacon():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    graphite = material("Beacon housing", (0.09, 0.17, 0.23), 0.3)
    green = material("Beacon light", (0.42, 0.73, 0.12), 0.12, 0.55)
    solid("Base plate", (0, 0, 0.12), (1.3, 1.05, 0.12), graphite, bevel=0.1)
    solid("Foot", (0, 0, 0.51), (0.69, 0.68, 0.39), graphite, bevel=0.12)
    solid("Mast", (0, 0, 1.56), (0.15, 0.15, 1.1), graphite)
    solid("Beacon", (0, 0, 2.47), (0.39, 0.39, 0.16), green, bevel=0.09)
    solid("Crossbar", (0, 0, 1.86), (0.86, 0.12, 0.10), graphite)
    export("relay-beacon")


OUTPUT.mkdir(parents=True, exist_ok=True)
build_runner()
build_beacon()
