"""在独立的 Blender 后台实例中重建许昌学院。参数和来源见同名学习记录。"""
import json
import math
from pathlib import Path
import random
import sys

import bpy

if not bpy.app.background or bpy.data.filepath or '--' not in sys.argv:
    raise RuntimeError('仅允许在空白后台会话中生成校园模型')
root, packages = map(Path, sys.argv[sys.argv.index('--') + 1:])
sys.path.append(str(packages))
from shapely import LineString, Point, Polygon, box, constrained_delaunay_triangles, union_all
from shapely.affinity import rotate
from shapely.geometry.polygon import orient

campus = json.loads((root / 'sources/campus_data.json').read_text('utf8'))
osm = json.loads((root / 'sources/osm.json').read_text('utf8'))['elements']
longitude, latitude = campus['meta']['center_wgs84']
scale = math.cos(math.radians(latitude))


def local(lon, lat):
    # 与原校园项目的局部墨卡托换算一致。绘图坐标朝南为正，输出时翻转 Y。
    def mercator(angle):
        return math.asinh(math.tan(math.radians(angle)))

    m = 6378137 * scale
    return m * math.radians(lon - longitude), m * (mercator(latitude) - mercator(lat))


nodes = {e['id']: local(e['lon'], e['lat']) for e in osm if e['type'] == 'node'}
ways = {e['id']: e for e in osm if e['type'] == 'way'}


def points(way):
    return [nodes[n] for n in ways[way]['nodes']]


boundary = Polygon(points(280173698))
buildings = campus['buildings']
footprints = []
for record in buildings:
    poly = Polygon(record['footprint'])
    if record['id'].startswith('osm_'):
        way = int(record['id'][4:])
        source = Polygon(points(way))
        if source.hausdorff_distance(poly) > .2:
            raise ValueError('OSM 轮廓变化，请重新配准 ' + record['name'])
        poly = source
        levels = ways[way]['tags'].get('building:levels')
        if levels and int(levels) != record['floors']:
            raise ValueError('层数冲突 ' + record['name'])
    if not poly.is_valid or not boundary.covers(poly) or any(poly.intersection(p).area > .01 for p in footprints):
        raise ValueError('检查校界或楼面重叠 ' + record['name'])
    footprints.append(poly)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.system = 'METRIC'
scene.unit_settings.scale_length = 1
rng = random.Random(88)
materials = {}


def material(name, color, rough=.76, metal=0):
    rgb = [((int(color[i:i + 2], 16) / 255 + .055) / 1.055) ** 2.4 for i in (0, 2, 4)]
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*rgb, 1)
    node = next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    node.inputs['Base Color'].default_value = mat.diffuse_color
    node.inputs['Roughness'].default_value = rough
    node.inputs['Metallic'].default_value = metal
    materials[name] = mat
    return name


brick = material('赤陶', '995e4b')
rust = material('深砖', '844438')
cream = material('米石', 'c8b8a0')
white = material('檐线', 'dbd8ca')
roof = material('灰屋面', '899393')
slate = material('板岩', '485864')
glass = material('蓝灰玻璃', '39657b', .24, .34)
light_glass = material('天光玻璃', '6397aa', .21, .29)
steel = material('铝', 'b6c9ce', .31, .65)
gold = material('金属字', 'ffcc69', .34, .48)
paving = material('广场石', 'ded3c1')
border = material('铺装分缝', 'a48e7b')
grass = material('草地', '839f68')
walk = material('园路', 'c9c8b8')
asphalt = material('支路', '959b9c')
cedar = material('深绿', '366851')
turf = material('球场草坪', '498e68')
rubber = material('跑道', 'c15b43')
blue = material('球场蓝', '488798')
water = material('湖水', '538f9b', .23, .22)
wood = material('树干', '735641')
leaves = [material('树叶'+str(i), col) for i, col in enumerate(['437753','628d4c','7b9e54','386e5c'])]
sakura = [material('樱花'+str(i), col) for i, col in enumerate(['ecbaba', 'ffe2d7'])]
vertices, faces, colors = [], [], []


