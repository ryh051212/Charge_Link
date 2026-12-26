"""在 Blender 工厂场景生成米制、Z 向上的车桩套件，导出标准 Y 向上 GLB。"""

import math
from pathlib import Path
import sys

import bmesh
import bpy
from mathutils import Vector

OUT = Path(sys.argv[sys.argv.index("--") + 1])
OUT.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.unit_settings.system = 'METRIC'
parts = {}


def material(name, color, metal=0, rough=0.35):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    node = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    rgba = tuple((int(color[i:i+2], 16) / 255) ** 2.2 for i in (0, 2, 4)) + (1,)
    mat.diffuse_color = rgba
    node.inputs["Base Color"].default_value = rgba
    node.inputs["Metallic"].default_value = metal
    node.inputs["Roughness"].default_value = rough
    return mat


def finish(group, bevel=0):
    obj = bpy.context.object
    if bevel:
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        mod = obj.modifiers.new('倒角', 'BEVEL')
        mod.width, mod.segments, mod.harden_normals = bevel, 3, True
        bpy.ops.object.modifier_apply(modifier=mod.name)
    parts.setdefault(group, []).append(obj)
    return obj


def box(group, pos, size, bevel=0, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=pos, rotation=rot)
    bpy.context.object.dimensions = size
    return finish(group, bevel)


def cylinder(group, pos, radius, length, axis='X', bevel=0, segments=24):
    rot = {'X': (0, math.pi/2, 0), 'Y': (math.pi/2, 0, 0), 'Z': (0, 0, 0)}
    bpy.ops.mesh.primitive_cylinder_add(vertices=segments, radius=radius, depth=length,
                                      location=pos, rotation=rot[axis])
    return finish(group, bevel)


def line(group, a, b, radius):
    direction = Vector(b) - Vector(a)
    obj = cylinder(group, (Vector(a)+Vector(b))/2, radius, direction.length, 'Z', segments=8)
    obj.rotation_euler = direction.to_track_quat('Z', 'Y').to_euler()


def shell(group, sections):
    # 从前保险杠向车尾放样，断面依次为纵距、半宽、底边高、顶高及顶面半宽。
    vertices, faces = [], []
    for y, w, lo, hi, roof in sections:
        edge = min(.075, (hi-lo)*.28)
        half = [(w*.92, lo), (w, lo+edge), (w, lo+2*edge),
                ((roof+w)/2, hi-edge), (roof, hi-edge*.22), (roof*.6, hi)]
        ring = half + [(-x, z) for x, z in reversed(half)]
        start, count = len(vertices), len(ring)
        vertices.extend((x, y, z) for x, z in ring)
        if start:
            for i in range(count):
                a, b = start+i, start+(i+1)%count
                faces.append((a-count, b-count, b, a))
    faces.extend([tuple(range(count)), tuple(range(start, start+count))])
    mesh = bpy.data.meshes.new(group)
    mesh.from_pydata(vertices, [], faces)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(group, mesh)
    bpy.context.collection.objects.link(obj)
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    return finish(group)


def car():
    paint = 'EV_Paint'
    black = 'EV_Trim'
    alloy = 'EV_Alloy'
    body = shell(paint, [
        (-2.19,.67,.24,.62,.61), (-2.13,.83,.19,.72,.72), (-1.94,.93,.16,.78,.8),
        (-1.49,.955,.15,.86,.84), (-1.13,.94,.15,.91,.845), (-.55,.925,.15,.94,.835),
        (.45,.92,.15,.96,.84), (1.39,.96,.15,.99,.85), (1.93,.94,.17,.97,.83),
        (2.12,.85,.22,.92,.76), (2.18,.73,.27,.86,.68)])
    for axle in (-1.39, 1.39):
        cutter = cylinder('cut', (0,axle,.34), .378, 2.4, segments=36)
        bpy.context.view_layer.objects.active = body
        mod = body.modifiers.new('轮拱', 'BOOLEAN')
        mod.operation, mod.object = 'DIFFERENCE', cutter
        bpy.ops.object.modifier_apply(modifier=mod.name)
        bpy.data.objects.remove(cutter, do_unlink=True)
    del parts['cut']
    shell('EV_Glass', [
        (-1.3,.79,.87,.925,.71), (-1.12,.838,.88,1.015,.755),
        (-.49,.843,.9,1.414,.677), (-.32,.843,.91,1.461,.66),
        (.36,.842,.92,1.48,.664), (.75,.844,.93,1.453,.657),
        (1.46,.84,.94,1.2,.72), (1.93,.777,.942,.996,.71)])
    for s in (-1, 1):
        for axle in (-1.39, 1.39):
            cylinder(black, (.839*s,axle,.34), .34, .225, bevel=.035, segments=36)
            cylinder(alloy, (.95*s,axle,.34), .244, .018, bevel=.008)
            cylinder(black, (.96*s,axle,.34), .219, .016)
            cylinder(alloy, (.97*s,axle,.34), .067, .028, bevel=.008)
            for i in range(10):
                angle = i*math.pi/5
                box(alloy, (.971*s,axle+.143*math.cos(angle),.34+.143*math.sin(angle)),
                    (.018,.178,.032), rot=(angle+.19,0,0))
        line(black, (.848*s,-1.17,.9), (.85*s,1.79,.965), .022)
        line(paint, (.812*s,-1.19,.932), (.69*s,-.412,1.405), .036)
        line(paint, (.69*s,-.412,1.405), (.665*s,.744,1.432), .036)
        line(paint, (.665*s,.744,1.432), (.817*s,1.74,.99), .048)
        line(black, (.85*s,.046,.935), (.699*s,.125,1.442), .051)
        line(black, (.85*s,1.07,.966), (.748*s,.96,1.343), .023)
        box(black, (.925*s,0,.214), (.05,1.97,.09), .021)
        line(black, (.925*s,.04,.23), (.918*s,.04,.854), .009)
        for y in (-.136,.935):
            box(alloy, (.93*s,y,.762), (.035,.164,.028), .012)
        line(black, (.82*s,-.887,.94), (1.006*s,-.853,1.016), .031)
        box(paint, (1.025*s,-.871,1.033), (.224,.15,.117), .049)
        box('EV_Glass', (1.025*s,-.803,1.033), (.181,.024,.085), .01)
        box(black, (.625*s,-2.115,.628), (.473,.103,.122), .04, (0,0,s*.24))
        box('EV_DRL', (.625*s,-2.173,.645), (.428,.027,.039), .011, (0,0,s*.24))
        box('EV_DRL', (.818*s,-2.125,.589), (.031,.023,.121), .009)
        box('EV_Tail', (.768*s,2.152,.734), (.212,.041,.081), .015, (0,0,-s*.39))
    box(black, (0,-2.151,.294), (1.39,.119,.156), .057)
    box(alloy, (0,-2.212,.268), (1.105,.016,.021))
    box(black, (0,2.136,.323), (1.38,.116,.129), .05)
    box(black, (0,2.176,.722), (1.393,.056,.129), .027)
    box('EV_Tail', (0,2.212,.745), (1.394,.022,.037), .01)
    for end in (-1,1):
        box(black, (0,2.196*end,.48), (.485,.06,.175), .024)
        box('EV_Plate', (0,2.23*end,.48), (.442,.018,.138), .008)
    cylinder(black, (.946,1.88,.725), .084, .041)
    cylinder(alloy, (.97,1.88,.725), .058, .022)


