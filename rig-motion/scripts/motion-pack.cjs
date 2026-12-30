'use strict';
// Decode the studio's compact right-handed, Y-up tracks. Source data never runs as code.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {roles}=require('./rig.cjs').schema;
const sha=data=>createHash('sha256').update(data).digest('hex');
const base=path.resolve(__dirname,'../assets/ual');
const samples=new Map();
const bytesPerFrame=2*(4*roles.length+3);
const check=(x,message)=>{if(!x)throw Error(message)};
function load(){
  if(!fs.existsSync(path.join(base,'manifest.json')))return [];
  const directory=JSON.parse(fs.readFileSync(path.join(base,'manifest.json'),'utf8'));
  const bytes=fs.readFileSync(path.join(base,'clips.bin'));
  check(directory.rig==='humanoid-v1'&&directory.fps===30&&directory.version==='1','动作包格式不匹配');
  let start=0;
  const actions=directory.clips.map(c=>{
    const length=bytesPerFrame*c.frames;
    const data=bytes.subarray(start,start+length);
    check(Number.isInteger(c.frames)&&c.frames>=2&&c.frames<=1800&&data.length===length&&
      /^ual-[a-z0-9-]+$/.test(c.id)&&!samples.has(c.id)&&sha(data)===c.digest,'动作数据校验失败');
    start+=length;
    samples.set(c.id,{data,count:c.frames,loop:c.loop});
    const item={id:c.id,name:c.name,original:c.original,clip:'UAL_'+c.original,category:c.category,
      version:'1',rig:directory.rig,duration:+((c.frames-1)/directory.fps).toFixed(5),loop:c.loop,
      source:'Quaternius · Universal Animation Library',license:'CC0-1.0'};
    return Object.freeze({...item,sha256:sha(JSON.stringify([item,c.digest,'floor-v1']))})
  });
  check(start===bytes.length,'动作包长度异常');
  return actions;
}
const extracted=require('./actor-motion.cjs');
const actions=load().concat(extracted.actions);
const unit=q=>{const n=Math.hypot(...q);check(Math.abs(n-1)<.0002,'无效的四元数');return q.map(x=>x/n)};
const plus=(a,b)=>a.map((x,i)=>x+b[i]);
const product=([x,y,z,w],[i,j,k,s])=>[w*i+x*s+y*k-z*j,w*j+y*s+z*i-x*k,w*k+z*s+x*j-y*i,w*s-x*i-y*j-z*k];
const rotate=(q,v)=>product(product(q,[...v,0]),[-q[0],-q[1],-q[2],q[3]]).slice(0,3);
function sample(doc,rig,action){
  const index=new Map(doc.skins[rig.skin].joints.map(i=>[doc.nodes[i].name,i]));
  const offsets=Object.fromEntries(roles.map(({name})=>[name,doc.nodes[index.get(name)].translation||[0,0,0]]));
  if(extracted.tracks.has(action.id)){
    const {solve}=require('./actor-pose.cjs');
    const frames=extracted.tracks.get(action.id).rows.map(row=>solve(row,rig.locomotion,offsets.Hips,action.id));
    return {index,frames}
  }
  const {data,count}=samples.get(action.id);
  const length=rig.locomotion.thigh+rig.locomotion.shin;
  const sole=offsets.Hips[1]+offsets.LegL[1]-length;
  const result=[];
  // Reconstruct foot support from target lengths instead of copying the adult pelvis height.
  for(let frame=0;frame<count;frame++){
    let cursor=frame*bytesPerFrame;
    function take(n,scale){return Array.from({length:n},()=>{cursor+=2;return data.readInt16LE(cursor-2)/scale})}
    const pose={},root=take(3,8192);
    pose.position=plus(offsets.Hips,root.map(v=>length*v));
    const pos={},rot={};
    for(const {name,parent} of roles){
      pose[name]=unit(take(4,32767));
      rot[name]=parent?product(rot[parent],pose[name]):pose[name];
      pos[name]=parent?plus(pos[parent],rotate(rot[parent],offsets[name])):pose.position;
    }
    if(action.id.startsWith('ual-swim-')){
      pose.position[1]=offsets.Hips[1]+length*(root[1]+1.1);
    }else{
      const floor=Math.min(...['BootL','BootR'].flatMap(k=>[-.18,.27].map(z=>
        pos[k][1]+rotate(rot[k],[0,-sole,z*length])[1])));
      // In-place aerial frames keep their source lift. Supported frames anchor the lower sole.
      const free=/^ual-(jump|jog|sprint)/.test(action.id);
      pose.position[1]-=free?Math.min(floor,0):floor;
    }
    result.push(pose);
  }
  return {index,frames:result};
}
function append(bytes,rig,selected){
  if(!selected.length)return bytes;
  check(rig?.locomotion?.ready&&rig.status==='native','全身动作需要已校准的四肢。');
  const length=bytes.readUInt32LE(12),doc=JSON.parse(bytes.toString('utf8',20,20+length));
  const parts=[bytes.subarray(length+28)];
  let size=parts[0].length;
  function floats(rows,type){
    const values=rows.flat(),b=Buffer.alloc(values.length*4);
    values.forEach((v,i)=>{check(Number.isFinite(Math.fround(v)),'采样越界');b.writeFloatLE(v,4*i)});
    const view=doc.bufferViews.push({buffer:0,byteOffset:size,byteLength:b.length})-1;
    const a={componentType:5126,type,bufferView:view,count:rows.length};
    if(type==='SCALAR'){a.min=[0];a.max=[rows.at(-1)]}
    parts.push(b);size+=b.length;
    check(size<64*1024*1024,'预览副本过大');
    return doc.accessors.push(a)-1
  }
  doc.animations??=[];
  for(const action of selected){
    const {index,frames}=sample(doc,rig,action);
    const input=floats(frames.map((_,i)=>extracted.tracks.has(action.id)?action.duration*i/(frames.length-1):i/30),'SCALAR');
    const clip={name:action.clip,channels:[],samplers:[],extras:{studioLoop:action.loop,source:action.source,license:action.license}};
    if(action.id==='actor-carry-walk'){
      const stride=.60*(rig.locomotion.thigh+rig.locomotion.shin)/.443;
      clip.extras.studioMotion={kind:'walk',loop:true,stride,speed:stride/action.duration,support:.555}
    }
    for(const key of Object.keys(frames[0])){
      const move=key==='position';
      const output=floats(frames.map(row=>row[key]),move?'VEC3':'VEC4');
      const sampler=clip.samplers.push({input,output,interpolation:'LINEAR'})-1;
      clip.channels.push({sampler,target:{node:index.get(move?'Hips':key),path:move?'translation':'rotation'}});
    }
    doc.animations.push(clip);
  }
  doc.buffers[0].byteLength=size;
  const json=Buffer.from(JSON.stringify(doc)),n=Math.ceil(json.length/4)*4,total=n+28+size;
  check(n<=8*1024*1024&&total<=64*1024*1024,'动作文件超出限制');
  const header=Buffer.alloc(n+28,32);
  [0x46546c67,2,total,n,0x4e4f534a].forEach((x,i)=>header.writeUInt32LE(x,4*i));
  json.copy(header,20);
  header.writeUInt32LE(size,n+20);header.writeUInt32LE(0x004e4942,n+24);
  return Buffer.concat([header,...parts])
}
// Decode motion-only data against the target limb lengths. No source scene
// or target mesh is needed for this step.
function poses(action,leg){
  check(samples.has(action.id),'未知外部动作');
  const length=leg.thigh+leg.shin;
  const nodes=roles.map(({name})=>({name,translation:name==='Hips'?[0,length,0]:
    name.startsWith('Knee')?[0,-leg.thigh,0]:name.startsWith('Boot')?[0,-leg.shin,0]:[0,0,0]}));
  const {frames}=sample({nodes,skins:[{joints:nodes.map((_,i)=>i)}]},{skin:0,locomotion:leg},action);
  for(const p of frames)p.position[1]-=length;
  return frames
}
module.exports={actions,append,poses};