def face(coords, mat):
    start = len(vertices)
    vertices.extend((x, -y, z) for x, y, z in coords)
    faces.append(range(start, len(vertices)))
    colors.append(mat)


def finish(name, group):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    slots = list(dict.fromkeys(colors))
    for key in slots:
        mesh.materials.append(materials[key])
    mesh.polygons.foreach_set('material_index', [slots.index(c) for c in colors])
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    group.objects.link(obj)
    vertices.clear()
    faces.clear()
    colors.clear()
    return obj


def collection(name):
    group = bpy.data.collections.new(name)
    scene.collection.children.link(group)
    return group


def slab(poly, base, top, mat):
    if poly.is_empty:
        return
    if poly.geom_type != 'Polygon':
        for piece in poly.geoms:
            slab(piece, base, top, mat)
        return
    ring = list(orient(poly, sign=-1).exterior.coords)
    if poly.interiors:
        if base != top:
            raise ValueError('有厚度的带孔面须单独放样')
        for triangle in constrained_delaunay_triangles(poly).geoms:
            slab(triangle, base, top, mat)
        return
    face([(x, y, top) for x, y in ring[:-1]], mat)
    if base == top:
        return
    for a, b in zip(ring, ring[1:]):
        face([(*a, base), (*b, base), (*b, top), (*a, top)], mat)
    if base > 0:
        face([(x, y, base) for x, y in reversed(ring[:-1])], mat)


def block(x, y, w, d, bottom, top, mat):
    slab(box(x-w/2, y-d/2, x+w/2, y+d/2), bottom, top, mat)


def stripe(a, b, width, z, mat):
    slab(LineString([a, b]).buffer(width/2, cap_style='flat'), z, z, mat)


def disk(x, y, r, bottom, top, mat, steps=8):
    slab(Point(x, y).buffer(r, quad_segs=steps), bottom, top, mat)


def facade(poly, height, floors, dorm, library):
    ring = list(orient(poly, sign=-1).exterior.coords)
    for a, b in zip(ring, ring[1:]):
        length = math.dist(a, b)
        if length < 4 or (library and -26 < (a[0]+b[0])/2 < 1 and max(a[1],b[1]) > 101):
            continue
        dx, dy = (b[0]-a[0])/length, (b[1]-a[1])/length
        count = max(1, round(length / (3.5 if dorm else 4.4)))
        step = length / count
        level = height / floors

        def panel(left, right, bottom, top, offset, mat):
            p = (a[0]+left*dx-dy*offset, a[1]+left*dy+dx*offset)
            q = (a[0]+right*dx-dy*offset, a[1]+right*dy+dx*offset)
            face([(*p,bottom), (*q,bottom), (*q,top), (*p,top)], mat)

        for floor in range(floors):
            z = floor * level
            for col in range(count):
                left = (col+.16)*step
                right = (col+.84)*step
                color = glass if rng.random() < .78 else light_glass
                panel(left,right,z+.23*level,z+.82*level,.105,color)
                if library or dorm:
                    mid = (left+right)/2
                    panel(mid-.05,mid+.05,z+.23*level,z+.82*level,.18,cream)
            if length > 11:
                panel(.08,length-.08,z+.08,z+.32,.14,cream)
        if length > 16 and not dorm:
            for col in range(0,count+1,3):
                x = min(length-.33,max(.33,col*step))
                panel(x-.24,x+.24,.38,height-.1,.22,white)


