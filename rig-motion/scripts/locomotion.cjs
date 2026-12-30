'use strict';
// Analytic two-link leg solve in the local Y/Z plane. The lateral roll leans
// into a planted foot. Inverting it at the ankle keeps the sole level.
const {PI,sin,cos,hypot,atan2,acos}=Math;
const smooth=u=>(u=Math.min(1,Math.max(0,u)),u*u*(3-2*u));
const angle=x=>acos(Math.max(-1,Math.min(1,x)));
const specs={
  walk:{duration:1.2,stride:1.64,support:21/36},
  run:{duration:.8,stride:3,support:8/24},
  sit:{duration:2},stand:{duration:1.6}
};
function solve(pose,side,a,b,dx,dy,dz,pitch,rotation){
  const down=hypot(dx,dy),d=hypot(down,dz);
  if(d>a+b+1e-6||d<Math.abs(a-b)-1e-6)throw Error('目标足点超出腿部活动范围。');
  const roll=atan2(dx,dy);
  const hip=-atan2(dz,down)-angle((a*a+d*d-b*b)/(2*a*d));
  const knee=angle((d*d-a*a-b*b)/(2*a*b));
  pose['Leg'+side]=rotation(hip,0,roll);
  pose['Knee'+side]=rotation(knee,0,0);
  // Rx(-hip-knee) Rz(-roll) Rx(pitch)
  const x=(-hip-knee)/2,c=cos(roll/2),s=sin(roll/2);
  pose['Boot'+side]=[c*sin(x+pitch/2),s*sin(x-pitch/2),-s*cos(x-pitch/2),c*cos(x+pitch/2)]
}

// Adapt the phase and contact curves from humanoid-basic-v1. The foot
// travels at -speed during support and matches that velocity on re-entry.
function gait(phase,meta,leg,root,rotation){
  const {support,stride}=meta,run=meta.kind==='run';
  const {thigh,shin}=leg,L=thigh+shin;
  const w=2*PI*(phase-support/2),sway=L*(run?.047:.083)*cos(w);
  const feet=[];
  const down=L*(run?.787-.052*cos(2*w):.909+.068*cos(2*w));
  for(const [side,sign] of [['L',1],['R',-1]]){
    const p=(phase+(sign<0?.5:0))%1;
    const u=Math.max(0,(p-support)/(1-support)),s=sin(PI*u),c=cos(PI*u);
    // Ease the return earlier for short legs. The correction has zero value
    // and velocity at both contacts, avoiding a hard knee extension clamp.
    const recover=(run?3.2:2)*u*u*(1-u)**2*(1-2*u);
    const z=stride*(support/2-p+smooth(u)+recover);
    const lift=L*(run?.354:.18)*s*s*(1+(run?.95:.48)*c*c);
    const pitch=(run?.27:.145)*s*s*(c+.18);
    feet.push({side,sign,lift,z,pitch})
  }
  const twist=(run?.158:.095)*sin(w-.1),lean=(run?.18:.044)+.016*sin(2*w);
  const roll=(run?-.036:-.049)*cos(w);
  const pose={
    position:[root[0]+sway,root[1]+down-L,root[2]],
    Chest:rotation(lean,twist,roll),
    Head:rotation(-.69*lean+.016*cos(2*w-.6),-.72*twist,-.63*roll)
  };
  for(const {side,sign,lift,z,pitch} of feet){
    solve(pose,side,thigh,shin,-sway,down-lift,z,pitch,rotation);
    const swing=sign*sin(w-.16);
    pose['Arm'+side]=rotation((run?.25:.02)-(run?.69:.4)*swing-lean,0,sign*(run?.19:.15));
    pose['Elbow'+side]=rotation(-(run?.85:.19)-(run?.29:.099)*swing,0,0);
    pose['Palm'+side]=rotation(.087*sign*sin(w-.62),0,0)
  }
  return pose
}

function seat(phase,kind,{thigh,shin},root,rotation){
  // Load the feet before rising. Unwind the spine after reaching the seat.
  const u=kind==='sit'?phase:1-phase;
  const reach=smooth((u-.025)/.47)*(1-smooth((u-.61)/.37));
  const bend=smooth((u-.112)/.59),q=bend*bend;
  const lower=thigh*q,back=thigh*smooth((u-.135)/.567);
  const settle=smooth((u-.67)/.33);
  const lean=.325*reach+.038*settle;
  const pose={
    position:[root[0],root[1]-lower,root[2]-back],
    Chest:rotation(lean,0,0),Head:rotation(-.22*reach+.035*settle,0,0)
  };
  for(const [side,sign] of [['L',1],['R',-1]]){
    solve(pose,side,thigh,shin,0,thigh+shin-lower,back,0,rotation);
    pose['Arm'+side]=rotation(-.94*reach-.21*settle,0,sign*(.14*reach+.088*settle));
    pose['Elbow'+side]=rotation(-.33*reach-1.025*settle,0,0);
    pose['Palm'+side]=rotation(.11*reach+.08*settle,0,0)
  }
  return pose
}

function create(kind,leg,root,rotation){
  const {duration,stride,support}=specs[kind],length=leg.thigh+leg.shin;
  const loop=!!stride;
  // The bench is a placement hint for the reference proportions, not geometry.
  const meta=loop?{kind,loop,stride:stride*length,speed:stride*length/duration,support}:
    {kind,loop,seatHeight:length*(.34/.52),seatZ:-leg.thigh};
  return {
    name:'Studio_'+kind[0].toUpperCase()+kind.slice(1),duration,meta,
    sample(t){return loop?gait(t/duration,meta,leg,root,rotation):seat(t/duration,kind,leg,root,rotation)}
  }
}
module.exports={create,kinds:Object.keys(specs)};
