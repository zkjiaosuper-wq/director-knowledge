#!/usr/bin/env node
'use strict';
// Only for audited local controllers. No auto-discovery or execution from the asset library.
const fs=require('node:fs'),{pathToFileURL}=require('node:url');
const {parseArgs}=require('node:util'),{registerHooks}=require('node:module');
const usage=`node parts.cjs --three three.core.js --trusted-rig rig.js [--plugins basic.js,greet.js] [--model input.glb] [--clips idle,walk] [--adapt all] output.glb
Node 22.15+。仅限已审查的本地代码，会执行指定模块及其依赖。输出为新建的离线预览副本。
分件模式调用 createRig()，模型模式使用 adapt(root) 驱动原 GLB 的关节层级。
插件 attach(rig) 返回 clips、update({clip,time,seek})。材质和布料形变为近似。
可选 --extract role.json --actor id@版本 [--share interact=actor-pick-high] 保存求解前的姿势通道。`;
const limit=64*1024*1024;
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const align=n=>Math.ceil(n/4)*4;
function local(file){
  const st=fs.lstatSync(file);
  check(st.isFile()&&st.size<=limit,'需要不超过 64 MiB 的本地文件。');
  return pathToFileURL(file).href
}

// For an existing skin, reconstruct only its hierarchy for IK. Keep the original
// binary, joints, textures and mesh data unchanged, never decode or fetch images.
function fromModel(file,T,adapter){
  local(file);
  const b=fs.readFileSync(file),u=i=>b.readUInt32LE(i),start=28+u(12);
  check(u(0)===0x46546c67&&u(4)===2&&u(8)===b.length&&u(16)===0x4e4f534a&&
    start%4===0&&start<b.length&&u(start-4)===0x004e4942&&u(start-8)===b.length-start,'需要标准 GLB 2.0。');
  const d=JSON.parse(b.toString('utf8',20,start-8));
  check(d.asset?.version==='2.0'&&d.buffers?.length===1&&!d.buffers[0].uri&&
    align(d.buffers[0].byteLength)===b.length-start&&!d.images?.some(i=>i.uri!==undefined)&&
    d.nodes?.length<=8192,'仅支持自包含 GLB。');
  const bones=new Set(d.skins?.flatMap(s=>s.joints));
  const objects=d.nodes.map((n,i)=>{
    check(!n.matrix,'原模型节点需要局部位移、旋转、缩放。');
    const o=bones.has(i)?new T.Bone():new T.Group();
    o.name=n.name||'';
    if(n.translation)o.position.fromArray(n.translation);
    if(n.rotation)o.quaternion.fromArray(n.rotation);
    if(n.scale)o.scale.fromArray(n.scale);
    const weights=n.weights||d.meshes?.[n.mesh]?.weights;
    if(weights)o.morphTargetInfluences=weights.slice();
    return o
  });
  const root=new T.Group(),seen=new Set();
  function link(parent,i){
    check(objects[i]&&!seen.has(i),'重复或非法节点。');
    seen.add(i);parent.add(objects[i]);
    for(const child of d.nodes[i].children||[])link(objects[i],child)
  }
  for(const i of d.scenes[d.scene??0].nodes)link(root,i);
  check(objects.length===seen.size,'仅支持单一完整场景。');
  return {d,objects,rig:adapter.adapt(root),bin:b.subarray(start)}
}

