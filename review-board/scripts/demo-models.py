"""Build two original skinned harbour robots. Python 3 + Node 18, no third-party assets. +Y up, +Z front."""
import argparse
import base64
import hashlib
import json
import math
import struct
import subprocess
import tempfile
from pathlib import Path

# All positions are world coordinates at bind. Both characters use the same local pivots.
rig = [('Hips', None, (0,.79,0)), ('Chest', 'Hips', (0,.89,0)),
       ('Head', 'Chest', (0,1.56,0)), ('Hat', 'Head', (0,2.32,0))]
for side, s in [('L',1), ('R',-1)]:
    rig.extend([('Arm'+side, 'Chest', (s*.51,1.39,0)),
                ('Elbow'+side, 'Arm'+side, (s*.51,.95,0)),
                ('Palm'+side, 'Elbow'+side, (s*.51,.63,0)),
                ('Leg'+side, 'Hips', (s*.235,.70,0)),
                ('Knee'+side, 'Leg'+side, (s*.235,.42,0)),
                ('Boot'+side, 'Knee'+side, (s*.235,.18,0))])
joints = {name:i for i,(name,_,_) in enumerate(rig)}

def sub(a,b): return [round(x-y,6) for x,y in zip(a,b)]
def unit(v):
    length = math.sqrt(sum(t*t for t in v))
    return [t/length for t in v]

def quaternion(degrees):
    # Rz Ry Rx
    x,y,z = [math.radians(v)/2 for v in degrees]
    a,b,c = map(math.cos,(x,y,z))
    i,j,k = map(math.sin,(x,y,z))
    return [i*b*c-a*j*k, a*j*c+i*b*k, a*b*k-i*j*c, a*b*c+i*j*k]

