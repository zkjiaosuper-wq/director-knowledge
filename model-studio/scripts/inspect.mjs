// node inspect.mjs model.glb  —— 离线结构检查，统计网格定义，按活动场景计算基础姿势包围盒。
// Adapted from three-model-studio/scripts/inspect.mjs. No external resources are opened.
import {readFileSync,realpathSync,statSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
const check=(ok,msg)=>{if(!ok)throw Error(msg)}
const int=(n,min=0)=>Number.isSafeInteger(n)&&n>=min
const ref=(list,i,name)=>{check(int(i)&&i<list.length,name+' 引用越界 '+i);return list[i]}
const names=list=>[...new Set(list.filter(x=>typeof x==='string'&&x).map(x=>x.slice(0,120)))].slice(0,64)
const unsigned=[5121,5123,5125]
const formats={5120:[1,'getInt8',127],5121:[1,'getUint8',255],5122:[2,'getInt16',32767],
  5123:[2,'getUint16',65535],5125:[4,'getUint32'],5126:[4,'getFloat32']}

function chunks(bytes){
  check(bytes.length>=20&&bytes.readUInt32LE(0)===0x46546c67&&bytes.readUInt32LE(4)===2,'需要 glTF 2.0 二进制 GLB')
  check(bytes.readUInt32LE(8)===bytes.length,'文件长度不符，可能已截断')
  let json,bin
  for(let p=12;p<bytes.length;){
    check(p+8<=bytes.length,'区块头截断')
    const len=bytes.readUInt32LE(p),type=bytes.readUInt32LE(p+4)
    check(len%4===0&&p+8+len<=bytes.length,'区块长度异常')
    const block=bytes.subarray(p+8,p+8+len)
    if(!json){
      check(type===0x4e4f534a,'首块应为 JSON')
      json=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(block),(_,value)=>{
        check(typeof value!=='number'||Number.isFinite(value),'JSON 含有无效数值')
        return value
      })
    }else if(type===0x004e4942){
      check(!bin,'重复 BIN 块');bin=block
    }else check(type!==0x4e4f534a,'重复 JSON 块')
    p+=len+8
  }
  check(json?.asset?.version==='2.0','asset.version 应为 2.0')
  return {json,bin}
}

