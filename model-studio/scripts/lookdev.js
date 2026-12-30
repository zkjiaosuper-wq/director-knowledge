// Optional, read-only snapshot of a trusted, live Three.js scene. No renderer calls or pixels.
(function(){
'use strict';
const dataSlots=['normalMap','bumpMap','roughnessMap','metalnessMap','aoMap','alphaMap','displacementMap',
  'clearcoatMap','clearcoatNormalMap','clearcoatRoughnessMap','transmissionMap'];
const slots=['map','lightMap','emissiveMap','envMap',...dataSlots];
const lit=color=>!color||color.r>0||color.g>0||color.b>0;
function inspectLookdev(scene,renderer){
  const uses=new Map(),lights=[],risks=[];
  let meshCount=0,casters=0,receivers=0;
  scene.traverseVisible(object=>{
    if(object.isLight){
      const active=object.intensity>0&&(lit(object.color)||(object.isHemisphereLight&&lit(object.groundColor)));
      const shadow=object.isDirectionalLight||object.isPointLight||object.isSpotLight;
      lights.push({name:object.name,type:object.type,intensity:object.intensity,active:!!active,
        castsShadow:!!(active&&shadow&&object.castShadow&&object.shadow&&(object.shadow.intensity??1)>0)});
    }
    if(!object.isMesh||object.count===0||object.geometry?.drawRange?.count===0)return;
    const m=object.material;
    const groups=Array.isArray(m)?object.geometry.groups.filter(g=>g.count>0).map(g=>m[g.materialIndex]):[m];
    const visible=[...new Set(groups.filter(x=>x&&x.visible!==false)
      .map(x=>x.allowOverride===false?x:scene.overrideMaterial||x))];
    if(!visible.length)return;
    meshCount++;
    if(object.castShadow)casters++;
    if(object.receiveShadow&&visible.some(x=>x.isMeshStandardMaterial||x.isMeshPhysicalMaterial||
      x.isMeshPhongMaterial||x.isMeshLambertMaterial||x.isMeshToonMaterial||x.isShadowMaterial))receivers++;
    for(const material of visible)uses.set(material,(uses.get(material)||0)+1);
  });
  const environment={background:!!scene.background,sceneMap:!!scene.environment,intensity:scene.environmentIntensity??1};
  const materialTypes=new Map(),mapCounts=new Map();
  const materials=Array.from(uses,([m,meshes])=>{
    materialTypes.set(m.type,(materialTypes.get(m.type)||0)+1);
    const maps=slots.filter(k=>m[k]);
    for(const k of maps)mapCounts.set(k,(mapCounts.get(k)||0)+1);
    const dataInSRGB=dataSlots.filter(k=>m[k]?.colorSpace==='srgb');
    const pbr=!!(m.isMeshStandardMaterial||m.isMeshPhysicalMaterial);
    const reflection=m.envMap?((m.envMapIntensity??1)>0?'envMap':null):
      pbr&&environment.sceneMap&&environment.intensity>0?'scene.environment':null;
    return {name:m.name,type:m.type,meshes,pbr,roughness:m.roughness,metalness:m.metalness,
      clearcoat:m.clearcoat,transmission:m.transmission,emissive:!!(m.emissive&&lit(m.emissive)&&m.emissiveIntensity>0),
      maps,dataInSRGB,reflection};
  });
  const enabled=renderer?.shadowMap?.enabled??null;
  const shadowLights=lights.filter(l=>l.castsShadow).length;
  const shadows={enabled,lights:shadowLights,casters,receivers,
    complete:enabled===null?null:!!(enabled&&shadowLights&&casters&&receivers)};
  const pbr=materials.filter(m=>m.pbr);
  const missing=pbr.filter(m=>!m.reflection).length;
  if(missing)risks.push(missing+' 个物理材质未见有效环境反射贴图，核对亮面来源。');
  if(pbr.length>1&&pbr.every(m=>m.roughness===pbr[0].roughness&&!m.maps.includes('roughnessMap')))
    risks.push('物理材质使用相同的固定粗糙度，斜看相邻表面能否区分。');
  if(materials.some(m=>m.dataInSRGB.length))risks.push('有表面数据贴图标为 sRGB，按 dataInSRGB 核对。');
  if(pbr.length&&!lights.some(l=>l.active))risks.push('未见启用的场景灯，核对环境照明、自发光或烘焙结果。');
  if(meshCount&&shadows.complete===false)risks.push('标准实时阴影配置不全，核对渲染器、投影灯、投影物与接收面。');
  return {meshCount,materialCount:materials.length,materialTypes:Object.fromEntries(materialTypes),
    mapCounts:Object.fromEntries(mapCounts),materials,lights,environment,shadows,risks,
    limitations:'仅查看可见节点的标准属性。未验证镜头覆盖、AO、烘焙、定制着色或实际阴影效果。风格化取舍由作者判断。'};
}
if(typeof module!=='undefined'&&module.exports)module.exports=inspectLookdev;
else if(typeof window!=='undefined')window.inspectLookdev=inspectLookdev;
})();