function writer(d,bin){
  const buffers=[bin];
  let offset=bin.length;
  function add(values,width=1,bounds=false,index=false){
    const a=index?Uint32Array.from(values):Float32Array.from(values);
    check(a.length>0&&a.length%width===0&&a.every(Number.isFinite),'采样数据非法。');
    check(offset+a.byteLength<=limit,'预览副本超过 64 MiB。');
    const bufferView=d.bufferViews.push({buffer:0,byteOffset:offset,byteLength:a.byteLength})-1;
    buffers.push(Buffer.from(a.buffer));offset+=a.byteLength;
    const row={bufferView,componentType:index?5125:5126,count:a.length/width,type:width===1?'SCALAR':'VEC'+width};
    if(bounds){
      row.min=Array(width).fill(Infinity);row.max=Array(width).fill(-Infinity);
      a.forEach((v,i)=>{const k=i%width;row.min[k]=Math.min(v,row.min[k]);row.max[k]=Math.max(v,row.max[k])})
    }
    return d.accessors.push(row)-1
  }
  function finish(){
    d.buffers=[{byteLength:offset}];
    const json=Buffer.from(JSON.stringify(d)),n=align(json.length),size=28+n+offset;
    check(size<=limit&&n<=8388608,'预览副本过大。');
    const header=Buffer.alloc(28+n,32);
    [0x46546c67,2,size,n,0x4e4f534a].forEach((v,i)=>header.writeUInt32LE(v,i*4));
    json.copy(header,20);header.writeUInt32LE(offset,20+n);header.writeUInt32LE(0x004e4942,24+n);
    return Buffer.concat([header,...buffers])
  }
  return {add,finish}
}

// Standard glTF materials cannot reproduce custom shading. Keep an authored
// dye/color where available. Use a small semantic palette for shader-only parts.
function material(o,T){
  const m=o.material,flags=o.name+' '+Object.keys(m.defines||{}).join(' ');
  const fallback=[[/cornea|sclera|tear/i,0xf4ebe6],[/lip|caruncle/i,0xb7595f],
    [/naris|fissure/i,0x5f2c27],[/ear|skin|neck|lid|face/i,0xf0b497],
    [/gold|metal|ferrule/i,0xc99849],[/jade|silk|stitch|stem/i,0x3e8e84]];
  const color=m.color||m.uniforms?.dye?.value||new T.Color(fallback.find(([r])=>r.test(flags))?.[1]??0x231e24);
  const opacity=m.opacity??1;
  return {pbrMetallicRoughness:{baseColorFactor:[...color.toArray(),opacity],
    roughnessFactor:m.roughness??m.uniforms?.rough?.value??.64,metallicFactor:m.metalness??0},
    doubleSided:m.side===2,...(opacity<1?{alphaMode:'BLEND'}:{})}
}
function transform(o){
  return {translation:o.position.toArray(),rotation:o.quaternion.toArray(),scale:o.scale.toArray(),
    ...(o.morphTargetInfluences?.length?{weights:o.morphTargetInfluences.slice()}:{})}
}
function geometry(rig,T){
  const objects=[],ids=new Map(),surfaces=new Map(),bin=Buffer.alloc(0);
  rig.root.traverse(o=>{ids.set(o,objects.length);objects.push(o)});
  const d={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],meshes:[],materials:[],accessors:[],bufferViews:[]};
  const stream=writer(d,bin),{add}=stream;
  d.nodes=objects.map((o,i)=>{
    const n={name:o.name||'part_'+i,...(o.matrixAutoUpdate?transform(o):{matrix:o.matrix.toArray()})};
    if(o.children.length)n.children=o.children.map(c=>ids.get(c));
    if(!o.isMesh)return n;
    // A shader-only refraction shell would hide the iris in opaque-only players.
    if(o.material?.isShaderMaterial&&o.material.defines?.CORNEA)return n;
    check(!o.isSkinnedMesh&&!o.isInstancedMesh&&!Array.isArray(o.material)&&!o.morphTargetInfluences?.length,
      '仅支持普通单材质分件，蒙皮请提供原 GLB。');
    const g=o.geometry,{position,normal,color}=g.attributes;
    const attributes={POSITION:add(position.array,3,true)};
    if(o.material.vertexColors&&color){
      const colors=Float32Array.from(color.array,v=>Math.max(0,Math.min(1,v)));
      attributes.COLOR_0=add(colors,color.itemSize)
    }
    if(normal&&!o.material.flatShading)attributes.NORMAL=add(normal.array,3);
    const mat=material(o,T),key=JSON.stringify(mat);
    if(!surfaces.has(key))surfaces.set(key,d.materials.push(mat)-1);
    const p={attributes,material:surfaces.get(key)};
    if(g.index)p.indices=add(g.index.array,1,false,true);
    n.mesh=d.meshes.push({primitives:[p]})-1;
    return n
  });
  return {d,objects,rig,stream}
}

