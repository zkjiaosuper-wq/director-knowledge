'use strict';
// Convert an actor's pre-IK channels to the studio's Y-up, +Z-forward pose.
const {rotation}=require('./poses.cjs');
const {acos,atan2,cos,hypot,PI,sin,sqrt}=Math;
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
const angle=v=>acos(clamp(v,-1,1));
const sides=[['L',1],['R',-1]];
const sources=new Map([
  ['actor-carry-idle',.443],['actor-carry-walk',.443],
  ['actor-pick-high',.443],['actor-pick-low',.453],['actor-kneel',.453]
]);

// A kneeling hold has two knee contacts, unlike a chair sit. The studio
// characters' tall rigid boots require a raised pelvis instead of heel sitting.
function kneel({thigh,shin},root){
  const unit=(thigh+shin)/.52;
  const rad=PI/180,spread=30*rad,shinYaw=70*rad,lower=117*rad,toe=119.483*rad;
  // Surfaces of the two starter rigs at this angle, measured from their bind pose.
  const kneeHeight=.189034*unit,ankleHeight=.18*unit;
  const pose={position:[root[0],root[1]-(thigh+shin)+thigh*cos(spread)+kneeHeight-ankleHeight,root[2]]};
  for(const [s,sign] of sides){
    // Fold each shin to the outside of the pelvis, not into the thigh shell.
    pose['Leg'+s]=rotation(0,0,sign*spread);
    pose['Knee'+s]=rotation(lower,-sign*shinYaw,-sign*spread);
    pose['Boot'+s]=rotation(toe-lower,0,0)
  }
  return pose
}

function planted(p,a,b,root,scale,compression){
  const length=a+b;
  const dx=p.x*scale,back=p.z*scale;
  let down=length+p.dy*scale*compression;
  const feet=sides.map(([s])=>{
    const z=p[s][0]*scale-back,lift=p[s][1]*scale;
    const d2=length*length-dx*dx-z*z;
    if(!(d2>0))throw Error('动作足点超出目标腿长');
    down=Math.min(down,sqrt(d2)+lift-.001*length);
    return {s,z,lift}
  });
  const pose={position:[root[0]+dx,root[1]+down-length,root[2]+back]};
  for(const {s,z,lift} of feet){
    const y=down-lift,r=hypot(dx,y),d=hypot(r,z);
    if(!(y>0&&d>Math.abs(a-b)))throw Error('目标腿部无法折叠到指定足点');
    const roll=atan2(-dx,y);
    const hip=-atan2(z,r)-angle((a*a+d*d-b*b)/(2*a*d));
    const knee=angle((d*d-a*a-b*b)/(2*a*b));
    pose['Leg'+s]=rotation(hip,0,roll);
    pose['Knee'+s]=rotation(knee,0,0);
    // Invert Rz(roll) Rx(hip+knee) so both soles stay parallel to the ground.
    const x=-(hip+knee)/2,c=cos(roll/2),t=sin(roll/2);
    pose['Boot'+s]=[c*sin(x),t*sin(x),-t*cos(x),c*cos(x)]
  }
  return pose
}

function solve(p,leg,root,kind){
  const source=sources.get(kind),a=leg?.thigh,b=leg?.shin;
  if(!source)throw Error('未知的角色动作');
  if(![a,b].every(v=>Number.isFinite(v)&&v>0)||!Array.isArray(root)||root.length!==3||
    !root.every(Number.isFinite))throw Error('目标骨架尺寸无效');
  const low=kind==='actor-pick-low',high=kind==='actor-pick-high',hold=kind==='actor-kneel';
  // A full source squat would drive the knee plates into the short pelvis.
  const compression=low?.39:high?1-.45*p.crouch:kind==='actor-carry-walk'?.8:1;
  const pose=hold?kneel(leg,root):planted(p,a,b,root,(a+b)/source,compression);
  const pitch=p.chest*(low?.85:high?1-.28*p.crouch:1);
  pose.Chest=rotation(pitch,p.twist,p.lean);
  pose.Head=rotation(p.nod,p.look,p.tilt);
  for(const [s,sign] of sides){
    const [,,arm,out,bend,fold,wrist,turn,yaw]=p[s];
    pose['Arm'+s]=rotation(arm*(high?1+.26*p.crouch:1),0,sign*Math.max(out,.16));
    pose['Elbow'+s]=rotation(bend,yaw,sign*fold);
    pose['Palm'+s]=rotation(clamp(wrist,-.28,.28),0,sign*clamp(turn,-.22,.22))
  }
  if(!Object.values(pose).flat().every(Number.isFinite))throw Error('角色姿态通道无效');
  return pose
}
module.exports={solve,kneel};