def library_entrance():
    # OSM 南立面中段是外凸弧。以同一圆心分片放样窗墙、竖梃与挑檐。
    x, y = -12.5, 99.6
    disk(x,y,13.98,0,30.2,glass,24)
    for k in range(8):
        z = 3.9*k + 1
        disk(x,y,14.16,z,z+.27,steel,24)
    for k in range(29):
        theta = math.pi*k/28
        block(x+14.1*math.cos(theta),y+14.1*math.sin(theta),.21,.25,0,30.3,steel)
    disk(x,y,15,30.2,30.84,white,24)
    disk(x,y,13.9,30.84,31.06,roof,24)
    block(x,88,49,18,28.5,31.8,brick)
    block(x,88,50,19,31.8,32.35,white)
    for side in [-1,1]:
        cx=x+side*17
        block(cx,99,7,13,0,32.7,rust)
        block(cx,99,7.7,13.7,32.7,33.18,cream)
        block(cx,105.7,3.1,.15,2,30.5,glass)
        for offset in [-1.85,1.85]:
            block(cx+offset,106,.41,.7,.3,31.6,cream)
    for k in range(9):
        block(x,119.6-k*.53,36-k*.58,.54,0,.18*(k+1),cream)
    block(x,113.4,31,4.4,0,1.62,cream)
    block(x,111.2,30,8.4,6,6.45,white)
    for dx in [-13,-9,9,13]:
        disk(x+dx,114.6,.42,1.6,6,cream)
    block(x,113.9,22,.57,23.6,27.8,slate)
    for dx in [-35, 33]:
        block(x+dx,89,24,12,28.52,29.17,slate)
        for j in range(6):
            block(x+dx-10+j*4,89,3.84,11.4,29.17,29.36,light_glass)
    for dx in [-12,12]:
        for j in range(4):
            block(x+dx+j*1.9-3,87,1.6,4,32.35,33.7,roof)
    for j in range(8):
        block(x-7+j*2,87,1.94,10,32.35,32.8,glass)


def gate():
    for dx in [-21,21]:
        block(-15+dx,355,6,10,0,5.4,cream)
        block(-15+dx,355,7.3,11.3,5.4,6,slate)
        block(-15+dx,360.1,4.3,.23,1.15,4.8,glass)
    block(-15,355,21,3,0,3.6,slate)
    block(-15,355,22,3.7,0,.52,cream)


def grandstand():
    for j in range(12):
        block(314-j*1.84,242,1.86,118,0,1+j*.64,cream if j%3==0 else blue)
    for j in range(9):
        block(294,187+j*13.7,.8,.9,6,13,white)
    block(302,242,20,117,13,13.55,steel)


def make_building(record, poly):
    key = record['id']
    if key == 'sup_south_gate':
        gate()
        return
    if key == 'sup_stand':
        grandstand()
        return
    dorm = record['category']=='dorm'
    library = key=='osm_280775225'
    height = record['height']
    wall = brick if not dorm else cream
    if '教职工' in record['name']:
        wall = cream
    if key=='sup_gym':
        wall = slate
    slab(poly,0,height,wall)
    slab(poly.buffer(.36,join_style='bevel'),height,height+.4,white)
    slab(poly.buffer(-.23),height+.4,height+.52,roof)
    rim = poly.buffer(-.16).difference(poly.buffer(-.65))
    slab(rim,height+.64,height+.64,cream)
    facade(poly,height,record['floors'],dorm,library)
    if library:
        library_entrance()
    elif key=='sup_auditorium':
        block(-50,-194,55,10,0,17,glass)
        for dx in range(-26,27,4):
            block(-50+dx,-188.8,.55,.66,0,17,cream)
        block(-50,-192,61,8,17,19.6,rust)
        block(-50,-192,62,9,19.6,20.15,white)
    elif key=='sup_gym':
        for j in range(-7,8):
            block(473.7+j*4,245,3.99,68,22.52,27-j*j*.072,steel)
    else:
        inner = poly.buffer(-1)
        x, y = poly.representative_point().coords[0]
        if inner.contains(box(x-4,y-2,x+4,y+2)):
            block(x,y,8,4,height+.52,height+2.6,cream)
            block(x,y,8.4,4.4,height+2.6,height+2.8,slate)
        if dorm or '实训' in record['name']:
            left, front, right, back = poly.bounds
            for k in range(int(left)+4,int(right)-3,7):
                cy = back-5
                panel = box(k-2.8,cy-1.2,k+2.8,cy+1.2)
                if inner.contains(panel) and not panel.intersects(box(x-4,y-2,x+4,y+2)):
                    slab(panel,height+.52,height+1,glass)


