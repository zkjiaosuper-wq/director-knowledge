#!/usr/bin/env node
'use strict';
// Capture the pre-IK channels of a trusted humanoid controller. The optional
// private motion library is data only. Source meshes and code never enter it.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const check=(ok,message)=>{if(!ok)throw Error(message)};
const digest=x=>createHash('sha256').update(x).digest('hex');
const names={
  'actor-pick-high':['探身采摘','interact'],
  'actor-pick-low':['俯身低采','interact'],
  'actor-carry-idle':['负重待机','idle'],
  'actor-carry-walk':['负重行走','walk'],
  'actor-kneel':['跪姿休息','rest']
};
const schema='studio-actor-motions/v1';
const clipName=id=>id.split('-').map(s=>s[0].toUpperCase()+s.slice(1)).join('').replace(/^Actor/,'Actor_');
const fields='x dy z chest twist lean breath nod look tilt skirt seat crouch dangle trail flow grip braidX braidZ pack leaves held'.split(' ');
const bounded=x=>Number.isFinite(x)&&Math.abs(x)<=8;
function pose(p){
  check(p&&fields.every(k=>bounded(p[k]))&&['L','R'].every(k=>Array.isArray(p[k])&&p[k].length===9&&p[k].every(bounded)),
    '需要完整的分件人形姿势通道。');
  return {...Object.fromEntries(fields.map(k=>[k,p[k]])),L:p.L.slice(),R:p.R.slice()}
}
function capture(ref,share=''){
  const tags=new Map();
  for(const entry of share?share.split(','):[]){
    const [name,id,...rest]=entry.split('=');
    check(!rest.length&&Object.hasOwn(names,id)&&names[id][1]===name&&!tags.has(name),'未知或重复的提取映射。');
    tags.set(name,id)
  }
  const clips=[];
  return {
    start(name,duration){
      const id=tags.get(name);
      tags.delete(name);
      const row={name,id,duration,frames:[]};clips.push(row);
      return {clip:id?clipName(id):name,record:p=>row.frames.push(pose(p))}
    },
    finish(bytes){
      check(!tags.size,'提取映射引用了不存在的片段。');
      return {ref,sha256:digest(bytes),clips}
    }
  }
}
function read(file){
  const full=path.resolve(file),st=fs.lstatSync(full);
  check(st.isFile()&&st.nlink===1&&st.size>0&&st.size<=16*1024*1024,'请选择常规的本地动作数据文件。');
  return JSON.parse(fs.readFileSync(full,'utf8'))
}
function parse(data){
  check(data?.schema===schema&&Array.isArray(data.actors)&&data.actors.length>0&&data.actors.length<=100,'动作库格式错误。');
  const sources=new Map(),tracks=new Map();
  for(const actor of data.actors){
    const {ref,sha256,clips}=actor;
    check(typeof ref==='string'&&/^[a-z0-9][a-z0-9_-]{0,79}@[A-Za-z0-9_.-]{1,40}$/.test(ref)&&!sources.has(ref)&&
      /^[0-9a-f]{64}$/.test(sha256)&&Array.isArray(clips)&&clips.length&&clips.length<=32,'无效或重复的动作来源。');
    const used=new Set();
    const pins=[];
    sources.set(ref,{sha256,pins});
    for(const [index,c] of clips.entries()){
      const {id,name,duration,frames}=c;
      check(typeof name==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(name)&&!used.has(name)&&
        Number.isFinite(duration)&&duration>0&&duration<=30&&Array.isArray(frames)&&
        frames.length===Math.max(2,Math.ceil(duration*30))+1,'动作名称、时长或帧数不匹配。');
      used.add(name);
      const rows=frames.map(pose);
      if(id===undefined)continue;
      check(Object.hasOwn(names,id)&&names[id][1]===name&&duration===(id==='actor-carry-walk'?1.04:4),'动作与提取规则不符。');
      const key=digest(JSON.stringify(rows));
      check(!tracks.has(id)||tracks.get(id).key===key,'同一个动作 ID 出现不同姿势，请单独校准。');
      tracks.set(id,{key,rows,duration});
      pins.push({index,id})
    }
  }
  const solver=tracks.size&&fs.readFileSync(path.join(__dirname,'actor-pose.cjs'));
  const actions=Array.from(tracks,([id,{key,duration}])=>{
    const item={id,name:names[id][0],version:'1',rig:'humanoid-v1',clip:clipName(id),duration,
      loop:true,category:'角色提取',license:'工作室内复用',source:'角色动作库'};
    return Object.freeze({...item,sha256:digest(JSON.stringify([item,key,digest(solver),'v1']))})
  });
  return {actions,sources,tracks}
}
function pack(files,output){
  const actors=files.map(read);
  const data={schema,actors},result=parse(data);
  fs.writeFileSync(output,JSON.stringify(data)+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({actors:actors.length,clips:actors.reduce((n,a)=>n+a.clips.length,0),actions:result.actions.map(a=>a.id)}))
}
const file=process.env.DIRECTOR_ACTOR_MOTIONS;
const library=file?parse(read(file)):{actions:[],sources:new Map(),tracks:new Map()};
module.exports={...library,capture,parse};
if(require.main===module){
  const [cmd,output,...inputs]=process.argv.slice(2);
  try{
    check(cmd==='pack'&&inputs.length,'node actor-motion.cjs pack library.json role1.json [role2.json ...]');
    pack(inputs,output)
  }catch(e){console.error(e.message);process.exitCode=1}
}