class Model:
    def __init__(self, keeper, *, animated=True):
        self.doc = d = dict(asset={'version':'2.0','generator':'Director Studio / Harbour crew'},
            scene=0, scenes=[{'nodes':[0,len(rig)]}], nodes=[], meshes=[], materials=[],
            bufferViews=[], accessors=[], buffers=[], animations=[])
        self.bin = bytearray()
        self.parts = {}
        inverse = []
        for name,parent,pos in rig:
            node = dict(name=name,translation=sub(pos,rig[joints[parent]][2] if parent else (0,0,0)))
            if parent:
                d['nodes'][joints[parent]].setdefault('children',[]).append(len(d['nodes']))
            d['nodes'].append(node)
            inverse.append([1,0,0,0,0,1,0,0,0,0,1,0,*[-x for x in pos],1])
        d['nodes'].append(dict(name='Shell',mesh=0,skin=0))
        d['skins'] = [dict(name='Harbour',skeleton=0,joints=list(range(len(rig))),
                          inverseBindMatrices=self.accessor(inverse,'MAT4'))]
        self.geometry(keeper)
        prim = []
        for color, (verts,faces) in self.parts.items():
            rgb = [(int(color[i:i+2],16)/255)**2.2 for i in range(0,6,2)]
            mat = dict(name=color,pbrMetallicRoughness=dict(baseColorFactor=rgb+[1],metallicFactor=.15,roughnessFactor=.44))
            if color in ('95fff4','ffeb9a'):
                mat['emissiveFactor'] = [v*.75 for v in rgb]
            d['materials'].append(mat)
            pos,norm,bones = zip(*verts)
            attrs = dict(POSITION=self.accessor(pos,'VEC3',bounds=True), NORMAL=self.accessor(norm,'VEC3'),
                         JOINTS_0=self.accessor(bones,'VEC4','B'),
                         WEIGHTS_0=self.accessor([(1,0,0,0)]*len(verts),'VEC4'))
            prim.append(dict(attributes=attrs,indices=self.accessor([(i,) for i in faces],'SCALAR','H'),material=len(prim)))
        d['meshes'].append(dict(primitives=prim))
        if animated:
            self.animate(keeper)
        else:
            del d['animations']

    def accessor(self, values, kind, fmt='f', bounds=False):
        d = self.doc
        flat = [v for row in values for v in row]
        block = struct.pack('<'+str(len(flat))+fmt,*flat)
        a = dict(bufferView=len(d['bufferViews']),componentType={'f':5126,'B':5121,'H':5123}[fmt],count=len(values),type=kind)
        if bounds:
            rows = tuple(struct.iter_unpack('<'+fmt*len(values[0]),block))
            a.update(min=list(map(min,zip(*rows))),max=list(map(max,zip(*rows))))
        d['bufferViews'].append(dict(buffer=0,byteOffset=len(self.bin),byteLength=len(block)))
        self.bin.extend(block + bytes(-len(block)%4))
        d['accessors'].append(a)
        return len(d['accessors'])-1

    def geometry(self, keeper):
        # Rounded XY profiles lofted along the Z axis. The two end caps have separate normals.
        def shape(joint, color, center, size, r=None, angle=0, axis='z', steps=3):
            vs, idx = self.parts.setdefault(color, ([],[]))
            a,b,h = [x/2 for x in size]
            r = min(a,b)*.98 if r is None else min(a*.99,b*.99,r)
            bevel = min(r*.75, h*.55)
            ca,sa = math.cos(math.radians(angle)),math.sin(math.radians(angle))
            def turn(x,y,z):
                x,y = ca*x-sa*y, sa*x+ca*y
                return (x,y,z) if axis=='z' else (z,y,-x) if axis=='x' else (x,z,-y)
            def vertex(xyz,n):
                p = [u+v for u,v in zip(turn(*xyz),center)]
                vs.append((p,unit(turn(*n)),(joints[joint],0,0,0)))
            start = len(vs)
            n = 4*(steps+1)
            for depth,inset,nz in [(-h,bevel,-1),(-h+bevel,0,0),(h-bevel,0,0),(h,bevel,1)]:
                for corner,(x,y) in enumerate([(1,1),(-1,1),(-1,-1),(1,-1)]):
                    for i in range(steps+1):
                        theta = (corner + i/steps)*math.pi/2
                        u,v = math.cos(theta),math.sin(theta)
                        vertex((x*(a-r)+(r-inset)*u,y*(b-r)+(r-inset)*v,depth),(u,v,nz*2))
            for ring in range(3):
                base = start + ring*n
                for i in range(n):
                    u,v = base+i,base+(i+1)%n
                    idx.extend([u,v,v+n,u,v+n,u+n])
            for front in [False,True]:
                rim = start + (3*n if front else 0)
                mid = len(vs)
                vertex((0,0,h if front else -h),(0,0,1 if front else -1))
                for i in range(n):
                    u,v=rim+i,rim+(i+1)%n
                    idx.extend([mid,u,v] if front else [mid,v,u])

        dark,visor,ivory,brass = '283c50','081e31','f9edcf','e79848'
        coat,trim,light = ('ea612f','ffb032','ffeb9a') if keeper else ('187c88','f16145','95fff4')
        head,body='Head','Chest'
        shape('Hips',dark,(0,.73,0),(.7,.22,.46),.08)
        shape(body,coat,(0,1.1,0),(.83,.7,.56),.14)
        shape(body,ivory,(0,1.42,0),(.79,.105,.57),.05)
        shape(body,dark,(0,1.53,0),(.35,.24,.35),axis='y')
        # Rucksack with a lid and brass clasp.
        shape(body,dark,(0,1.1,-.385),(.67,.56,.29),.095)
        shape(body,trim,(0,1.26,-.45),(.69,.21,.185),.05)
        shape(body,brass,(0,1.15,-.55),(.125,.145,.042),.025)
        shape(head,ivory,(0,1.98,0),(1.15,.81,.82),.24,steps=5)
        shape(head,dark,(0,1.97,.39),(1.055,.66,.17),.245,steps=5)
        shape(head,visor,(0,1.97,.469),(.958,.565,.065),.2,steps=5)
        for side,s in [('L',1),('R',-1)]:
            x=.51*s
            shape(head,coat,(.58*s,1.975,0),(.39,.39,.148),axis='x')
            shape(head,brass,(.662*s,1.975,0),(.225,.225,.043),axis='x')
            shape(head,light,(s*.202,2.002,.503),(.112,.18,.041),angle=s*4)
            shape(head,trim,(s*.31,1.88,.503),(.098,.034,.018),steps=2)
            shape(head,light,(s*.036,1.862,.507),(.093,.026,.02),angle=s*16,steps=2)
            shape('Arm'+side,dark,(x,1.178,0),(.16,.16,.485),axis='y')
            shape('Arm'+side,coat,(x,1.312,0),(.292,.302,.36),.104)
            shape('Arm'+side,ivory,(x,1.195,0),(.302,.072,.367),.03,steps=1)
            shape('Elbow'+side,dark,(x,.95,0),(.21,.212,.244),axis='x',steps=2)
            shape('Elbow'+side,ivory,(x,.786,0),(.22,.245,.27),.08)
            shape('Elbow'+side,trim,(x,.704,0),(.232,.072,.277),.028,steps=1)
            shape('Palm'+side,dark,(x,.574,0),(.232,.218,.252),.078)
            shape('Palm'+side,brass,(x-.095*s,.6,.078),(.098,.145,.125),angle=-s*20,steps=2)
            x=.235*s
            shape('Leg'+side,dark,(x,.548,0),(.23,.23,.3),axis='y')
            shape('Knee'+side,ivory,(x,.365,0),(.275,.29,.328),.065)
            shape('Knee'+side,coat,(x,.405,.155),(.189,.143,.057),.04,steps=2)
            shape('Boot'+side,dark,(x,.088,.065),(.402,.162,.55),.063)
            shape('Boot'+side,coat,(x,.19,.054),(.385,.207,.506),.087)
            shape('Boot'+side,trim,(x,.165,.287),(.262,.079,.067),.032,steps=1)
        if keeper:
            # Safety helmet, reinforcing rib, head lamp and reflective work jacket.
            shape('Hat',trim,(0,2.336,0),(1.198,.305,.91),.15)
            shape('Hat',trim,(0,2.267,.061),(1.263,.085,1.035),.041)
            shape('Hat',brass,(0,2.445,0),(.161,.136,.801),.052)
            shape('Hat',dark,(0,2.37,.471),(.278,.278,.121))
            shape('Hat',light,(0,2.37,.54),(.195,.195,.052))
            shape(body,trim,(0,.935,.28),(.748,.157,.042),.038)
            shape(body,ivory,(0,.935,.301),(.733,.064,.024),.023)
            for s in [-1,1]:
                shape(body,dark,(s*.24,1.168,.282),(.075,.41,.042),.023,angle=s*9)
                shape(body,brass,(s*.229,1.118,.313),(.103,.103,.04),.019,steps=1)
            shape(body,dark,(0,1.207,.309),(.225,.174,.042),.033)
            for i in [-1,0,1]:
                shape(body,light,(0,1.208+i*.043,.335),(.144,.014,.011),steps=1)
        else:
            # Postal cap, enamel badge, cross-body strap, red scarf and sealed letter.
            shape('Hat',coat,(0,2.353,-.034),(1.155,.266,.833),.13,angle=-3)
            shape('Hat',dark,(0,2.286,.071),(1.097,.085,.993),.043)
            shape('Hat',brass,(0,2.344,.393),(.198,.198,.055))
            shape('Hat',ivory,(0,2.344,.43),(.132,.073,.029),.017,steps=1)
            shape(body,trim,(0,1.495,.014),(.79,.148,.633),.07)
            shape(body,trim,(.31,1.372,.286),(.159,.283,.092),.041,angle=23)
            shape(body,dark,(0,1.103,.296),(.093,.937,.05),.025,angle=49)
            shape(body,brass,(-.241,1.296,.329),(.147,.132,.038),.019,angle=49,steps=1)
            shape(body,ivory,(.06,1.04,.338),(.476,.266,.05),.034)
            for s in [-1,1]:
                shape(body,brass,(.06+s*.109,1.087,.364),(.25,.021,.015),angle=s*29,steps=1)
            shape(body,trim,(.06,1.033,.376),(.081,.081,.026),steps=2)

    def animate(self, keeper):
        clip = dict(name='HarbourLookout' if keeper else 'PostmanWave', samplers=[], channels=[])
        keys = [0,.35,.65,.95,1.25,1.55,1.85,2.15,2.45,2.75,3.1,3.5]
        time = self.accessor([(v,) for v in keys],'SCALAR',bounds=True)
        def track(name, axis, values):
            out = self.accessor([quaternion([a*v for a in axis]) for v in values],'VEC4')
            clip['channels'].append(dict(sampler=len(clip['samplers']),target=dict(node=joints[name],path='rotation')))
            clip['samplers'].append(dict(input=time,output=out,interpolation='LINEAR'))
        track('ArmR',(0,0,1),[-12,-13,-17,-22,-19,-14,-12,-14,-18,-15,-13,-12])
        track('ElbowR',(1,0,0),[-12,-17,-21,-19,-14,-12,-15,-17,-20,-15,-12,-12])
        if keeper:
            track('Chest',(0,1,0),[0,2,8,14,16,12,0,-10,-15,-12,-3,0])
            track('Head',(.12,1,0),[0,6,16,23,22,12,-8,-20,-23,-12,-3,0])
            track('ArmL',(-1,0,-.095),[0,34,84,136,143,143,143,143,140,103,40,0])
            track('ElbowL',(1,0,0),[-7,-25,-20,13,20,20,20,20,18,-10,-19,-7])
            track('PalmL',(0,0,1),[0,0,12,32,42,42,42,42,36,18,0,0])
        else:
            track('Chest',(0,.45,1),[0,1,3,5,4,3,4,5,3,2,1,0])
            track('Head',(0,0,1),[0,-2,-6,-9,-8,-5,-6,-8,-6,-3,-2,0])
            track('ArmL',(0,0,1),[12,28,67,102,109,103,108,103,104,75,28,12])
            track('ElbowL',(0,0,1),[0,10,37,61,84,42,82,41,76,42,14,0])
            track('PalmL',(0,0,1),[0,2,11,13,21,-18,20,-19,17,12,5,0])
        self.doc['animations'].append(clip)

    def glb(self):
        self.doc['buffers'].append(dict(byteLength=len(self.bin)))
        meta=json.dumps(self.doc,separators=(',',':')).encode()
        meta+=b' '*(-len(meta)%4)
        data=struct.pack('<4sIIII',b'glTF',2,28+len(meta)+len(self.bin),len(meta),0x4e4f534a)
        data+=meta+struct.pack('<II',len(self.bin),0x004e4942)+self.bin
        return data

