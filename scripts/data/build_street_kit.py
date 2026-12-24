"""用 Blender 生成魏都街景模板。所有顶点以米为单位，树形与灯具为示意。"""

import math
import random
import sys
from pathlib import Path

import bpy
from mathutils import Vector

out = Path(sys.argv[sys.argv.index('--') + 1])
out.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.unit_settings.system = 'METRIC'
rng = random.Random(2412)


class Part:
    """合并同一实例的分枝与叶团，面色存到顶点，减少网页绘制次数。"""

    def __init__(self):
        self.vertices = []
        self.faces = []
        self.colors = []

    def face(self, points, tint, gain=1):
        self.faces.append(points)
        self.colors.append(tuple(min(1, (v / 255) ** 2.2 * gain) for v in tint) + (1,))

    def stem(self, a, b, r, end_r, color, sides=7):
        a, b = Vector(a), Vector(b)
        axis = (b-a).normalized()
        u = axis.orthogonal().normalized()
        v = axis.cross(u)
        first = len(self.vertices)
        for p, radius in [(a, r), (b, end_r)]:
            for i in range(sides):
                t = math.tau*i/sides
                self.vertices.append(p + (u*math.cos(t)+v*math.sin(t))*radius)
        for i in range(sides):
            j = (i+1) % sides
            self.face([first+i, first+j, first+j+sides, first+i+sides], color)
        self.face(list(reversed(range(first, first+sides))), color)
        self.face(list(range(first+sides, first+2*sides)), color)

    def foliage(self, center, size, tint, gain):
        # 交错两圈不规则叶缘，保留枝条间隙，树冠下方更暗。
        start = len(self.vertices)
        for z, count, offset in [(-1,1,0),(-.36,6,0),(.42,6,.47),(1,1,0)]:
            for i in range(count):
                angle = math.tau*(i+offset)/count
                radius = rng.uniform(.78,1.11) if count > 1 else .07
                direction = (math.cos(angle)*radius, math.sin(angle)*radius, z+rng.uniform(-.14,.14))
                self.vertices.append(tuple(c+d*s for c,d,s in zip(center,direction,size)))
        for i in range(6):
            a, b = start+1+i, start+1+(i+1)%6
            self.face([start,b,a],tint,.57*gain)
            self.face([a,b,a+6],tint,rng.uniform(.69,.96)*gain)
            self.face([a+6,b,b+6],tint,rng.uniform(.88,1.14)*gain)
            self.face([a+6,b+6,start+13],tint,rng.uniform(1.03,1.26)*gain)

    def finish(self, name):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.vertices, [], self.faces)
        channel = mesh.color_attributes.new(name='Color', type='BYTE_COLOR', domain='CORNER')
        for poly, rgba in zip(mesh.polygons, self.colors):
            for j in poly.loop_indices:
                channel.data[j].color = rgba
        mesh.color_attributes.active_color = channel
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        shader = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        shader.inputs['Roughness'].default_value = .92
        color = mat.node_tree.nodes.new('ShaderNodeVertexColor')
        color.layer_name = 'Color'
        mat.node_tree.links.new(color.outputs['Color'],shader.inputs['Base Color'])
        mesh.materials.append(mat)
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        return obj


def grow(index, height, width, colors):
    tree = Part()
    bark = (107,79,56)
    tree.stem((0,0,0),(.08,0,2.45),.21,.127,bark)
    tree.stem((.08,0,2.44),(-.13,.05,height-.85),.13,.035,bark)
    for j in range(12):
        angle = j*2.4 + rng.uniform(-.23,.23)
        distance = width*(1-j/22)*rng.uniform(.84,1.03)
        x,y = distance*math.cos(angle), distance*math.sin(angle)
        z = height*(.55+.39*j/12)+rng.uniform(-.24,.22)
        elbow = (x*.58,y*.58,z-.85)
        tree.stem((.04,0,max(1.95,z-1.85)),elbow,.082,.057,bark,5)
        tree.stem(elbow,(x,y,z),.06,.022,bark,5)
        tree.foliage((x,y,z),(.87,.91,1.04),rng.choice(colors),.89+j*.017)
        for side in (-1,1):
            tree.foliage((x-side*y*.34,y+side*x*.34,z+.48),(.58,.6,.75),rng.choice(colors),1)
    tree.foliage((0,0,height),(.95,1,.93),colors[1],1.12)
    return tree.finish(f'Tree_{index}')


trees = [
    grow(0,6.55,1.39,[(49,110,76),(84,148,83),(65,131,83)]),
    grow(1,7.60,1.08,[(52,115,88),(72,141,110),(46,104,83)]),
    grow(2,5.9,1.38,[(95,143,68),(122,163,72),(72,124,67)]),
    grow(3,6.9,1.25,[(56,126,86),(98,156,83),(75,132,75)]),
]
bed = Part()
bed.stem((0,0,.012),(0,0,.17),1.38,1.35,(176,181,167),12)
bed.stem((0,0,.169),(0,0,.2),1.22,1.22,(84,77,57),12)
for i in range(11):
    t = i*math.tau/11
    bed.foliage((.855*math.cos(t),.855*math.sin(t),.39),(.46,.46,.39),(92,142,62),rng.uniform(.76,1.24))
planter = bed.finish('Planter')
post = Part()
steel = (75,92,100)
post.stem((0,0,0),(0,0,.8),.225,.156,steel)
post.stem((0,0,.8),(0,0,8.35),.116,.066,steel)
post.stem((0,0,7.72),(.99,0,8.47),.069,.055,steel)
post.stem((.99,0,8.47),(2.86,0,8.61),.06,.049,steel)
post.stem((2.48,0,8.61),(3.66,0,8.61),.172,.112,steel)
lamp = post.finish('Lamp')
light = Part()
light.stem((2.57,0,8.467),(3.64,0,8.467),.101,.082,(255,222,163))
bulb = light.finish('Light')
bpy.ops.export_scene.gltf(filepath=str(out/'streets.glb'),export_format='GLB',export_yup=True)
for i, tree in enumerate(trees):
    tree.location.x = (i-1.5)*5.9
    copy = planter if i == 0 else planter.copy()
    if i:
        bpy.context.collection.objects.link(copy)
    copy.location.x = tree.location.x
lamp.location.y = bulb.location.y = -2.1
bpy.ops.wm.save_as_mainfile(filepath=str(out/'魏都街景.blend'))