function decode(doc,bin,warn){
  const buffers=(doc.buffers??[]).map(({uri,byteLength,extensions},i)=>{
    check(int(byteLength,1),'buffer 长度无效')
    let data
    if(uri?.startsWith('data:')){
      check(/^data:[^,]*;base64,/i.test(uri),'内嵌 buffer 应为 base64')
      data=Buffer.from(uri.slice(uri.indexOf(',')+1),'base64')
    }else if(uri!=null||extensions?.EXT_meshopt_compression?.fallback||extensions?.KHR_meshopt_compression?.fallback){
      warn('已跳过外部或压缩占位 buffer 的数值检查')
    }else if(i>0&&doc.extensionsRequired?.some(n=>n.endsWith('_meshopt_compression'))){
      warn('Meshopt 虚拟 buffer 未解压')
    }else{
      check(i===0&&bin&&bin.length-byteLength<=3,'BIN 缺失或长度异常')
      data=bin
    }
    if(data)check(data.length>=byteLength,'buffer 已截断')
    return {data,byteLength}
  })
  const views=(doc.bufferViews??[]).map(v=>{
    const {data,byteLength}=ref(buffers,v.buffer,'buffer'),start=v.byteOffset??0
    check(int(start)&&int(v.byteLength,1)&&start+v.byteLength<=byteLength,'bufferView 越界')
    if(v.byteStride!==undefined)check(int(v.byteStride,4)&&v.byteStride<=252&&v.byteStride%4===0,'byteStride 无效')
    const compressed=v.extensions?.EXT_meshopt_compression??v.extensions?.KHR_meshopt_compression
    if(compressed){
      const b=ref(buffers,compressed.buffer,'Meshopt buffer')
      check((compressed.byteOffset??0)+compressed.byteLength<=b.byteLength,'Meshopt 压缩区越界')
      warn('未解码 Meshopt，相关数值与包围盒可能缺失')
    }
    return {...v,data:data&&!compressed?new DataView(data.buffer,data.byteOffset+start,v.byteLength):null}
  })
  // glTF 矩阵逐列按四字节对齐，末列允许省略尾部填充。
  function reader(spec,count,type,component,normalized=false){
    const view=ref(views,spec.bufferView,'bufferView'),start=spec.byteOffset??0
    const [size,method,den]=formats[component]??[]
    const rows={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:2,MAT3:3,MAT4:4}[type]
    check(size&&int(rows,1)&&(!normalized||den),'accessor 类型或归一化标志无效')
    const cols=type.startsWith('MAT')?rows:1
    const column=cols===1?rows*size:Math.ceil(rows*size/4)*4
    const stride=view.byteStride??cols*column
    check(int(start)&&stride>=cols*column&&start+(count-1)*stride+(cols-1)*column+rows*size<=view.byteLength,'accessor 数据越界')
    if(!view.data)return null
    return (i,k)=>{
      const n=view.data[method](start+i*stride+Math.floor(k/rows)*column+(k%rows)*size,true)
      return normalized?Math.max(-1,n/den):n
    }
  }
  return (doc.accessors??[]).map((a,i)=>{
    const {type,count,componentType:c,sparse:s}=a
    const dim={SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16}[type]
    check(int(count,1)&&int(dim,1)&&formats[c]&&(!a.normalized||formats[c][2]),'accessor '+i+' 格式无效')
    let get=a.bufferView===undefined?()=>0:reader(a,count,type,c,a.normalized)
    let sparseMap
    if(s){
      check(int(s.count,1)&&s.count<=count&&unsigned.includes(s.indices.componentType),'sparse 范围无效')
      const index=reader(s.indices,s.count,'SCALAR',s.indices.componentType)
      const value=reader(s.values,s.count,type,c,a.normalized)
      if(index&&value&&get){
        const base=get
        sparseMap=new Map()
        let last=-1
        for(let j=0;j<s.count;j++){
          const k=index(j,0)
          check(k>last&&k<count,'sparse 索引越界或非递增');last=k;sparseMap.set(k,j)
        }
        get=(j,k)=>sparseMap.has(j)?value(sparseMap.get(j),k):base(j,k)
      }else get=null
    }
    // 零基稀疏通道只遍历实际存储的值，另计一次隐含零。
    function each(fn){
      if(!get)return
      if(a.bufferView===undefined){
        if(sparseMap)for(const j of sparseMap.keys())fn(j)
        if((sparseMap?.size??0)<count){let j=0;while(sparseMap?.has(j))j++;fn(j)}
      }else for(let j=0;j<count;j++)fn(j)
    }
    if(c===5126)each(j=>{for(let k=0;k<dim;k++)check(Number.isFinite(get(j,k)),'accessor '+i+' 存在 NaN 或无穷值')})
    return {...a,get,each}
  })
}

function local(n){
  if(n.matrix){check(n.matrix.length===16&&n.matrix.every(Number.isFinite),'节点矩阵无效');return n.matrix}
  const [x,y,z,w]=n.rotation??[0,0,0,1],[a,b,c]=n.scale??[1,1,1],t=n.translation??[0,0,0]
  check(t.length===3&&[x,y,z,w,a,b,c,...t].every(Number.isFinite),'节点变换无效')
  return [(1-2*y*y-2*z*z)*a,2*(x*y+w*z)*a,2*(x*z-w*y)*a,0,
    2*(x*y-w*z)*b,(1-2*x*x-2*z*z)*b,2*(y*z+w*x)*b,0,
    2*(x*z+w*y)*c,2*(y*z-w*x)*c,(1-2*x*x-2*y*y)*c,0,...t,1]
}
function worldBounds(doc,positions,warn,visitPrimitive,access){
  const nodes=doc.nodes??[],children=new Set(nodes.flatMap(n=>n.children??[]))
  const roots=doc.scenes?.length?ref(doc.scenes,doc.scene??0,'scene').nodes??[]:nodes.map((_,i)=>i).filter(i=>!children.has(i))
  const min=[Infinity,Infinity,Infinity],max=min.map(x=>-x),seen=new Set()
  function visit(index,parent){
    const n=ref(nodes,index,'node')
    check(!seen.has(index),'场景节点重复或存在循环');seen.add(index)
    const matrix=local(n),m=parent?matrix.map((_,i)=>{
      let sum=0
      for(let j=0;j<4;j++)sum+=parent[i%4+j*4]*matrix[i-i%4+j]
      return sum
    }):matrix
    if(n.extensions?.EXT_mesh_gpu_instancing)warn('包围盒未展开 GPU 实例')
    if(n.mesh!==undefined)for(const [j,p] of ref(positions,n.mesh,'mesh').entries()){
      if(!p?.get){warn('包围盒缺少无法解码的网格');continue}
      if(visitPrimitive){
        const prim=doc.meshes[n.mesh].primitives[j]
        visitPrimitive(p,prim.indices===undefined?null:access(prim.indices),prim.mode??4,m)
      }
      p.each(i=>{
        const x=p.get(i,0),y=p.get(i,1),z=p.get(i,2)
        for(let j=0;j<3;j++){
          const v=m[j]*x+m[j+4]*y+m[j+8]*z+m[j+12]
          check(Number.isFinite(v),'顶点变换结果无效')
          min[j]=Math.min(min[j],v);max[j]=Math.max(max[j],v)
        }
      })
    }
    for(const child of n.children??[])visit(child,m)
  }
  roots.forEach(i=>visit(i,null))
  return Number.isFinite(min[0])?{最小:min,最大:max,尺寸:max.map((x,i)=>x-min[i])}:null
}