architecture = collection('01 · 校园建筑')
for record, footprint in zip(buildings, footprints):
    make_building(record,footprint)
    obj = finish(record['name'], architecture)
    obj['source_id'] = record['id']
    obj['nominal_height_m'] = record['height']
    obj['height_type'] = '估算'

landscape = collection('02 · 场地与绿化')
# 运动场采用实有足球场轮廓。OSM 的外围 university 面包含跑道和看台，不能生成实体楼。
pitch = Polygon(points(1304907549))
cx, cy = pitch.centroid.coords[0]
angle = -3.2


def field(poly, z, mat):
    slab(rotate(poly,angle,origin=(cx,cy)),z,z,mat)


def track(r):
    return LineString([(cx,cy-42),(cx,cy+42)]).buffer(r,quad_segs=24)


field(track(47).difference(track(36.8)),.10,rubber)
for i in range(8):
    r=46.5-1.22*i
    field(track(r).difference(track(r-.19)),.235,white)
field(track(36.8),.10,turf)
for i in range(6):
    field(box(cx-34,cy-53+18*i,cx+34,cy-44+18*i),.20,'树叶0')
for dx in [-33.5,33.5]:
    field(box(cx+dx-.16,cy-52.5,cx+dx+.16,cy+52.5),.37,white)
for dy in [-52.5,0,52.5]:
    field(box(cx-33.6,cy+dy-.16,cx+33.6,cy+dy+.16),.38,white)
for sign in [-1,1]:
    y = cy+sign*44.25
    field(box(cx-20,y-.15-sign*8.25,cx+20,y+.15-sign*8.25),.39,white)
    for dx in [-20,20]:
        field(box(cx+dx-.15,y-8.25,cx+dx+.15,y+8.25),.39,white)
disk(cx,cy,9.3,.4,.4,white,16)
disk(cx,cy,9,.42,.42,turf,16)
stripe((cx-9,cy+.5),(cx+9,cy-.5),.28,.44,white)
for sign in [-1,1]:
    for dx in [-3.66,3.66]:
        block(cx+dx+sign*2.94,cy+sign*52.5,.21,.21,.1,2.8,white)
    block(cx+sign*2.94,cy+sign*52.5,7.6,.23,2.7,2.93,white)
for x,y in campus['floodlights'][:4]:
    disk(x,y,.33,0,21,steel,4)
    block(x,y,1,5,20,22,slate)
    for dy in range(-2,3):
        block(x+(.56 if x<cx else -.56),y+dy,.22,.8,20.2,21.8,white)