// Encode moving panels as a small shared basis of morph targets. Select the
// largest residual, project all poses onto it, then repeat up to eight times.
function compress(rows,scale){
  const targets=[],weights=rows.map(()=>[]);
  const dot=(a,b)=>{let s=0;for(let i=0;i<a.length;i++)s+=a[i]*b[i];return s};
  for(let k=0;k<8;k++){
    let peak=0,basis;
    for(const r of rows){
      const energy=dot(r,r);
      if(energy>peak){basis=r;peak=energy}
    }
    if(!basis||Math.sqrt(peak/basis.length)*scale<.000025)break;
    basis=basis.slice();targets.push(basis);
    rows.forEach((r,i)=>{
      const w=dot(r,basis)/peak;
      weights[i].push(w);
      for(let j=0;j<r.length;j++)r[j]-=w*basis[j]
    })
  }
  return {targets,weights}
}
function sample({rig,d,objects,stream},plugins,selection,panels,capture){
  const {add,finish}=stream;
  d.animations??=[];
  const clips=[],cloth=[];
  const rest=objects.map((o,i)=>{
    if(panels&&d.nodes[i].mesh!==undefined){
      const a=o.geometry.attributes.position;
      cloth.push({i,a,base:a.array.slice(),version:a.version,scale:o.matrixWorld.getMaxScaleOnAxis(),rows:[]})
    }
    return transform(o)
  });
  let cursor=0;
  function track({animation,input},node,path,rows,base){
    check(rows.every(r=>r.every(Number.isFinite)),'骨骼采样包含无效值。');
    if(!rows.some(r=>r.some((x,j)=>Math.abs(x-base[j])>1e-7)))return;
    const output=add(rows.flat(),path==='weights'?1:path==='rotation'?4:3);
    const sampler=animation.samplers.push({input,output,interpolation:'LINEAR'})-1;
    animation.channels.push({sampler,target:{node,path}})
  }
  for(const plugin of plugins){
    const control=plugin.attach(rig);
    for(const [name,spec] of Object.entries(control.clips)){
      if(selection&&!spec.adapter&&!selection.includes(name))continue;
      const {period}=spec;
      check(Number.isFinite(period)&&period>0&&period<=30,'动作时长非法。');
      const count=spec.adapter&&spec.intervals||Math.max(2,Math.ceil(period*30)),times=Array.from({length:count+1},(_,i)=>period*i/count);
      const take=!spec.adapter&&capture?.start(name,period);
      const animation={name:take?.clip||name,channels:[],samplers:[]};
      check(!d.animations.some(a=>a.name===animation.name),'重复动作 '+animation.name);
      if(typeof spec.loop==='boolean')animation.extras={studioLoop:spec.loop};
      if(spec.stride)animation.extras={studioMotion:{kind:name,loop:true,speed:spec.speed,stride:spec.stride,support:spec.duty}};
      if(spec.adapter)animation.extras={studioLoop:spec.loop,studioMotion:spec.meta,studioAdapter:spec.adapter};
      const c={animation,input:add(times,1,true),start:cursor,end:cursor+times.length};
      const channels=objects.map((o,i)=>o.matrixAutoUpdate?Object.keys(rest[i]).map(path=>({path,rows:[]})):[]);
      rig.bind();
      for(const time of times){
        const ctx={clip:name,time,seek:true,dt:0};
        rig.semantic?.faceUpdate?.(ctx);
        const finishPose=control.update(ctx);
        rig.semantic?.afterPose?.();
        if(spec.adapter&&typeof finishPose==='function')finishPose();
        if(take)take.record(control.state?.pose);
        objects.forEach((o,i)=>{
          if(!channels[i].length)return;
          const pose=transform(o);
          for(const {path,rows} of channels[i])rows.push(pose[path])
        });
        for(const part of cloth){
          if(part.a.version===part.version)continue;
          check(part.a.array.length===part.base.length,'顶点拓扑不稳定。');
          const delta=part.a.array.slice();
          for(let k=0;k<delta.length;k++)delta[k]-=part.base[k];
          part.rows[cursor]=delta
        }
        cursor++
      }
      channels.forEach((ch,i)=>ch.forEach(({path,rows})=>track(c,i,path,rows,rest[i][path])));
      d.animations.push(animation);clips.push(c)
    }
    control.dispose?.()
  }
  check(clips.length&&(!selection||selection.length===clips.filter(c=>!c.animation.extras?.studioAdapter).length),'动作不存在或名称重复。');
  let deformedMeshes=0;
  for(const {i,rows,base,scale} of cloth){
    if(!rows.length)continue;
    const {targets,weights}=compress(Array.from({length:cursor},(_,k)=>rows[k]||new Float32Array(base.length)),scale);
    if(!targets.length)continue;
    const mesh=d.meshes[d.nodes[i].mesh];
    if(d.nodes[i].matrix){
      delete d.nodes[i].matrix;
      Object.assign(d.nodes[i],rest[i])
    }
    mesh.primitives[0].targets=targets.map(a=>({POSITION:add(a,3,true)}));
    mesh.weights=targets.map(()=>0);
    for(const c of clips)track(c,i,'weights',weights.slice(c.start,c.end),mesh.weights);
    deformedMeshes++
  }
  const result=clips.map(({animation:a})=>{
    check(a.channels.length,'空动作 '+a.name);
    return {name:a.name,tracks:a.channels.length}
  });
  return {bytes:finish(),clips:result,deformedMeshes}
}