export function inspect(file,visitPrimitive){
  const stat=statSync(file)
  check(stat.isFile()&&stat.size<=256*1024*1024,'需要不超过 256 MiB 的本地 GLB 文件')
  const bytes=readFileSync(file)
  const {json:doc,bin}=chunks(bytes),warnings=new Set(),warn=s=>warnings.add(s)
  const {nodes=[],meshes=[],skins=[],animations=[],materials=[],images=[],buffers=[]}=doc
  const acc=decode(doc,bin,warn),access=i=>ref(acc,i,'accessor')
  for(const image of images)if(image.bufferView!==undefined)ref(doc.bufferViews??[],image.bufferView,'图片')
  for(const t of doc.textures??[]){
    if(t.source!==undefined)ref(images,t.source,'纹理图片')
    if(t.sampler!==undefined)ref(doc.samplers??[],t.sampler,'纹理采样器')
  }
  let triangles=0,vertices=0,primitives=0,targets=0,unreadable=0
  const channels=new Set()
  const positions=meshes.map(mesh=>{
    const number=mesh.primitives[0]?.targets?.length??0
    targets+=number
    for(const name of mesh.extras?.targetNames??[])channels.add(name)
    if(mesh.weights)check(mesh.weights.length===number&&mesh.weights.every(Number.isFinite),'网格形态权重无效')
    return mesh.primitives.map(p=>{
      primitives++
      if(p.material!==undefined)ref(materials,p.material,'material')
      const draco=p.extensions?.KHR_draco_mesh_compression
      if(draco){
        ref(doc.bufferViews??[],draco.bufferView,'Draco')
        warn('未解码 Draco，相关三角形按元数据统计，未核验索引值及包围盒')
      }
      const position=p.attributes?.POSITION!==undefined?access(p.attributes.POSITION):null
      if(!position){warn('存在缺少 POSITION 的图元');unreadable++;return null}
      check(position.type==='VEC3','POSITION 应为 VEC3')
      const count=position.count
      vertices+=count
      for(const a of Object.values(p.attributes))check(access(a).count===count,'顶点属性数量不一致')
      check((p.targets?.length??0)===number,'图元形态键数不一致')
      for(const target of p.targets??[])for(const a of Object.values(target))check(access(a).count===count,'形态键顶点数异常')
      let n=count
      if(p.indices!==undefined){
        const idx=access(p.indices)
        check(idx.type==='SCALAR'&&unsigned.includes(idx.componentType)&&!idx.normalized,'图元索引类型无效')
        if(!draco)idx.each(i=>check(idx.get(i,0)<count,'图元顶点索引越界'))
        n=idx.count
      }
      const mode=p.mode??4
      check(int(mode)&&mode<=6,'图元绘制模式无效')
      if(mode===4){check(n%3===0,'三角形顶点数非 3 的倍数');triangles+=n/3}
      if(mode===5||mode===6)triangles+=Math.max(0,n-2)
      if(!position.get||draco)unreadable++
      return draco?null:position
    })
  })
  const joints=new Set()
  for(const skin of skins){
    for(const j of skin.joints){ref(nodes,j,'关节');joints.add(j)}
    if(skin.skeleton!==undefined)ref(nodes,skin.skeleton,'根骨骼')
    if(skin.inverseBindMatrices!==undefined){
      const bind=access(skin.inverseBindMatrices)
      check(bind.type==='MAT4'&&bind.count>=skin.joints.length,'逆绑定矩阵异常')
    }
  }
  for(const n of nodes){
    for(const j of n.children??[])ref(nodes,j,'子节点')
    if(n.mesh!==undefined)ref(meshes,n.mesh,'mesh')
    if(n.weights)check(n.weights.every(Number.isFinite),'节点权重无效')
    if(n.skin===undefined)continue
    const skin=ref(skins,n.skin,'skin')
    for(const p of ref(meshes,n.mesh,'mesh').primitives){
      if(p.extensions?.KHR_draco_mesh_compression)continue
      for(const [key,id] of Object.entries(p.attributes))if(key.startsWith('JOINTS_')){
        const a=access(id)
        check(a.type==='VEC4'&&!a.normalized&&[5121,5123].includes(a.componentType),'关节索引类型无效')
        a.each(i=>{for(let k=0;k<4;k++)check(a.get(i,k)<skin.joints.length,'关节索引越界')})
      }
    }
  }
  const clips=animations.map((anim,i)=>{
    let duration=0
    for(const s of anim.samplers){
      const a=access(s.input)
      access(s.output)
      check(a.type==='SCALAR'&&a.componentType===5126,'动画时间轴格式异常')
      if(!a.get){duration=null;continue}
      check(a.count<=1000000,'单通道时间采样数过多')
      let prev=-1
      for(let j=0;j<a.count;j++){
        const time=a.get(j,0)
        check(time>=0&&time>prev,'动画时间须非负且严格递增');prev=time
      }
      if(duration!==null)duration=Math.max(duration,prev)
    }
    for(const {sampler,target} of anim.channels){
      const s=ref(anim.samplers,sampler,'动画采样器')
      if(target.node===undefined)continue
      const n=ref(nodes,target.node,'动画节点')
      if(!['translation','rotation','scale','weights'].includes(target.path))continue
      const width=target.path==='weights'?ref(meshes,n.mesh,'动画网格').primitives[0].targets?.length:1
      check(access(s.output).count===access(s.input).count*width*(s.interpolation==='CUBICSPLINE'?3:1),'动画通道关键帧数量异常')
    }
    return {名称:String(anim.name??i).slice(0,120),通道数:anim.channels.length,结束秒:duration}
  })
  const urls=[...images,...buffers].map(r=>r.uri).filter(u=>u!=null&&!/^data:/i.test(u))
  if(urls.length)warn('未读取外部资源')
  const bounds=worldBounds(doc,positions,warn,visitPrimitive,access)
  if(!bounds)warn('活动场景没有可读取的位置数据')
  return {
    字节:bytes.length,节点数:nodes.length,网格数:meshes.length,图元数:primitives,材质数:materials.length,
    顶点数:vertices,三角形数:triangles,统计口径:'各图元相加，共用顶点可重复计数，节点实例不重复计数',
    基础包围盒米:bounds,范围:'活动场景的节点变换，未应用蒙皮、形态权重或动画',未解码图元数:unreadable,
    名称示例:names([...nodes,...meshes].map(n=>n.name)),蒙皮数:skins.length,关节数:joints.size,
    关节名示例:names([...joints].map(i=>nodes[i].name)),形态键数按网格求和:targets,形态键名示例:names([...channels]),
    动画数:clips.length,动画:clips.slice(0,64),外部依赖数:urls.length,
    扩展:names(doc.extensionsUsed??[]),警告:[...warnings]
  }
}
try{
  if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
    check(process.argv.length===3,'用法 node inspect.mjs file.glb')
    console.log(JSON.stringify(inspect(process.argv[2]),null,2))
  }
}catch(error){
  console.error(JSON.stringify({错误:error.message.slice(0,400)}))
  process.exitCode=1
}