finish('羽飞运动场',landscape)
reserved = [rotate(track(48),angle,origin=(cx,cy))]
for spec in campus['sports'][1:]:
    x,y,w,d = (spec[k] for k in ('cx','cz','w','d'))
    if spec['id']=='center_courts_n':
        x,y = Polygon(points(280774883)).centroid.coords[0]
    if spec['id']=='east_courts':
        left,top,right,bottom = union_all([Polygon(points(i)) for i in [280173868,280174103]]).bounds
        x,y,w,d=(left+right)/2,(top+bottom)/2,right-left,bottom-top
    cols,rows=spec.get('cols',1),spec.get('rows',1)
    mat = blue if cols>1 else turf
    area=box(x-w/2,y-d/2,x+w/2,y+d/2)
    reserved.append(rotate(area,spec['angleDeg'],origin=(x,y)))
    if spec['id']=='north_track':
        inner=area.buffer(-12)
        slab(rotate(area.difference(inner),spec['angleDeg'],origin=(x,y)),.12,.12,rubber)
        w-=23
        d-=23
    else:
        slab(rotate(area,spec['angleDeg'],origin=(x,y)),.09,.09,rubber)
    for i in range(cols):
        for j in range(rows):
            a=x-w/2+(i+.5)*w/cols
            b=y-d/2+(j+.5)*d/rows
            u,v=w/cols/2-1.6,d/rows/2-1.6
            rect=box(a-u,b-v,a+u,b+v)
            for k,(surface,col) in enumerate([(rect,mat),(rect.buffer(-1.6).difference(rect.buffer(-1.86)),white),
                                               (box(a-u+1.8,b-.14,a+u-1.8,b+.14),white)]):
                slab(rotate(surface,spec['angleDeg'],origin=(x,y)),.17+k*.08,.17+k*.08,col)
            center=rotate(Point(a,b),spec['angleDeg'],origin=(x,y))
            disk(center.x,center.y,u*.16,.37,.37,white)
            disk(center.x,center.y,u*.16-.25,.47,.47,mat)
    finish(spec['name'],landscape)

pond = Polygon(campus['waters'][0]['footprint']).buffer(-6).buffer(6)
slab(pond.buffer(2),.11,.11,cream)
slab(pond,.14,.14,water)
stripe((92,67),(130,11),3.6,1.1,wood)
for i in range(9):
    a,b=92+4.75*i,67-7*i
    disk(a,b,.44,0,1.12,wood,3)
for x,y in [(92,67),(130,11)]:
    for j in range(5):
        direction=1 if y>40 else -1
        block(x-.32*j*direction,y+.5*j*direction,4,.65,0,1.1-.18*j,wood)
for dx,dy in [(-1.42,-.97),(1.42,.97)]:
    stripe((92+dx,67+dy),(130+dx,11+dy),.24,2,rust)
    for i in range(17):
        block(92+dx+2.375*i,67+dy-3.5*i,.18,.18,1.08,2,rust)
finish('溢智苑 · 景观湖与步桥',landscape)
reserved.append(pond.buffer(2))
plaza=campus['plazas']['library_plaza']
px,py=plaza['cx'],plaza['cz']
disk(px,py,48,.12,.12,paving,32)
for i,r in enumerate([43,32,20,9]):
    disk(px,py,r,.15+i*.04,.15+i*.04,border,24)
    disk(px,py,r-.75,.17+i*.04,.17+i*.04,paving,24)
for i in range(16):
    t=i*math.pi/8
    stripe((px+9*math.cos(t),py+9*math.sin(t)),(px+43*math.cos(t),py+43*math.sin(t)),.31,.32,border)
block(px,py,9,5,.30,1,cream)
for dx in [-2,0,2]:
    disk(px+dx,py,.14,1,17,steel,4)
face([(px,py,16.8),(px+4,py+.5,16.6),(px+4,py+.5,14),(px,py,14.1)],rubber)
reserved.append(Point(px,py).buffer(48))
axis=LineString([(-13,117),(px,py),(-18,252)])
slab(axis.buffer(10,cap_style='flat'),.115,.115,paving)
reserved.append(axis.buffer(11))
for dx in [-49,49]:
    for dy in [-32,32]:
        island=box(px+dx-8,py+dy-13,px+dx+8,py+dy+13).buffer(2)
        slab(island,.13,.47,cream)
        slab(island.buffer(-.6),.47,.6,turf)
        reserved.append(island)
        for row in [-8,0,8]:
            for col in [-4,4]:
                disk(px+dx+col,py+dy+row,3,.6,1.4,cedar,3)
for edge in [-103,45]:
    for depth in [121,212]:
        stripe((px,py),(edge,depth),6,.107,paving)
        reserved.append(LineString([(px,py),(edge,depth)]).buffer(4))