def models(baker=None):
    result = []
    for keeper, name, identifier in [(False,'海岸邮差','coast-postman'),(True,'灯塔维修员','beacon-keeper')]:
        data=Model(keeper).glb()
        baseSize=len(data)
        if baker:
            # Keep each original track and the previous template in place for saved combinations.
            # The two roles share one rig, so each new clip needs only one source in the catalog.
            actions='greet,run,stand' if keeper else 'idle,walk,sit'
            with tempfile.TemporaryDirectory() as tmp:
                source,output=Path(tmp)/'base.glb',Path(tmp)/'baked.glb'
                source.write_bytes(data)
                subprocess.run(['node',baker,source,actions,output],
                               check=True,stdout=subprocess.DEVNULL)
                data=output.read_bytes()
        result.append(dict(name=name,id=identifier,filename=identifier+'.glb',baseSize=baseSize,base64=base64.b64encode(data).decode()))
    return json.dumps(result,ensure_ascii=False,separators=(',',':'))

def characters(folder):
    """Build bare studio characters. Never trim animations from someone else's GLB."""
    (folder/'models').mkdir(parents=True,exist_ok=True)
    rows=[]
    for keeper,name,identifier in [(False,'海岸邮差','coast-postman'),(True,'灯塔维修员','beacon-keeper')]:
        data=Model(keeper,animated=False).glb()
        file='models/'+identifier+'.glb'
        row=dict(id=identifier,version='1',name=name,file=file,sha256=hashlib.sha256(data).hexdigest(),
                 category='角色',cover='covers/'+identifier+'.png',source='导演台原创',
                 license='导演台原创，允许复用',status='可用')
        with (folder/file).open('xb') as f:
            f.write(data)
        rows.append(row)
    with (folder/'catalog.json').open('x',encoding='utf8') as f:
        json.dump(dict(models=rows),f,ensure_ascii=False,indent=2)
        f.write('\n')

if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base',action='store_true',help='Print original single-clip GLBs as JSON without touching the board.')
    parser.add_argument('--characters',type=Path,help='Create an independent character catalog with no baked motions.')
    args=parser.parse_args()
    board=Path(__file__).resolve().parents[1]
    baker=board.parent/'rig-motion/scripts/bake.cjs'
    if args.characters:
        characters(args.characters)
    elif args.base:
        print(models())
    elif not baker.is_file():
        parser.error('Rebuilding the animated demos requires the sibling rig-motion skill. The offline snapshot is unchanged.')
    else:
        content='// Generated by scripts/demo-models.py\nwindow.demoModels = '+models(baker)+';\n'
        (board/'demo-models.js').write_text(content,encoding='utf8')
