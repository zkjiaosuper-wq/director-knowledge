#!/usr/bin/env node
// Uses the exact same bind-pose and keyframe checks as the offline viewer.
const fs=require('node:fs');
const {inspectPath}=require('../motions.js');
const combineMotion=require('../combine.js');
const usage='node scripts/combine.cjs <target.glb> <motion-source.glb> <clip-name> <new.glb>';
function read(path){
 const st=fs.statSync(path);
 if(!st.isFile()||st.size>64*1024*1024)throw Error('请选择不超过 64 MB 的 GLB 文件。');
 return new Blob([fs.readFileSync(path)])
}
async function main(argv){
 if(argv.length===1&&argv[0]==='--help')return console.log(usage);
 const [target,source,name,out]=argv;
 if(argv.length!==4||![target,source,out].every(f=>/\.glb$/i.test(f)))throw Error(usage);
 const clips=inspectPath(source)?.clips.filter(c=>c.name===name);
 if(clips?.length!==1)throw Error('来源模型中找不到唯一同名片段。');
 const data=await combineMotion(read(target),read(source),clips[0].index);
 fs.writeFileSync(out,Buffer.from(await data.arrayBuffer()),{flag:'wx'});
 console.log(JSON.stringify({output:out,added:name,clips:inspectPath(out).clips.map(c=>c.name)}))
}
main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1});