async function main(){
  const {values:v,positionals}=parseArgs({allowPositionals:true,options:{
    ...Object.fromEntries(['three','trusted-rig','plugins','model','clips','adapt','extract','actor','share'].map(k=>[k,{type:'string'}])),
    help:{type:'boolean'}
  }});
  if(v.help)return console.log(usage);
  const [out]=positionals;
  check(registerHooks&&v.three&&v['trusted-rig']&&(v.plugins||v.adapt&&!v.extract)&&positionals.length===1&&/\.glb$/i.test(out),usage);
  check(!fs.existsSync(out),'目标已存在，请使用新路径。');
  check(!v.model||v.adapt===undefined,'通用模板适配仅支持分件人形。');
  if(v.extract||v.actor||v.share)check(!v.model&&v.actor&&v.extract&&/\.json$/i.test(v.extract)&&!fs.existsSync(v.extract),
    '请提供分件人形来源 --actor id@版本 和未占用的 --extract role.json。');
  const capture=v.extract&&require('./actor-motion.cjs').capture(v.actor,v.share);
  const templates=v.adapt===undefined?null:require('./part-motion.cjs');
  const three=local(v.three),rigURL=local(v['trusted-rig']),pluginURLs=v.plugins?v.plugins.split(',').map(local):[];
  // Resolve only the explicit Three.js runtime. Never install packages or
  // modify a controller's source tree or package.json.
  registerHooks({resolve(specifier,context,next){
    if(specifier==='three'||specifier.endsWith('/three.module.js'))return {url:three,format:'module',shortCircuit:true};
    const resolution=next(specifier,context);
    check(resolution.url.startsWith('file:'),'控制器只支持本地文件依赖。');
    if(resolution.url.endsWith('.js'))resolution.format='module';
    return resolution
  }});
  const T=await import(three),adapter=await import(rigURL);
  const plugins=await Promise.all(pluginURLs.map(p=>import(p)));
  if(templates)plugins.push(templates.adapt(T,v.adapt.split(',')));
  let scene;
  if(v.model){
    scene=fromModel(v.model,T,adapter);
    scene.stream=writer(scene.d,scene.bin)
  }else{
    const rig=await adapter.createRig({lod:'low'});
    rig.bind();rig.root.updateMatrixWorld(true);
    scene=geometry(rig,T)
  }
  const {bytes,...stats}=sample(scene,plugins,v.clips?.split(','),!v.model,capture);
  if(capture)fs.writeFileSync(v.extract,JSON.stringify(capture.finish(bytes))+'\n',{flag:'wx',mode:0o600});
  fs.writeFileSync(out,bytes,{flag:'wx',mode:0o600});
  console.log(JSON.stringify({out,bytes:bytes.length,...stats}))
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