island=box(-33,277,-3,331).buffer(5)
slab(island.buffer(8),.12,.12,asphalt)
slab(island,.20,.20,paving)
slab(island.buffer(-3),.29,.29,grass)
reserved.append(island.buffer(8))
for x,y in [(-18,282),(-18,326)]:
    disk(x,y,5,.3,.92,turf,6)
finish('弘毅广场 · 南北轴线',landscape)
roads=[]
for way,item in ways.items():
    if 'highway' not in item.get('tags',{}):
        continue
    road=LineString(points(way)).intersection(boundary)
    if road.is_empty:
        continue
    roads.append(road.buffer(5.8))

# 从旧版卫星底图辨认的连接路线，宽度与步道纹理均为示意，不进入行车路网。
paths=[
    [(-116,-151),(-124,-307),(24,-315),(31,-161)],
    [(-120,-182),(27,-188),(167,-190),(305,-195)],
    [(-245,-68),(-255,-327)], [(32,-161),(164,-169),(173,-8)],
    [(175,0),(182,250),(293,243)], [(184,87),(393,74),(417,149),(428,325)],
    [(297,-356),(318,-6),(393,-8),(398,75)], [(321,-6),(504,-13)],
    [(-394,80),(-403,-275)], [(-376,75),(-367,-178)],
]
for y in [-271,-218,-172,-132,-88,-38,9]:
    paths.append([(-472,y+7),(-391,y),(-257,y-4)])
for y in [-320,-271,-232,-178,-139,-86,-52]:
    paths.append([(175,y+3),(299,y-4)])
for y in [84,135,173,210]:
    paths.append([(44,y+3),(173,y-3)])
for y in [91,144,183,221]:
    paths.append([(-231,y+2),(-106,y-4)])
linework=union_all([LineString(p).buffer(2.1) for p in paths])
path_area=linework.intersection(boundary).difference(union_all([*footprints,*reserved,*roads]))
slab(path_area,.145,.145,walk)
reserved.append(path_area)
garden=Point(-37,-56).buffer(13)
slab(garden,.16,.16,paving)
disk(-37,-56,8,.17,.44,turf)
disk(-37,-56,4,.44,.88,cream)
for dx in [-1,1]:
    for dy in [-1,1]:
        line=LineString([(-37,-56),(-37+dx*51,-56+dy*46)])
        slab(line.buffer(1.75).difference(garden),.14,.14,walk)
        reserved.append(line.buffer(2))
reserved.append(garden)
finish('园路与中心花园',landscape)
# 分块三角剖分，仅在校内铺草坪，给既有道路、球场、楼面和广场留空。
clearance = union_all([*reserved,*roads,*[p.buffer(1.6) for p in footprints]])
lawn=boundary.buffer(-2).difference(clearance).simplify(.45)
for triangle in constrained_delaunay_triangles(lawn).geoms:
    slab(triangle,.065,.065,grass)
finish('校园绿地',landscape)


def canopy(x,y,z,r,mat):
    # 不等径两圈错位枝叶，随树高、树种改变冠幅。
    phase=rng.random()*math.tau
    lower,upper=[],[]
    for i in range(6):
        t=phase+i*math.pi/3
        lower.append((x+r*math.cos(t),y+r*math.sin(t),z-r*.32))
        upper.append((x+.74*r*math.cos(t+.31),y+.74*r*math.sin(t+.31),z+r*.58))
    for i in range(6):
        j=(i+1)%6
        face([lower[j],lower[i],upper[i],upper[j]],mat)
        face([upper[j],upper[i],(x+r*.11,y,z+r)],mat)
        face([lower[i],lower[j],(x,y,z-r*.7)],mat)


def tree(x,y,r,h,bloom=False):
    disk(x,y,.17,0,h*.68,wood,1)
    canopy(x,y,h-r*.76,r,rng.choice(sakura if bloom else leaves))
    if bloom or r>2.9:
        canopy(x+r*.53,y-r*.33,h-r*.51,r*.72,rng.choice(sakura if bloom else leaves))
        canopy(x-r*.53,y+r*.51,h-r*.86,r*.8,rng.choice(sakura if bloom else leaves))


