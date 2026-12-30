// humanoid-v1. Also bundled with the offline board. Semantic coverage never authorizes a transfer.
(() => {
 'use strict';
 const roles=[];
 function role(name,parent,pathAlias,aliases){
  roles.push({name,parent,pathAlias,aliases:[...new Set([name,pathAlias,...aliases])]})
 }
 role('Hips',null,'Hips',['hips','pelvis','Pelvis','mixamorig:Hips','mixamorigHips']);
 role('Chest','Hips','Torso',['chest','upperChest','mixamorig:Spine2','mixamorigSpine2']);
 role('Head','Chest','Head',['head','mixamorig:Head','mixamorigHead']);
 for(const side of ['L','R']){
  const word=side==='L'?'Left':'Right',lower=word.toLowerCase();
  for(const [key,parent,group,part,mixamo,vrm] of [
   ['Arm','Chest','Arm','Upper','Arm','UpperArm'],
   ['Elbow','Arm'+side,'Arm','Elbow','ForeArm','LowerArm'],
   ['Palm','Elbow'+side,'Arm','Hand','Hand','Hand'],
   ['Leg','Hips','Leg','Upper','UpLeg','UpperLeg'],
   ['Knee','Leg'+side,'Leg','Knee','Leg','LowerLeg'],
   ['Boot','Knee'+side,'Leg','Foot','Foot','Foot']
  ])role(key+side,parent,group+'.'+side+'/'+part,[
   word+mixamo,lower+vrm,vrm+'.'+side,'mixamorig:'+word+mixamo,'mixamorig'+word+mixamo
  ])
 }
 const schema={id:'humanoid-v1',units:'m',up:'+Y',front:'+Z',characterLeft:'+X',time:'s',
  quaternion:'xyzw',rootMotion:'in-place',roles};
 const allowed=new Set(roles.map(r=>r.name));
 const index=(i,list)=>Number.isInteger(i)&&i>=0&&i<list.length;
 const array=(x,n)=>Array.isArray(x)&&x.length===n&&x.every(Number.isFinite);
 function failure(reason){
  return {schema:schema.id,ok:false,status:'invalid',matched:0,required:roles.length,mapping:{},issues:[reason]}
 }
 function check(doc,{mapping:overrides={},skin}={}){
  if(!overrides||typeof overrides!=='object'||Array.isArray(overrides)||
     Object.entries(overrides).some(([k,v])=>!allowed.has(k)||typeof v!=='string'||!v.length))
   return failure('映射文件必须是标准关节名到模型内实际关节名的 JSON 对象。');
  const nodes=doc?.nodes,skins=doc?.skins;
  if(doc?.asset?.version!=='2.0'||!Array.isArray(nodes)||nodes.length>8192)return failure('需要有效的 glTF 2.0 节点图。');
  if(!Array.isArray(skins)||!skins.length||skins.length>256)return failure('没有可检查的蒙皮。静态分件请先绑定。');
  if(skin!==undefined&&!index(skin,skins))return failure('皮肤索引超出范围。');
  const parents=nodes.map(()=>-1);
  for(const [i,n] of nodes.entries()){
   if(!n||typeof n!=='object'||Array.isArray(n)||n.children!==undefined&&!Array.isArray(n.children))return failure('无效节点 '+i);
   if(n.matrix!==undefined){
    if(!array(n.matrix,16)||n.scale||n.rotation||n.translation)return failure('节点矩阵异常 '+i)
   }else if(n.translation!==undefined&&!array(n.translation,3)||
     n.rotation!==undefined&&(!array(n.rotation,4)||Math.abs(Math.hypot(...n.rotation)-1)>0.001)||
     n.scale!==undefined&&(!array(n.scale,3)||n.scale.includes(0)))return failure('无效局部变换 '+i);
   for(const c of n.children||[]){
    if(!index(c,nodes)||parents[c]!==-1)return failure('父节点重复或无效 '+c);
    parents[c]=i
   }
  }
  const queue=parents.flatMap((p,i)=>p<0?[i]:[]);
  for(let i=0;i<queue.length;i++)queue.push(...(nodes[queue[i]].children||[]));
  if(queue.length!==nodes.length)return failure('关节层级存在循环。');
  const roots=doc.scenes?.[doc.scene??0]?.nodes;
  if(!Array.isArray(roots)||new Set(roots).size!==roots.length||!roots.every(i=>index(i,nodes)&&parents[i]===-1))return failure('默认场景根节点无效。');
  const active=new Set(roots);
  for(const i of queue)if(active.has(parents[i]))active.add(i);
  const used=new Set();
  for(const i of active){
   const n=nodes[i];
   if(n.skin==null)continue;
   if(!index(n.skin,skins)||!Array.isArray(doc.meshes)||!index(n.mesh,doc.meshes)||!doc.meshes[n.mesh]?.primitives?.length||!Array.isArray(doc.accessors))return failure('蒙皮没有关联有效网格。');
   const primitives=doc.meshes[n.mesh].primitives;
   if(!Array.isArray(primitives)||!primitives.every(p=>{
    const a=p?.attributes,j=doc.accessors?.[a?.JOINTS_0],w=doc.accessors?.[a?.WEIGHTS_0];
    return a&&[a.JOINTS_0,a.WEIGHTS_0,a.POSITION].every(i=>index(i,doc.accessors))&&
     doc.accessors[a.POSITION]?.type==='VEC3'&&Number.isSafeInteger(j?.count)&&!j.normalized&&j.type==='VEC4'&&[5121,5123].includes(j.componentType)&&w?.type==='VEC4'&&
     (w.componentType===5126||w.normalized&&[5121,5123].includes(w.componentType))&&
     j.count>0&&j.count===w.count&&w.count===doc.accessors?.[a.POSITION]?.count
   }))return failure('请检查 JOINTS_0、WEIGHTS_0 和 POSITION 的类型与顶点数。');
   used.add(n.skin)
  }
  if(!used.size||skin!==undefined&&!used.has(skin))return failure('所选蒙皮没有被默认场景的网格使用。');
  function evaluate(i){
   const joints=skins[i]?.joints;
   if(!Array.isArray(joints)||!joints.length||joints.length>2048||
      new Set(joints).size!==joints.length||!joints.every(j=>active.has(j)))return failure('蒙皮关节重复或不在默认场景。');
   const names=new Map(),assigned=new Map(),mapping={},issues=[];
   for(const j of joints){
    const name=nodes[j].name;
    if(typeof name==='string'&&name){
     if(!names.has(name))names.set(name,[]);
     names.get(name).push(j)
    }
   }
   for(const r of roles){
    const options=Object.hasOwn(overrides,r.name)?[overrides[r.name]]:r.aliases;
    const hits=options.flatMap(name=>names.get(name)||[]);
    if(hits.length!==1){issues.push(r.name+(hits.length?' 匹配多个关节，请明确映射':' 缺少关节'));continue}
    const j=hits[0];
    if(assigned.has(j)){issues.push(r.name+' 与 '+assigned.get(j)+' 重复使用同一个关节');continue}
    mapping[r.name]=nodes[j].name;assigned.set(j,r.name)
   }
   let native=true;
   for(const [j,name] of assigned){
    const parent=roles.find(r=>r.name===name).parent;
    let p=parents[j];
    if(nodes[j].name!==name||parent&&assigned.get(p)!==parent)native=false;
    while(p!==-1&&!assigned.has(p))p=parents[p];
    if((assigned.get(p)??null)!==parent)issues.push(name+' 的上级应为 '+(parent||'骨架根')+'，实际为 '+(assigned.get(p)||'无'));
   }
   const ok=!issues.length;
   return {schema:schema.id,ok,status:ok?native?'native':'mapped':'incomplete',
    skin:i,joints:joints.length,matched:assigned.size,required:roles.length,mapping,issues}
  }
  const reports=Array.from(skin===undefined?used:[skin],evaluate);
  const invalid=reports.find(r=>r.status==='invalid');
  if(invalid)return invalid;
  const best=reports.sort((a,b)=>Number(b.ok)-Number(a.ok)||b.matched-a.matched||a.skin-b.skin)[0];
  if(reports.filter(r=>r.ok).some(r=>skins[r.skin].joints.join(',')!==skins[best.skin].joints.join(',')))
   return failure('存在多套人形蒙皮，请用 --skin 指定索引。');
  return best
 }
 function upperBody(doc,rig){
   const check=(ok,message)=>{if(!ok)throw Error(message)};
   const index=new Map(doc.skins[rig.skin].joints.map(i=>[doc.nodes[i].name,i]));
   const names=new Set(Object.keys(rig.mapping)),seenNames=new Set();
   for(const n of doc.nodes){
     // Three.js strips these characters before matching a track by bone name.
     const name=typeof n.name==='string'?n.name.replace(/\s/g,'_').replace(/[\[\].:\/]/g,''):'';
     if(!names.has(name))continue;
     check(!seenNames.has(name),'存在重复的关节名 '+name);
     seenNames.add(name)
   }
   const parent=new Map();
   for(const [i,n] of doc.nodes.entries())for(const child of n.children||[])parent.set(child,i);
   // Matching names do not establish that these local axes match the sampled curves.
   for(const key of ['Head','PalmL','PalmR']){
     const seen=new Set();
     for(let i=index.get(key);i!==undefined;i=parent.get(i)){
       check(!seen.has(i),'骨架包含循环。');
       seen.add(i);
       const n=doc.nodes[i],q=n.rotation||[0,0,0,1],s=n.scale||[1,1,1];
       check(!n.matrix&&Math.hypot(q[0],q[1],q[2])<1e-6&&Math.abs(Math.abs(q[3])-1)<1e-6&&
         s.length===3&&s.every(v=>Math.abs(v-1)<1e-6),'请先校准上身及父节点的绑定轴向和单位缩放。');
     }
   }
   for(const side of ['L','R']){
     const arm=index.get('Arm'+side),elbow=index.get('Elbow'+side),palm=index.get('Palm'+side);
     check(parent.get(arm)===index.get('Chest')&&parent.get(elbow)===arm&&parent.get(palm)===elbow,
       '动作模板要求胸、上臂、前臂和手掌直接相连。');
     const sign=side==='L'?1:-1;
     check(sign*doc.nodes[arm].translation?.[0]>0,'请确认角色面向 +Z、左肩朝 +X。');
     for(const i of [elbow,palm]){
       const [x,y,z]=doc.nodes[i].translation||[];
       check(y<0&&Math.hypot(x,z)<=-.20*y,'动作模板要求双臂在绑定态自然下垂。');
     }
   }
 }
 // The leg solver requires straight, symmetric chains with a known flexion axis.
 function lowerBody(doc,rig){
  const joints=new Map(doc.skins[rig.skin].joints.map(i=>[doc.nodes[i].name,doc.nodes[i]]));
  const at=name=>joints.get(name).translation||[0,0,0];
  const lengths=[];
  for(const side of ['L','R']){
   if((side==='L'?1:-1)*at('Leg'+side)[0]<=0)throw Error('请核对左右髋，左侧应在 +X。');
   for(const key of ['Leg','Knee','Boot']){
    const bone=joints.get(key+side),q=bone.rotation||[0,0,0,1];
    if(bone.matrix||Math.hypot(...q.slice(0,3))>1e-6||
       bone.scale?.some(v=>Math.abs(v-1)>1e-6))throw Error('请先校准下肢各关节的局部轴和单位缩放。');
    if(key==='Leg')continue;
    const [x,y,z]=at(key+side);
    if(y>=-1e-5||Math.hypot(x,z)>1e-6)throw Error('膝、踝应沿局部 -Y 排列。弯腿绑定需先校准。');
    lengths.push(-y)
   }
  }
  const [thigh,shin,a,b]=lengths;
  if(Math.max(Math.abs(thigh-a),Math.abs(shin-b),Math.abs(at('LegL')[1]-at('LegR')[1]))>1e-6||
     thigh/shin<.7||thigh/shin>1.45)throw Error('步态模板需要左右等长、大腿与小腿比例在 0.7 到 1.45 之间的腿。');
  return {ready:true,thigh,shin}
 }
 function report(doc,options){
  const result=check(doc,options);
  if(!result.ok)return result;
  if(result.status!=='native'){
   result.template={ready:false,reason:'请先校准绑定姿势、重定向到目标骨架并复验。'};
  }else{
   try{
    upperBody(doc,result);
    result.template={ready:true,reason:'上身绑定符合待机和招呼模板。请复核关节形变与穿插。'}
   }catch(e){result.template={ready:false,reason:e.message}}
  }
  result.locomotion={ready:false,reason:result.template.reason};
  if(result.template.ready){
   try{result.locomotion=lowerBody(doc,result)}
   catch(e){result.locomotion={ready:false,reason:e.message}}
  }
  return result
 }
 const api={schema,check:report,failure};
 if(typeof module!=='undefined'&&module.exports)module.exports=api;
 if(typeof window!=='undefined')window.StudioRig=api;
})();
