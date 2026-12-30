#!/usr/bin/env node
// Data-only importer for the CC0 Quaternius UAL1 Standard mannequin. Format-specific
// coordinates and track assumptions apply only to this exact export.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {roles}=require('./rig.cjs').schema;
const sourceHash='69591853d817488edaa8fd9bf8fc1d821eaeaf789f8627b3cd23b41c4ed67997';
const names={
  '日常':{Idle_Loop:'放松站立',Idle_Talking_Loop:'站姿交谈',Idle_Torch_Loop:'手举火把',Dance_Loop:'即兴舞步',Driving_Loop:'驾驶'},
  '移动':{Walk_Formal_Loop:'正步走',Walk_Loop:'轻松步行',Jog_Fwd_Loop:'慢跑',Sprint_Loop:'冲刺',Crouch_Idle_Loop:'蹲伏',Crouch_Fwd_Loop:'蹲行'},
  '交互':{Interact:'伸手互动',PickUp_Table:'桌面取物',Fixing_Kneeling:'跪地修理',Push_Loop:'双手推物'},
  '坐姿':{Sitting_Enter:'落座',Sitting_Exit:'离座',Sitting_Idle_Loop:'静坐',Sitting_Talking_Loop:'坐姿交谈'},
  '跳跃与游泳':{Jump_Start:'起跳',Jump_Loop:'腾空',Jump_Land:'落地',Swim_Fwd_Loop:'向前游泳',Swim_Idle_Loop:'踩水'},
  '表演':{Hit_Chest:'胸前受击',Hit_Head:'头部受击',Punch_Cross:'后手直拳',Punch_Jab:'前手刺拳',Spell_Simple_Idle_Loop:'蓄力',Spell_Simple_Shoot:'释放法术'}
};
const source={Hips:'pelvis',Chest:'spine_03',Head:'Head'};
const axis={};
for(const s of ['L','R']){
  for(const [role,key] of Object.entries({Arm:'upperarm',Elbow:'lowerarm',Palm:'hand',Leg:'thigh',Knee:'calf',Boot:'foot'}))
    source[role+s]=key+'_'+s.toLowerCase();
  for(const [joint,next] of Object.entries({Arm:'Elbow',Elbow:'Palm',Leg:'Knee',Knee:'Boot'}))
    axis[joint+s]=next+s;
}
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const zero=[0,0,0],identity=[0,0,0,1];
const add=(a,b)=>a.map((n,i)=>n+b[i]),sub=(a,b)=>a.map((n,i)=>n-b[i]);
const dot=(a,b)=>a.reduce((t,v,i)=>t+v*b[i],0);
const unit=a=>{const n=Math.hypot(...a);if(n<1e-6||!Number.isFinite(n))throw Error('关节向量无效');return a.map(x=>x/n)};
const inverse=([x,y,z,w])=>[-x,-y,-z,w];
function mul([x,y,z,w],[a,b,c,d]){
  return [w*a+x*d+y*c-z*b,w*b+y*d+z*a-x*c,w*c+z*d+x*b-y*a,w*d-x*a-y*b-z*c]
}
const rotate=(q,v)=>mul(mul(q,[...v,0]),inverse(q)).slice(0,3);
function readSource(bytes){
  if(sha(bytes)!==sourceHash)throw Error('请使用经核验的 UAL1 Standard 无根位移版本。');
  const len=bytes.readUInt32LE(12),doc=JSON.parse(bytes.toString('utf8',20,len+20)),bin=bytes.subarray(len+28);
  const n=Object.fromEntries(doc.nodes.map((x,i)=>[x.name,i]));
  function value(index,t){
    const a=doc.accessors[index],v=doc.bufferViews[a.bufferView],width={VEC3:3,VEC4:4,SCALAR:1}[a.type];
    const start=(v.byteOffset||0)+(a.byteOffset||0)+t*(v.byteStride||width*4);
    return Array.from({length:width},(_,i)=>bin.readFloatLE(start+4*i));
  }
  function fk(animation,t){
    const nodes=doc.nodes.map(x=>({...x}));
    for(const {sampler,target} of animation?.channels||[]){
      const s=animation.samplers[sampler];
      if(s.interpolation!=='LINEAR'||Math.abs(value(s.input,t)[0]-t/30)>.00001)throw Error('需要 30 fps 线性采样');
      nodes[target.node][target.path]=value(s.output,t);
    }
    const world={};
    function visit(i,q,p){
      const node=nodes[i];
      if(node.scale?.some(v=>Math.abs(v-1)>.0001))throw Error('异常骨骼缩放');
      const rotation=unit(mul(q,node.rotation||identity)),position=add(p,rotate(q,node.translation||zero));
      world[node.name]={position,rotation};
      for(const child of node.children||[])visit(child,rotation,position);
    }
    visit(n.Armature,identity,zero);
    return Object.fromEntries(roles.map(({name})=>[name,world[source[name]]]))
  }
  return {doc,fk};
}
function convert(bytes){
  const {doc,fk}=readSource(bytes),bind=fk(),offset={},clips=[],pieces=[];
  // Neutralize the source bind axes in world space. The target has arms
  // lowered along -Y and no collar, spine or neck helper joints.
  for(const {name} of roles){
    let align=identity;
    if(axis[name]){
      const [x,y,z]=unit(sub(bind[axis[name]].position,bind[name].position));
      align=unit([-z,0,x,1-y]);
    }else if(name.startsWith('Palm')){
      const s=name.at(-1);
      const [x,y,z]=unit(sub(bind[name].position,bind['Elbow'+s].position));
      align=unit([-z,0,x,1-y]);
    }
    offset[name]=mul(inverse(bind[name].rotation),align)
  }
  const leg=Math.hypot(...sub(bind.LegL.position,bind.KneeL.position))+Math.hypot(...sub(bind.KneeL.position,bind.BootL.position));
  for(const [category,group] of Object.entries(names))for(const [original,name] of Object.entries(group)){
    const a=doc.animations.find(x=>x.name===original);
    const frames=doc.accessors[a.samplers[0].input].count;
    const data=Buffer.alloc(frames*(roles.length*4+3)*2);
    let cursor=0;
    const put=(v,factor)=>data.writeInt16LE(Math.round(v*factor),2*cursor++);
    const previous={},loop=original.endsWith('_Loop');
    for(let t=0;t<frames;t++){
      const pose=fk(a,loop&&t===frames-1?0:t),world={};
      for(const v of sub(pose.Hips.position,bind.Hips.position))put(v/leg,8192);
      for(const {name:key,parent} of roles){
        const q=unit(mul(pose[key].rotation,offset[key]));
        let local=unit(mul(inverse(world[parent]||identity),q));
        if(previous[key]&&dot(previous[key],local)<0)local=local.map(x=>-x);
        previous[key]=local;
        world[key]=q;
        local.forEach(v=>put(v,32767));
      }
    }
    const id='ual-'+original.replace(/_Loop$/,'').toLowerCase().replaceAll('_','-');
    clips.push({id,name,category,original,frames,loop,digest:sha(data)});
    pieces.push(data);
  }
  return {manifest:{sourceHash,rig:'humanoid-v1',version:'1',fps:30,clips},data:Buffer.concat(pieces)};
}
module.exports={convert,readSource};
if(require.main===module){
  const [file,dir]=process.argv.slice(2);
  if(!dir||fs.statSync(file).size>8*1024*1024)throw Error('node import-ual.cjs UAL1_Standard.glb 新目录');
  const {manifest,data}=convert(fs.readFileSync(file));
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
  fs.writeFileSync(path.join(dir,'clips.bin'),data,{flag:'wx'});
  console.log(manifest.clips.length,'clips',data.length,'bytes');
}
