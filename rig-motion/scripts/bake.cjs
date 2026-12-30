#!/usr/bin/env node
'use strict';
// Append one or more clips to an in-memory copy. Runs offline with Node.js.
const fs=require('node:fs');
const {upper,rotation}=require('./poses.cjs');
const locomotion=require('./locomotion.cjs');
const actions=[...Object.keys(upper),...locomotion.kinds];
const {inspect}=require('./rig.cjs');
const maxBytes=64*1024*1024;
const align=n=>4*Math.ceil(n/4);
const check=(ok,message)=>{if(!ok)throw Error(message)};

function unpack(bytes){
  const invalid='需要完整的单一 GLB 2.0 文件，包含 JSON 和内嵌 BIN。';
  check(Buffer.isBuffer(bytes)&&bytes.length>=28&&bytes.length<=maxBytes,invalid);
  const u=i=>bytes.readUInt32LE(i);
  const jsonSize=u(12),offset=28+jsonSize;
  check(u(0)===0x46546c67&&u(4)===2&&u(8)===bytes.length&&u(16)===0x4e4f534a&&
    jsonSize<=8*1024*1024&&jsonSize%4===0&&offset<=bytes.length&&
    u(offset-4)===0x004e4942&&u(offset-8)%4===0&&offset+u(offset-8)===bytes.length,invalid);
  const doc=JSON.parse(bytes.toString('utf8',20,20+jsonSize),(k,v)=>{
    check(k!=='uri','模型有外部引用，请先导出为自包含 GLB。');
    return v
  });
  const length=doc.buffers?.[0]?.byteLength;
  check(doc.asset?.version==='2.0'&&doc.buffers?.length===1&&Number.isSafeInteger(length)&&
    length>0&&align(length)===u(offset-8)&&Array.isArray(doc.bufferViews)&&
    Array.isArray(doc.accessors)&&Array.isArray(doc.nodes),invalid);
  return {doc,bin:bytes.subarray(offset)}
}

function append(bytes,action){
  check(actions.includes(action),'动作可选 '+actions.join(', '));
  const {doc,bin}=unpack(bytes);
  const rig=inspect(bytes);
  check(rig.ok&&rig.status==='native','需要原生人形骨架。'+(rig.issues||[]).join(' '));
  check(rig.template.ready,rig.template.reason);
  const nodes=new Map(doc.skins[rig.skin].joints.map(i=>[doc.nodes[i].name,i]));
  let pose=upper[action];
  if(!pose){
    check(rig.locomotion.ready,rig.locomotion.reason);
    pose=locomotion.create(action,rig.locomotion,doc.nodes[nodes.get('Hips')].translation||[0,0,0],rotation)
  }
  doc.animations??=[];
  check(Array.isArray(doc.animations)&&!doc.animations.some(c=>c.name===pose.name),'已存在同名动作 '+pose.name);
  const clip={name:pose.name,samplers:[],channels:[]};
  if(pose.meta)clip.extras={studioMotion:pose.meta};
  const parts=[bin];
  let size=bin.length;
  function add(rows,type){
    const numbers=rows.flat(),data=Buffer.alloc(numbers.length*4);
    numbers.forEach((x,i)=>{
      check(Number.isFinite(Math.fround(x)),'关节采样值超出范围。');
      data.writeFloatLE(x,i*4)
    });
    const bufferView=doc.bufferViews.push({buffer:0,byteOffset:size,byteLength:data.length})-1;
    const a={bufferView,componentType:5126,type,count:rows.length};
    if(type==='SCALAR'){a.min=[0];a.max=[pose.duration]}
    parts.push(data);size+=data.length;
    return doc.accessors.push(a)-1
  }
  const fps=pose.meta?.loop?60:30;
  const time=Array.from({length:pose.duration*fps+1},(_,i)=>i/fps);
  const frames=time.map(t=>pose.sample(t===pose.duration&&pose.meta?.loop!==false?0:t));
  const input=add(time,'SCALAR');
  for(const name of Object.keys(frames[0])){
    const move=name==='position';
    const output=add(frames.map(frame=>frame[name]),move?'VEC3':'VEC4');
    const sampler=clip.samplers.push({input,output,interpolation:'LINEAR'})-1;
    clip.channels.push({sampler,target:{node:nodes.get(move?'Hips':name),path:move?'translation':'rotation'}})
  }
  doc.animations.push(clip);doc.buffers[0].byteLength=size;
  const json=Buffer.from(JSON.stringify(doc)),length=align(json.length),total=28+length+size;
  check(total<=maxBytes&&length<=8*1024*1024,'导出超过 GLB 容量限制。');
  const header=Buffer.alloc(28+length,32);
  [0x46546c67,2,total,length,0x4e4f534a].forEach((v,i)=>header.writeUInt32LE(v,i*4));
  json.copy(header,20);header.writeUInt32LE(size,20+length);header.writeUInt32LE(0x004e4942,24+length);
  const out=Buffer.concat([header,...parts]);
  check(inspect(out).status==='native','烘焙后骨架复核失败。');
  return {bytes:out,clip:pose.name,duration:pose.duration,fps,...pose.meta}
}

function batch(bytes,action){
  const list=action.split(',');
  check(list.length<=actions.length&&new Set(list).size===list.length,'请勿重复指定动作。');
  const clips=[];
  for(const key of list){
    const {bytes:next,...info}=append(bytes,key);
    bytes=next;clips.push(info)
  }
  return {bytes,clips}
}
function bake(bytes,action){return batch(bytes,action).bytes}
module.exports={bake};
if(require.main===module){
  const usage='node scripts/bake.cjs input.glb '+actions.join('|')+' output.glb\n多个动作可用逗号连接，例如 walk,run,sit,stand';
  const args=process.argv.slice(2),[input,action,output]=args;
  if(args.length===1&&input==='--help')console.log(usage);
  else try{
    check(args.length===3&&/\.glb$/i.test(input)&&/\.glb$/i.test(output),usage);
    const st=fs.lstatSync(input);
    check(st.isFile()&&st.size<=maxBytes,'需要不超过 64 MB 的本地 GLB 文件。');
    const {bytes,clips}=batch(fs.readFileSync(input),action);
    fs.writeFileSync(output,bytes,{flag:'wx'});
    console.log(JSON.stringify({output,...(clips.length===1?clips[0]:{clips})}))
  }catch(e){console.error(e.code==='EEXIST'?'目标文件已存在，请另选输出文件。':e.message);process.exitCode=1}
}
