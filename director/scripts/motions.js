// GLB 2 / VRM metadata only. Keep the standalone review-board/motions.js copy identical.
(() => {
  'use strict';
  const node = typeof module!=='undefined' && !!module.exports;
  const uint = x => Number.isSafeInteger(x) && x>=0;
  const valid = ok => {if(!ok)throw Error('Invalid GLB metadata')};
  function list(value,limit) {
    if(value===undefined)return [];
    valid(Array.isArray(value) && value.length<=limit);
    return value;
  }
  function length(header,total) {
    const v=new DataView(header.buffer,header.byteOffset,header.byteLength);
    const n=v.getUint32(12,true);
    valid(v.getUint32(0,true)===0x46546c67 && v.getUint32(4,true)===2 &&
      v.getUint32(8,true)===total && v.getUint32(16,true)===0x4e4f534a &&
      n>0 && total%4===0 && n%4===0 && n<=8*1024*1024 && n+20<=total);
    return n;
  }
  const vector=(x,size)=>Array.isArray(x) && x.length===size && x.every(Number.isFinite);
  function rest(n) {
    if(n.matrix!==undefined){
      valid(vector(n.matrix,16) && !n.translation && !n.rotation && !n.scale);
      return n.matrix;
    }
    const {translation:t=[0,0,0],rotation:q=[0,0,0,1],scale:s=[1,1,1]}=n;
    valid(vector(t,3) && vector(q,4) && vector(s,3) && Math.abs(Math.hypot(...q)-1)<0.001);
    return [t,q,s];
  }

  // Require the same node order, parent graph, mount transforms, skins and named joints.
  // No attempt at retargeting. Binary bind matrices and keyframe data are not decoded here.
  function skeleton(nodes,skins,accessors,scene) {
    // Three.js normalizes names before binding tracks. Collisions are ambiguous.
    const binding=name=>name.replace(/\s/g,'_').replace(/[\[\].:\/]/g,'');
    const joints=new Set(),parents=nodes.map(()=>-1),names=new Map();
    const index=i=>uint(i)&&i<nodes.length;
    nodes.forEach((n,i)=>{
      const name=binding(typeof n.name==='string'&&n.name?n.name:'node_'+i);
      names.set(name,(names.get(name)||0)+1);
      if(n.skin!==undefined)valid(uint(n.skin) && n.skin<skins.length);
      for(const child of list(n.children,nodes.length)){
        valid(index(child) && parents[child]===-1);
        parents[child]=i;
      }
    });
    const queue=[],roots=[];
    parents.forEach((p,i)=>{if(p<0){queue.push(i);roots[i]=i}});
    for(let i=0;i<queue.length;i++){
      for(const child of nodes[queue[i]].children||[]){
        roots[child]=roots[queue[i]];
        queue.push(child);
      }
    }
    valid(queue.length===nodes.length);
    let count=0;
    const groups=skins.map(skin=>{
      const ids=list(skin.joints,2048);
      count+=ids.length;
      valid(count<=16384 && ids.length && ids.every(index) && new Set(ids).size===ids.length);
      for(const i of ids)joints.add(i);
      if(skin.skeleton!==undefined)valid(index(skin.skeleton));
      const bind=skin.inverseBindMatrices;
      if(bind===undefined)return [skin.skeleton,ids,null];
      const a=accessors[bind];
      valid(uint(bind) && a?.type==='MAT4' && a.componentType===5126 && a.count===ids.length);
      valid((a.min===undefined || vector(a.min,16)) && (a.max===undefined || vector(a.max,16)));
      return [skin.skeleton,ids,[a.min,a.max]];
    });
    if(!joints.size)return {joints,rig:null};
    const active=new Set(list(scene?.nodes,nodes.length));
    for(const i of joints){
      const n=nodes[i];
      if(typeof n.name!=='string' || !n.name.trim() || n.name.length>256 || !binding(n.name) ||
         names.get(binding(n.name))!==1 || n.matrix || !active.has(roots[i]))return {joints,rig:null};
    }
    const graph=nodes.map((n,i)=>[parents[i],joints.has(i)?n.name:null,n.skin,n.mesh!==undefined,rest(n)]);
    return {joints,rig:JSON.stringify([graph,groups,[...active]])};
  }

  // Carry only known, bounded motion parameters. Never propagate arbitrary source extras.
  function templateMeta(row,duration){
    if(!row||!Number.isFinite(duration)||duration<=0)return;
    const {kind,loop,speed,stride,support,seatHeight,seatZ}=row;
    const positive=n=>Number.isFinite(n)&&n>0&&n<100;
    if((kind==='walk'||kind==='run')&&loop===true&&positive(speed)&&positive(stride)&&
       positive(support)&&support<1&&Math.abs(speed*duration-stride)<1e-4)
      return {kind,loop,speed,stride,support};
    if((kind==='sit'||kind==='stand')&&loop===false&&positive(seatHeight)&&positive(-seatZ))
      return {kind,loop,seatHeight,seatZ};
  }
  function parse(bytes,total,profile=globalThis.window?.StudioRig) {
    const doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    valid(doc.asset?.version==='2.0');
    const nodes=list(doc.nodes,8192),skins=list(doc.skins,256),animations=list(doc.animations,512);
    const accessors=list(doc.accessors,65536),views=list(doc.bufferViews,65536);
    const buffer=list(doc.buffers,1)[0];
    if(buffer)valid(buffer.uri===undefined && uint(buffer.byteLength) && buffer.byteLength<=total-28-bytes.length);
    valid(uint(doc.scene??0));
    const scene=list(doc.scenes,256)[doc.scene??0];
    if(scene)valid(list(scene.nodes,nodes.length).every(id=>uint(id) && id<nodes.length));
    const {joints,rig}=skeleton(nodes,skins,accessors,scene);
    // Verify ranges from the JSON declarations without reading the BIN chunk or any URI.
    function floats(a,type,width) {
      if(!a || a.type!==type || a.componentType!==5126 || !uint(a.bufferView) ||
         a.sparse || a.extensions || a.normalized || !uint(a.count) || !a.count || a.count>1000000)return false;
      const v=views[a.bufferView];
      if(!buffer || v?.buffer!==0 || v.extensions)return false;
      const offset=a.byteOffset??0, start=v.byteOffset??0, stride=v.byteStride??width;
      return [offset,start,stride,v.byteLength].every(uint) && !(offset%4 || start%4 || stride%4) &&
        stride>=width && stride<=252 && start+v.byteLength<=buffer.byteLength &&
        offset+(a.count-1)*stride+width<=v.byteLength;
    }
    let tracks=0;
    const clips=animations.map((a,index)=>{
      const channels=list(a.channels,8192),samples=list(a.samplers,8192);
      tracks+=channels.length;
      valid(channels.length && samples.length && tracks<=32768);
      const name=typeof a.name==='string'&&a.name.trim()?a.name.trim().slice(0,256):'动作 '+(index+1);
      const seen=new Set();
      let shareable=!!rig && !a.extensions, end=0, timed=true;
      for(const c of channels){
        const s=samples[c.sampler],t=c.target;
        valid(uint(c.sampler) && s && t && uint(s.input) && uint(s.output));
        const input=accessors[s.input],output=accessors[s.output];
        valid(input && output);
        if(!vector(input.max,1) || input.max[0]<0)timed=false;
        else end=Math.max(end,input.max[0]);
        if(!shareable)continue;
        const rotation=t.path==='rotation';
        if(!joints.has(t.node) || (!rotation && t.path!=='translation' && t.path!=='scale') ||
           t.extensions || c.extensions || s.extensions || !['LINEAR','STEP'].includes(s.interpolation??'LINEAR') ||
           !floats(input,'SCALAR',4) || !floats(output,rotation?'VEC4':'VEC3',rotation?16:12) ||
           input.count!==output.count || !timed || !vector(input.min,1) || input.min[0]<0 || input.min[0]>input.max[0]){
          shareable=false;
          continue;
        }
        const track=t.node+'/'+t.path;
        if(seen.has(track))shareable=false;
        seen.add(track);
      }
      const template=timed&&templateMeta(a.extras?.studioMotion,end);
      return {index,name,...(timed?{duration:end}:{}),shareable,...(template?{template}:{})};
    });
    const result={rig,joints:joints.size,clips};
    // Semantics are informational. The rig signature and export checks remain independent.
    if(joints.size && profile)result.profile=profile.check(doc);
    return result;
  }
  function inspectPath(file,profile) {
    if(!node)return null;
    const fs=require('node:fs');
    let fd;
    try {
      if(!fs.lstatSync(file).isFile())return null;
      fd=fs.openSync(file,'r');
      const total=fs.fstatSync(fd).size;
      function read(size) {
        const bytes=Buffer.alloc(size);
        valid(fs.readSync(fd,bytes,0,size,null)===size);
        return bytes;
      }
      const n=length(read(20),total);
      const data=parse(read(n),total,profile);
      if(data.rig)data.rig=require('node:crypto').createHash('sha256').update(data.rig).digest('hex');
      return data;
    } catch {return null}
    finally {if(fd!==undefined)fs.closeSync(fd)}
  }
  async function inspect(file) {
    try {
      const read=async(start,end)=>new Uint8Array(await file.slice(start,end).arrayBuffer());
      const n=length(await read(0,20),file.size);
      const data=parse(await read(20,20+n),file.size);
      if(data.rig){
        const crypto=node?require('node:crypto').webcrypto:globalThis.crypto;
        const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(data.rig));
        data.rig=Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('');
      }
      return data;
    }catch{return null}
  }
  function compatible(source,target,index) {
    return typeof source?.rig==='string' && /^[a-f0-9]{64}$/.test(source.rig) &&
      source.rig===target?.rig && source.joints>0 && source.joints===target.joints &&
      uint(index) && source.clips?.[index]?.index===index && source.clips[index].shareable===true;
  }
  // Catalog declarations are hints. Never treat them as tracks found in the model.
  function declarations(row) {
    const clips=new Set();
    let declared=false;
    function visit(value,depth=0) {
      if(!value || depth>4 || clips.size>=100)return;
      if(Array.isArray(value)){
        for(const entry of value)visit(entry,depth+1);
        return;
      }
      declared=true;
      if(Array.isArray(value.clips) && value.clips.length)return visit(value.clips,depth+1);
      const name=[value,value.name,value.id].find(x=>typeof x==='string' && x.trim())?.trim();
      if(name && name.length<=160 && !/[<>\r\n]|^(?:https?|file|javascript|data):/i.test(name))clips.add(name);
    }
    visit(row?.animation);
    visit(row?.animations);
    return clips.size?{declaredClips:[...clips]}:declared?{motionDeclared:true}:{};
  }
  const api={inspect,inspectPath,compatible,declarations,templateMeta};
  if(node)module.exports=api;
  if(typeof window!=='undefined')window.StudioMotion=api;
})();
