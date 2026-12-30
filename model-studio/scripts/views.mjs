// Portable orthographic clay views, adapting blender-model-studio's common scale.
// Mesh positions and node transforms only. No camera, texture, light or animation loading.
import {deflateSync} from 'node:zlib'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {inspect} from './inspect.mjs'

const size=384
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
function chunk(tag,data){
  const bytes=Buffer.concat([Buffer.from(tag),data])
  let crc=-1
  for(const b of bytes){
    crc^=b
    for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xedb88320:0)
  }
  return Buffer.concat([u32(data.length),bytes,u32((crc^-1)>>>0)])
}
function png(pixels){
  const data=Buffer.alloc((3*size+1)*size)
  for(let i=0;i<pixels.length;i++){
    const offset=Math.floor(i/size)+1+i*3
    data.fill(pixels[i],offset,offset+3)
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([u32(size),u32(size),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT',deflateSync(data)),chunk('IEND',Buffer.alloc(0))])
}

function render(parts,center,scale,[cos,sin]){
  const depth=new Float64Array(size*size).fill(-Infinity)
  const pixels=Buffer.alloc(size*size,238)
  let budget=150000000
  function triangle([x,y,z],[u,v,w],[r,s,t]){
    const ax=u-x,ay=v-y,az=w-z,bx=r-x,by=s-y,bz=t-z
    const nx=ay*bz-az*by,ny=az*bx-ax*bz,nz=ax*by-ay*bx
    if(Math.abs(nz)<1e-9)return
    const diffuse=Math.sign(nz)*(-.44*nx-.60*ny+.66*nz)/Math.hypot(nx,ny,nz)
    const value=Math.round(93+114*Math.max(-.45,diffuse))
    const left=Math.max(0,Math.ceil(Math.min(x,u,r))),right=Math.min(size-1,Math.floor(Math.max(x,u,r)))
    const top=Math.max(0,Math.ceil(Math.min(y,v,s))),bottom=Math.min(size-1,Math.floor(Math.max(y,v,s)))
    if(left>right||top>bottom)return
    budget-=(right-left+1)*(bottom-top+1)
    if(budget<0)throw Error('投影覆盖量过大，请拆分网格后检查')
    for(let j=top;j<=bottom;j++)for(let i=left;i<=right;i++){
      const a=((i-x)*by-(j-y)*bx)/nz,b=(ax*(j-y)-ay*(i-x))/nz
      if(a<0||b<0||a+b>1)continue
      const d=z+a*az+b*bz,k=j*size+i
      if(d>depth[k]){depth[k]=d;pixels[k]=value}
    }
  }
  for(const {pos,idx,m} of parts){
    function vertex(i){
      const n=idx?idx.get(i,0):i
      const x=pos.get(n,0),y=pos.get(n,1),z=pos.get(n,2)
      const [a,b,c]=center.map((origin,k)=>
        (m[k]*x+m[k+4]*y+m[k+8]*z+m[k+12]-origin)*scale)
      return [(size-1)/2+a*cos-c*sin,(size-1)/2-b,a*sin+c*cos]
    }
    for(let i=0;i<(idx?.count??pos.count);i+=3)triangle(vertex(i),vertex(i+1),vertex(i+2))
  }
  return png(pixels)
}

try{
  const [file,out]=process.argv.slice(2)
  if(process.argv.length!==4)throw Error('用法 node views.mjs model.glb new-directory')
  const parts=[]
  let vertices=0
  const stats=inspect(file,(pos,idx,mode,m)=>{
    if(mode!==4||idx&&!idx.get)throw Error('预览仅支持未压缩、可解码的三角列表')
    vertices+=idx?.count??pos.count
    if(vertices>6000000)throw Error('预览超过 200 万个三角面，请分件检查')
    parts.push({pos,idx,m})
  })
  if(!parts.length||stats.警告.length)throw Error('无法完整预览，请检查 inspect.mjs 中的警告')
  const {最小:lo,尺寸:extent}=stats.基础包围盒米
  const center=lo.map((v,i)=>v+extent[i]/2)
  const pixelsPerMeter=size*.88/Math.max(...extent)
  if(!Number.isFinite(pixelsPerMeter)||pixelsPerMeter<=0)throw Error('包围盒尺寸无效')
  const views={front:[1,0],side:[0,1],back:[-1,0]}
  const images=Object.entries(views).map(([name,axis])=>
    [name,render(parts,center,pixelsPerMeter,axis)])
  const report={size,center,pixelsPerMeter,cameras:['+Z','+X','-Z'],...stats}
  mkdirSync(out)
  for(const [name,image] of images)writeFileSync(join(out,name+'.png'),image,{flag:'wx'})
  writeFileSync(join(out,'views.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'})
  console.log(JSON.stringify({out,views:Object.keys(views),pixelsPerMeter,scope:stats.范围}))
}catch(error){
  console.error(JSON.stringify({错误:error.message.slice(0,400)}))
  process.exitCode=1
}