count=0
safe=lawn.buffer(-1.8)
for x,y,r,h,_ in campus['trees']:
    if safe.contains(Point(x,y)):
        tree(x,y,min(r*.95,5.2),max(6,h*1.18))
        count+=1
finish('校内乔木',landscape)
cherry=0
obstacles=union_all([*reserved,*footprints])
line=LineString(points(280783673))
crossings=union_all([LineString(points(k)) for k in [280782937,280783631,280784204,280783867]])
for sign in [-1,1]:
    for i in range(8,int(line.length)-3,7):
        pt=line.interpolate(i)
        x,y=pt.x,pt.y+sign*7.4
        if obstacles.distance(Point(x,y))>2.6 and crossings.distance(Point(x,y))>7:
            tree(x,y,rng.uniform(2.4,3.5),rng.uniform(6.1,7.9),True)
            cherry+=1
finish('闻理路 · 樱花季示意',landscape)

# 中文字形转网格，打开工程和地图时都不依赖本机字体。
font = bpy.data.fonts.load('C:/Windows/Fonts/simhei.ttf')
for label,x,y,z,size,mat in [('逸夫图书馆',-12.5,114.23,25.7,4.2,gold),('许昌学院',-15,356.55,2.04,3.1,gold),
                              ('学术报告厅',-50,-187.93,18.2,2.9,gold)]:
    curve=bpy.data.curves.new(label,'FONT')
    curve.font=font
    curve.body=label
    curve.align_x='CENTER'
    curve.align_y='CENTER'
    curve.size=size
    curve.space_character=1.34
    curve.extrude=.056
    obj=bpy.data.objects.new(label,curve)
    architecture.objects.link(obj)
    obj.location=(x,-y,z)
    obj.rotation_euler.x=math.pi/2
    curve.materials.append(materials[mat])
    bpy.context.view_layer.objects.active=obj
    obj.select_set(True)
    bpy.ops.object.convert(target='MESH')
    obj.select_set(False)

# 保留分栋可编辑工程。为地图按材质合并，避免逐楼提交绘制。
scene['origin_wgs84']=[longitude,latitude]
scene['attribution']='© OpenStreetMap contributors · ODbL | 许昌学院官网 | 校园旧模 · 非测绘'
scene['estimated_trees']=count
scene['seasonal_trees']=cherry
scene.render.engine='CYCLES'
scene.world=bpy.data.worlds.new('日光')
scene.world.color=(.5,.55,.63)
bpy.ops.object.light_add(type='SUN',rotation=(.52,-.4,-.45))
bpy.context.object.data.energy=3
bpy.ops.object.camera_add(location=(225,-1010,700),rotation=(math.radians(56),0,math.radians(12)))
scene.camera=bpy.context.object
scene.camera.data.lens=33
for screen in bpy.data.screens:
    for area in screen.areas:
        if area.type=='VIEW_3D':
            view=area.spaces.active
            view.clip_end=6000
            view.region_3d.view_distance=1090
            view.shading.color_type='MATERIAL'
bpy.context.preferences.filepaths.save_version=0
bpy.ops.object.select_all(action='DESELECT')
bpy.ops.wm.save_as_mainfile(filepath=str(root/'许昌学院.blend'))
meshes=[o for o in scene.objects if o.type=='MESH']
for obj in meshes:
    obj.select_set(True)
bpy.context.view_layer.objects.active=meshes[0]
bpy.ops.object.join()
# 采用标准 glTF Y-up，地图加载时统一转回 Z-up。
bpy.ops.export_scene.gltf(filepath=str(root/'xcu.glb'),export_format='GLB',use_selection=True,
                          export_extras=False,export_texcoords=False,export_yup=True)
print('XCU',len(buildings),count,cherry,len(bpy.context.object.data.polygons))