def charger():
    case, frame, status = 'DC_Case', 'DC_Frame', 'DC_Status'
    box(frame, (0,0,.078), (.88,.676,.156), .044)
    box(case, (0,0,.944), (.734,.53,1.636), .084)
    box(frame, (0,0,1.786), (.746,.553,.16), .055)
    box(status, (0,0,1.792), (.76,.567,.081), .039)
    box(case, (0,0,1.866), (.751,.562,.107), .051)
    box(frame, (0,-.259,1.16), (.569,.079,1.087), .039)
    box('DC_Display', (0,-.303,1.25), (.437,.021,.299), .01)
    box(status, (0,-.317,1.251), (.343,.009,.045))
    box(case, (-.092,-.318,1.343), (.161,.012,.018))
    box(case, (.1,-.318,1.16), (.138,.012,.014))
    for y in (-.31,.27):
        line('DC_Logo', (.044,y,1.631), (-.053,y,1.531), .021)
        line('DC_Logo', (-.063,y,1.532), (.059,y,1.532), .02)
        line('DC_Logo', (.047,y,1.535), (-.034,y,1.435), .021)
    cylinder('DC_Warning', (.141,-.307,.933), .069, .036, 'Y')
    cylinder('DC_Stop', (.141,-.341,.933), .046, .056, 'Y', .01)
    box('DC_Display', (-.104,-.299,.929), (.19,.028,.127), .014)
    for i in range(3):
        box(case, (-.132+.026*i,-.316,.928), (.011,.007,.028+i*.02))
    cylinder(frame, (.395,0,.93), .115, .126, bevel=.016)
    cylinder(frame, (.376,.075,1.323), .067, .116)
    for s in (-1,1):
        for i in range(9):
            box(frame, (.367*s,0,.372+.048*i), (.011,.323,.018))
        cylinder(frame, (.83*s,0,.375), .081, .75, 'Z', .021)
        cylinder(frame, (.83*s,0,.035), .129, .07, 'Z', .015)
        for z in (.476,.634):
            cylinder('DC_Warning', (.83*s,0,z), .085, .092, 'Z')


car()
charger()
finishes = {
    'EV_Paint': ('ffffff',.34,.24), 'EV_Glass': ('203954',.53,.135),
    'EV_Trim': ('151c27',.07,.62), 'EV_Alloy': ('c3d0df',.69,.23),
    'EV_Plate': ('70dc94',), 'EV_Tail': ('ff263c',), 'EV_DRL': ('e4f8ff',),
    'DC_Frame': ('182632',.21,.48), 'DC_Case': ('e8eef4',.22,.33),
    'DC_Display': ('355773',.21,.17), 'DC_Status': ('ffffff',),
    'DC_Logo': ('52e7ce',), 'DC_Warning': ('ffba2d',), 'DC_Stop': ('f63831',),
}
# 按部件合并，网页端每种材质只需一次实例绘制。
for name, objects in parts.items():
    bpy.ops.object.select_all(action='DESELECT')
    for obj in objects:
        obj.select_set(True)
    current = objects[0]
    bpy.context.view_layer.objects.active = current
    if len(objects) > 1:
        bpy.ops.object.join()
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    current.name = current.data.name = name
    current.data.materials.append(material(name, *finishes[name]))

bpy.ops.export_scene.gltf(filepath=str(OUT / 'ev-kit.glb'), export_format='GLB', export_yup=True)
for obj in bpy.context.scene.objects:
    obj.location = (0, 2.82, .22) if obj.name.startswith('DC_') else (0, 0, .31)
bpy.ops.object.select_all(action='DESELECT')
bpy.ops.wm.save_as_mainfile(filepath=str(OUT / 'ChargeLink-EV.blend'))
