#!/usr/bin/env node
// Read-only rig inspection, for the standalone Skill and the GLB baker.
const fs=require('node:fs');
const {parseArgs}=require('node:util');
const {check,schema,failure}=require('./humanoid.js');
const limit=64*1024*1024;
function inspect(bytes,options={}){
 try{
  const b=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes);
  if(b.length<28||b.length>limit||b.length%4||b.readUInt32LE(0)!==0x46546c67||
     b.readUInt32LE(4)!==2||b.readUInt32LE(8)!==b.length||b.readUInt32LE(16)!==0x4e4f534a)
   return failure('需要不超过 64 MiB 的 GLB 2.0 文件。');
  const n=b.readUInt32LE(12),bin=28+n;
  if(n>8388608||n%4||bin>b.length||b.readUInt32LE(bin-4)!==0x004e4942||
      b.readUInt32LE(bin-8)!==b.length-bin)return failure('需要一个 JSON 区块和一个内嵌 BIN 区块。');
  const doc=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(20,20+n)));
  const size=doc.buffers?.[0]?.byteLength;
  if(doc.buffers?.length!==1||doc.buffers[0].uri!==undefined||!Number.isSafeInteger(size)||
     size<1||Math.ceil(size/4)*4!==b.length-bin)return failure('不支持外部或长度异常的缓冲区。');
  const report=check(doc,options);
  if(report.status==='invalid')return report;
  report.clips=(doc.animations||[]).map((a,i)=>a.name||'动作 '+(i+1));
  return report
 }catch{return failure('GLB 数据不可读，请检查文件头、节点和动画。')}
}
function main(args){
 const {positionals,values}=parseArgs({args,allowPositionals:true,options:{
  schema:{type:'boolean'},help:{type:'boolean'},map:{type:'string'},skin:{type:'string'}
 }});
 if(values.help)return console.log('node scripts/rig.cjs --schema\nnode scripts/rig.cjs input.glb [--map map.json] [--skin 0]');
 if(values.schema)return console.log(JSON.stringify(schema,null,2));
 if(positionals.length!==1)throw Error('需要一个模型路径，参数见 --help。');
 const settings={};
 if(values.map){
  if(fs.statSync(values.map).size>65536)throw Error('关节映射限 64 KiB。');
  settings.mapping=JSON.parse(fs.readFileSync(values.map,'utf8'))
 }
 if(values.skin!==undefined){
  if(!/^\d+$/.test(values.skin))throw Error('蒙皮序号从 0 开始。');
  settings.skin=Number(values.skin)
 }
 const stat=fs.statSync(positionals[0]);
 if(!stat.isFile()||stat.size>limit)throw Error('请选择不超过 64 MiB 的模型文件。');
 const result=inspect(fs.readFileSync(positionals[0]),settings);
 console.log(JSON.stringify(result,null,2));
 if(!result.ok)process.exitCode=1
}
module.exports={inspect,schema};
if(require.main===module)try{main(process.argv.slice(2))}
catch(err){console.error(err.message);process.exitCode=2}
