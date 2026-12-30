'use strict';
// Adapted from three-rigging-animation:
//   plugins/humanoid-basic-v1/poses.js (breathing and follow-through)
//   plugins/humanoid-greet-v1/index.js (lift, delayed elbow, nod, wave envelope).
// In-place rotations for a Y-up, +Z-facing, arms-down bind pose. Start and end
// exactly at bind so the host owns root motion and ordinary loops stay seamless.
const {sin,cos,PI}=Math;
const smooth=u=>(u=Math.min(1,Math.max(0,u)),u*u*(3-2*u));
function rotation(x,y,z){
  const a=sin(x/2),b=sin(y/2),c=sin(z/2),i=cos(x/2),j=cos(y/2),k=cos(z/2);
  return [a*j*k-i*b*c, i*b*k+a*j*c, i*j*c-a*b*k, i*j*k+a*b*c]; // Rz Ry Rx
}

function idle(t){
  const w=t*PI/2,air=sin(w),lag=phase=>sin(w+phase)-sin(phase);
  const pose={
    Chest:rotation(-.021*air,.023*air,0),
    Head:rotation(-.027*lag(-.35),.045*lag(.37),.018*lag(-.5))
  };
  for(const [side,sign] of [['L',1],['R',-1]]){
    pose['Arm'+side]=rotation(-sign*.061*lag(-.6),0,sign*.019*(1-cos(w)));
    pose['Elbow'+side]=rotation(-.047*(1-cos(w)),0,0);
    pose['Palm'+side]=rotation(.061*(cos(w)-1),0,0);
  }
  return pose;
}

function greet(t){
  const lift=smooth((t-.32)/.92)*(1-smooth((t-2.78)/.94));
  const bend=smooth((t-.45)/.81)*(1-smooth((t-2.94)/.82));
  const nod=smooth((t-.10)/.51)*(1-smooth((t-.69)/.55));
  const wave=sin(2*PI*(t-1.18)/.84)*smooth((t-1)/.35)*(1-smooth((t-2.42)/.48));
  // Map the outward channel to negative Z on the character's right. Keep
  // space beside the helmet; the forearm follows the shoulder on recovery.
  return {
    Chest:rotation(.063*nod,-.065*lift,0),
    Head:rotation(.148*nod+.026*lift,.095*lift,-.075*lift-.018*sin(PI*t/2)),
    ArmR:rotation(-.264*lift,0,-(1.68+.105*wave)*lift),
    ElbowR:rotation(-.19*bend,.15*bend,-(1.07+.29*wave)*bend),
    PalmR:rotation(.028*wave*bend,0,-.22*wave*bend)
  };
}

const upper={
  greet:{name:'Studio_Greet',duration:4,sample:greet},
  idle:{name:'Studio_Idle',duration:4,sample:idle}
};
module.exports={upper,rotation};
