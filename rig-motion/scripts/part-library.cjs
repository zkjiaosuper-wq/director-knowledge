'use strict';
// Map the shared humanoid rotations to audited pivot chains. Keep garment
// shaping in the actor controller, then place the final joints in local space.
const pack=require('./motion-pack.cjs'),actors=require('./actor-motion.cjs');
const {solve}=require('./actor-pose.cjs');
const clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
function sampled(T,rig,action,body,neutral,drape){
  const {id,clip,loop,duration,sha256}=action;
  const {leg,limits,gain}=body,L=leg.thigh+leg.shin;
  const rows=actors.tracks.get(id)?.rows;
  const frames=rows?rows.map(p=>solve(p,leg,[0,0,0],id)):pack.poses(action,leg);
  const j=rig.joints,hip=j.Hips.position.clone();
  const wet=id.startsWith('ual-swim'),air=/^ual-(jump|jog|sprint)/.test(id);
  const seat=/^ual-(sitting|driving)/.test(id);
  const kneel=id==='actor-kneel',low=id==='actor-pick-low';
  const fixing=id==='ual-fixing-kneeling';
  const axes=[['Torso','Chest'],['Head','Head']];
  const legs=[],soles=[];
  for(const s of ['L','R']){
    const root='Leg.'+s+'/';
    axes.push(['Arm.'+s+'/Upper','Arm'+s],['Arm.'+s+'/Elbow','Elbow'+s],['Arm.'+s+'/Hand','Palm'+s],
      [root+'Upper','Leg'+s],[root+'Knee','Knee'+s],[root+'Foot','Boot'+s]);
    for(const n of [root+'Knee',root+'Foot'])legs.push([j[n],j[n].position.clone()]);
    const {sole}=rig.semantic.feet[s];
    soles.push(sole);
    if(kneel||fixing)j[root+'Upper'].traverse(o=>{if(o.isMesh&&o!==sole)soles.push(o)})
  }
  // Calculate sole support in the actor's own shoe geometry, including toe roll.
  const point=new T.Vector3();
  function ground(){
    rig.root.updateMatrixWorld(true);
    let min=Infinity;
    for(const o of soles){
      const attr=o.geometry.attributes.position;
      for(let i=0;i<attr.count;i++)min=Math.min(min,point.fromBufferAttribute(attr,i).applyMatrix4(o.matrixWorld).y)
    }
    return min
  }
  const euler=q=>new T.Euler().setFromQuaternion(new T.Quaternion().fromArray(q),'ZYX');
  function apply(time){
    const frame=clamp(Math.round(time/duration*(frames.length-1)),0,frames.length-1),pose=frames[frame];
    const drop=clamp(-pose.position[1],0,leg.thigh);
    if(rows&&((kneel||low)&&limits.canKneel||limits.load&&!kneel&&!low)){
      rig.apply(rows[frame]);return
    }
    const p=neutral(),chest=euler(pose.Chest),head=euler(pose.Head);
    p.chest=chest.x;p.twist=chest.y;p.lean=chest.z;
    p.nod=head.x;p.look=head.y;p.tilt=head.z;
    p.dy=-drop/gain;p.z=clamp(pose.position[2],-.45*L,.32*L);
    if(rows)for(const key of ['grip','dangle','flow','trail','braidX','braidZ','held','pack','leaves','breath'])p[key]=rows[frame][key];
    const fitted=(drape||limits.load)&&!kneel&&!wet;
    if(fitted&&seat){
      const sit=clamp(drop/(L*.52),0,1);
      p.z=-sit*Math.min(leg.thigh,1.55*leg.shin);
      p.dy=-sit*leg.thigh/gain
    }
    if(fitted&&fixing&&limits.canKneel){p.seat=1;p.dy=-.406;p.z=0}
    for(const s of ['L','R']){
      if(fitted&&(seat||p.seat))continue;
      const q=a=>new T.Quaternion().fromArray(a);
      const ankle=new T.Vector3(0,-leg.shin,0).applyQuaternion(q(pose['Knee'+s]));
      ankle.y-=leg.thigh;
      ankle.applyQuaternion(q(pose['Leg'+s]));
      const z=clamp(ankle.z,-.44*L,.46*L);
      const y=clamp(ankle.y+L-drop,0,.30*L);
      p[s][0]=p.z+z;p[s][1]=y;
      p.dy=Math.min(p.dy,(Math.sqrt(L*L-z*z)-L+y-.001)/gain)
    }
    rig.apply(p);
    // Set the final joint rotations before the actor fits sleeves and trousers.
    // Long skirts and heavy packs use their own lower-body IK and panel solver.
    if(!fitted){
      for(const [o,rest] of legs)o.position.copy(rest);
      j.Hips.position.copy(hip).add(point.fromArray(pose.position));
      if(pose.Hips)j.Hips.quaternion.fromArray(pose.Hips);
    }
    for(const [part,name] of axes){
      if(fitted&&part.startsWith('Leg.'))continue;
      j[part].quaternion.fromArray(pose[name])
    }
    if(kneel){
      // Slender boots leave room to fold back under the body. Keep both
      // knees closer to the midline than the wide, armoured reference rig.
      for(const [s,sign] of [['L',1],['R',-1]]){
        j['Leg.'+s+'/Upper'].rotation.set(-.25,0,sign*.085);
        j['Leg.'+s+'/Knee'].rotation.set(1.99,0,-sign*.085);
        j['Leg.'+s+'/Foot'].rotation.set(.14,0,0);
        j['Arm.'+s+'/Upper'].rotation.set(-.37,0,sign*.14);
        j['Arm.'+s+'/Elbow'].rotation.set(-.57,0,-sign*.15)
      }
    }
    if(fitted&&pose.Hips){
      const tilt=new T.Quaternion().fromArray(pose.Hips);
      if(fixing)tilt.identity();
      j.Torso.quaternion.premultiply(tilt);
      if(air)j.Hips.position.y+=Math.max(0,pose.position[1])
    }
    if(fixing){
      const reach=drape?.52:.13;
      for(const s of ['L','R'])j['Arm.'+s+'/Upper'].rotateX(-reach);
      if(drape)j.Torso.rotateX(-.21)
    }
    if(drape&&!wet&&!p.seat){
      if(seat)drape(-p.dy*gain/leg.thigh,-p.z,Math.min(leg.thigh,1.55*leg.shin));
      else if(drop>.08){
        const f=clamp((drop-.08)/.21,0,1);
        j.Skirt.scale.y=1-.54*f;
        j.Skirt.scale.x=1+.22*f
      }
    }
    return ()=>{
      if(!wet){
        const floor=ground();
        j.Hips.position.y-=air?Math.min(floor,0):floor
      }
    }
  }
  const meta=id==='actor-carry-walk'?{kind:'walk',loop:true,stride:.6*L/.443,speed:.6*L/.443/duration,support:.555}:undefined;
  return {clip,period:duration,intervals:frames.length-1,loop,meta,apply,adapter:{id,rig:action.rig,sha256}}
}
module.exports={sampled};
