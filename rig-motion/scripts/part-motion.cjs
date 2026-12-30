'use strict';
// Retarget the studio templates to a trusted segmented humanoid controller.
// Preserve its own IK, garment deformation, load and wrist constraints.
const {actions}=require('./collection.cjs');
const {upper,rotation}=require('./poses.cjs');
const locomotion=require('./locomotion.cjs');
const {sampled}=require('./part-library.cjs');
const sides=['L','R'];
const supported=actions.map(a=>a.id);
function neutral(){
  return {x:0,dy:0,z:0,chest:0,twist:0,lean:0,breath:0,nod:0,look:0,tilt:0,
    skirt:0,seat:0,crouch:0,dangle:0,trail:0,flow:0,grip:0,
    braidX:0,braidZ:0,pack:0,leaves:0,held:0,L:Array(9).fill(0),R:Array(9).fill(0)}
}
function measure(rig){
  const {joints:j,semantic}=rig;
  const roles=['Hips','Torso','Head',...sides.flatMap(s=>['Arm.'+s+'/Upper','Arm.'+s+'/Elbow',
    'Arm.'+s+'/Hand','Leg.'+s+'/Upper','Leg.'+s+'/Knee','Leg.'+s+'/Foot'])];
  if(rig.type!=='humanoid'||!semantic?.limits||!rig.apply||
      !roles.every(k=>j?.[k]?.isObject3D)||new Set(roles.map(k=>j[k])).size!==roles.length)
    throw Error('需要分件人形的 15 个独立关节和驱动接口。');
  rig.bind();
  const length=role=>j['Leg.L/'+role].position.length();
  const leg={thigh:length('Knee'),shin:length('Foot')};
  if(![leg.thigh,leg.shin].every(v=>v>0&&Number.isFinite(v))||
      sides.some(s=>!(semantic.feet?.[s]?.ankleHeight>0)||
        ['Knee','Foot'].some(k=>Math.abs(j['Leg.'+s+'/'+k].position.length()-length(k))>1e-4)))
    throw Error('需要对称的双腿和脚底接触点。');
  // Measure vertical damping instead of guessing it from a character name.
  const height=j.Hips.position.y;
  rig.apply({...neutral(),dy:-.05});
  const gain=(height-j.Hips.position.y)/.05;
  rig.bind();
  if(!(gain>.3&&gain<1.5))throw Error('无法校准臀部下降量。');
  return {leg,gain,limits:semantic.limits,ankle:semantic.feet.L.ankleHeight}
}
// Some controllers only lift their long skirt for a kneel. For a chair,
// drape those panels over the lap while leaving the feet flat on the floor.
// Work in pivot metres so duplicate seams and differently scaled bands agree.
function chairPanels(T,rig){
  const skirt=rig.joints.Skirt;
  const panels=(rig.semantic.skirt||[]).filter(o=>skirt&&o.parent===skirt&&o.isMesh);
  if(!panels.length)return;
  const v=new T.Vector3();
  const rows=panels.map(o=>{
    const attr=o.geometry.attributes.position,m=o.matrix.clone();
    const rest=Array.from({length:attr.count},(_,i)=>new T.Vector3().fromBufferAttribute(attr,i).applyMatrix4(m));
    return {attr,rest,inverse:m.invert()}
  });
  const length=Math.max(...rows.map(({rest})=>rest.reduce((a,b)=>Math.max(a,-b.y),0)));
  if(length<.1)return;
  return (weight,back,depth)=>{
    for(const {attr,rest,inverse} of rows){
      rest.forEach(({x,y,z},i)=>{
        const u=Math.max(0,-y/length),lap=Math.min(1,u*2);
        const rise=-y*.62+Math.max(0,z)*.60*Math.sin(Math.PI*u);
        const forward=(1.05-.38*z/depth)*lap;
        v.set(x*(1+.1*lap*weight),y+rise*weight,z+forward*back).applyMatrix4(inverse);
        attr.setXYZ(i,v.x,v.y,v.z)
      });
      attr.needsUpdate=true
    }
  }
}
function adapt(T,ids){
  if(ids.length===1&&ids[0]==='all')ids=supported;
  if(new Set(ids).size!==ids.length||!ids.length||ids.some(id=>!supported.includes(id)))
    throw Error('仅支持不重复的动作 '+supported.join(','));
  const quat=a=>new T.Quaternion().fromArray(a);
  const xyz=a=>a?new T.Euler().setFromQuaternion(quat(a),'ZYX'):{x:0,y:0,z:0};
  return {attach(rig){
    const body=measure(rig),{leg,gain,limits,ankle}=body,length=leg.thigh+leg.shin;
    const drape=chairPanels(T,rig);
    const clips={};
    for(const id of ids){
      if(!upper[id]&&!locomotion.kinds.includes(id)){
        const action=actions.find(a=>a.id===id);
        clips[action.clip]=sampled(T,rig,action,body,neutral,drape);
        continue
      }
      const run=id==='run',gait=run||id==='walk',seat=id==='sit'||id==='stand';
      // The optional plugin's native run can be absent. In that case drive
      // the shared gait with bounded reach, without invoking its run plugin.
      const shortRun=run&&limits.canRun!==true;
      const source=upper[id]||locomotion.create(id,leg,[0,0,0],rotation);
      const {clip,sha256,loop,rig:profile}=actions.find(a=>a.id===id);
      const meta={...source.meta};
      if(gait){
        meta.stride=Math.min(meta.stride,run?(shortRun?.68:.86):.60);
        meta.speed=meta.stride/source.duration
      }
      // A long skirt may limit how far the knees can travel forwards.
      const depth=Math.min(leg.thigh,leg.shin*1.55);
      if(seat){
        // Calibrated reference bench clearance for a pack, a draped skirt,
        // and fitted clothing. Final furniture still belongs to the scene.
        const clearance=limits.load ? .45 : drape ? .064 : .277;
        meta.seatHeight=ankle+leg.shin-clearance*leg.thigh;
        meta.seatZ=-depth
      }
      function sample(time){
        const pose=source.sample(time),p=neutral(),chest=xyz(pose.Chest),head=xyz(pose.Head);
        p.chest=chest.x;p.twist=chest.y;p.lean=chest.z;
        p.nod=head.x;p.look=head.y;p.tilt=head.z;
        if(seat){
          p.z=pose.position[2]*depth/leg.thigh;
          p.dy=pose.position[1]/gain
        }else if(gait){
          p.dy=pose.position[1]*.46/gain;p.x=pose.position[0]*.43;
          p.dangle=p.twist*.82;p.trail=2*p.lean;p.skirt=-p.lean*.7;p.flow=run?.14:.06
        }
        for(const s of sides){
          const sign=s==='L'?1:-1,arm=xyz(pose['Arm'+s]),elbow=xyz(pose['Elbow'+s]),palm=xyz(pose['Palm'+s]);
          const swing=limits.load?(s==='L'?.35:.57):1;
          const wave=id==='greet'&&s==='R';
          const out=(wave?.10:.075)+sign*arm.z*(wave?.45:.5);
          p[s]=[0,0,arm.x*swing,out,elbow.x*swing,sign*elbow.z*.80,palm.x,sign*palm.z,elbow.y];
          if(gait){
            // Recover ankle contacts by forward kinematics, then scale travel and
            // swing clearance independently. Never copy rotations into local axes.
            const foot=new T.Vector3(0,-leg.shin,0).applyQuaternion(quat(pose['Knee'+s]));
            foot.y-=leg.thigh;foot.applyQuaternion(quat(pose['Leg'+s]));
            const z=foot.z*meta.stride/source.meta.stride;
            const liftMax=run?.106*(limits.runLift??(shortRun?.63:1)):.053*(limits.walkLift??1);
            const lift=Math.max(0,pose.position[1]+length+foot.y)*liftMax/(length*(run?.354:.18));
            p[s][0]=z;p[s][1]=lift;
            p.dy=Math.min(p.dy,(Math.sqrt(length**2-z**2)-length+lift)/gain)
          }
        }
        return p
      }
      clips[clip]={period:source.duration,loop,adapter:{id,sha256,rig:profile},meta:source.meta&&meta,sample}
    }
    return {clips,update({clip,time}){
      if(clips[clip].apply)return clips[clip].apply(time);
      const {sample,meta}=clips[clip],p=sample(time);
      rig.apply(p);
      if(drape&&meta?.seatHeight)drape(-p.dy*gain/leg.thigh,-p.z,-meta.seatZ)
    }}
  }}
}
module.exports={adapt,supported};
