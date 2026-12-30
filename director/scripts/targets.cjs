// Prepare one private, metadata-free variable-size design sheet. No filesystem writes.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');

const limit = 3 * 1024 ** 2;
const jpeg = b => b.length > 4 && b.readUInt16BE(0) === 0xffd8 && b.readUInt16BE(b.length-2) === 0xffd9;
const png = b => b.subarray(0,8).toString('hex') === '89504e470d0a1a0a' &&
  b.subarray(-12).toString('hex') === '0000000049454e44ae426082';
const number = n => String(n+1).padStart(2,'0');
function check(ok, message) {
  if (!ok) throw Error(message);
}

// Tell ffmpeg the exact demuxer and codec. Only the selected bytes travel through
// stdin. No filename, playlist, input options or protocol comes from a project.
function ffmpeg(input, from, to) {
  const r = spawnSync('ffmpeg', [
    '-nostdin','-loglevel','error','-xerror','-max_alloc','134217728','-filter_threads','1',
    '-protocol_whitelist','pipe','-threads','1',...from,'-i','pipe:0',
    '-frames:v','1','-map_metadata','-1','-threads','1',...to,'-f','image2pipe','pipe:1'
  ], {input,timeout:20000,maxBuffer:52*1024**2});
  check(r.error?.code !== 'ENOENT','生成目标图需要 ffmpeg');
  check(!r.error && r.status === 0 && r.stdout.length,'目标图处理失败，请检查图片是否完整、尺寸是否过大');
  return r.stdout;
}

function decode(bytes, edge) {
  check(jpeg(bytes) || png(bytes),'仅支持完整的 PNG 或 JPEG 图片');
  // PPM exposes the dimensions actually decoded, including EXIF rotation.
  const filters=[];
  // Composite transparent drawings over white before resizing or counting detail.
  // Dropping alpha alone would expose hidden pixels in the published JPEG.
  if (png(bytes) && ([4,6].includes(bytes[25]) || bytes.includes('tRNS')))
    filters.push('format=gbrap,negate=components=r+g+b,premultiply=inplace=1,negate=components=r+g+b');
  if (edge) filters.push("scale='min(iw,"+edge+")':'min(ih,"+edge+")':"+
    'force_original_aspect_ratio=decrease:force_divisible_by=4:flags=lanczos');
  const rgb = ffmpeg(bytes, ['-f','image2pipe','-c:v',jpeg(bytes)?'mjpeg':'png',
    '-max_pixels','16777216','-err_detect','explode'],
  [...(filters.length?['-vf',filters.join(',')]:[]),'-pix_fmt','rgb24','-c:v','ppm']);
  const header = /^P6\n(\d+) (\d+)\n255\n/.exec(rgb.toString('ascii',0,64));
  check(header,'解码图像失败');
  const width = Number(header[1]), height = Number(header[2]);
  const pixels = rgb.subarray(header[0].length);
  check(pixels.length === width*height*3,'图像像素数据不完整');
  return {width,height,pixels};
}

function read(file, edge) {
  const sizeOK = s => s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= 24*1024**2;
  check(sizeOK(fs.lstatSync(file)), '目标图须为独立常规文件，每张不超过 24 MiB');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    check(sizeOK(fs.fstatSync(fd)), '目标图文件已变化');
    const bytes = fs.readFileSync(fd);
    check(/\.png$/i.test(file) ? png(bytes) : /\.jpe?g$/i.test(file) && jpeg(bytes),
      '文件扩展名须与 PNG 或 JPEG 内容一致');
    return decode(bytes,edge);
  } finally { fs.closeSync(fd); }
}

// Preserve the original unannotated 4x4 input. Directories and annotated
// sheets carry their real frame count. The pixel budget limits each axis.
function layout(count=16,columns=Math.ceil(Math.sqrt(count))){
  check(Number.isSafeInteger(count)&&count>0&&count<=256,'需提供试景画面，单张拼图不能超过 4096 × 4096');
  check(Number.isSafeInteger(columns)&&columns>=1&&columns<=Math.min(count,16)&&Math.ceil(count/columns)<=16,
    '请按实际画面调整列数，每格至少 256 像素，整图宽高不超过 4096 像素');
  return {count,columns,rows:Math.ceil(count/columns)};
}
function assemble(dir,requested,columns){
  const names=fs.readdirSync(dir).filter(name=>/\.(png|jpe?g)$/i.test(name))
    .sort((a,b)=>parseInt(a,10)-parseInt(b,10));
  check(names.length&&names.every((name,i)=>/^\d+\.(png|jpe?g)$/i.test(name)&&name.split('.')[0]===number(i)),
    '目标图目录请从 01 连续编号，每格一张 PNG 或 JPEG');
  check(requested===undefined||requested===names.length,'取景说明条数和实际图片张数不一致');
  const grid=layout(names.length,columns);
  const {columns:cols,rows}=grid;
  let sheet;
  for(const [i,name] of names.entries()){
    const {width,height,pixels}=read(path.join(dir,name),Math.min(1024,Math.floor(4096/Math.max(cols,rows))));
    if(!sheet)sheet={width:width*cols,height:height*rows,pixels:Buffer.alloc(width*height*cols*rows*3,24)};
    check(sheet.width===cols*width&&sheet.height===rows*height,'目标图请使用一致的画幅和尺寸');
    const stride=width*3;
    for(let y=0;y<height;y++){
      const offset=(Math.floor(i/cols)*height+y)*stride*cols+(i%cols)*stride;
      pixels.copy(sheet.pixels,offset,y*stride,(y+1)*stride);
    }
  }
  return {sheet,grid};
}

function inspect({width,height,pixels},{count,columns,rows}){
  const w=width/columns,h=height/rows,seen=new Map();
  check(Number.isInteger(w)&&Number.isInteger(h)&&w>=256&&h>=256&&width<=4096&&height<=4096,
    '目标图需按指定行列等分，每格宽高至少 256 像素，整图宽高均不超过 4096 像素');
  for(let i=0;i<count;i++){
    const hash = createHash('sha256');
    const x=(i%columns)*w, top=Math.floor(i/columns)*h;
    let varied=false;
    for (let y=top+8;y<top+h-8;y++) {
      const start=3*(y*width+x+8);
      const row=pixels.subarray(start,start+3*(w-16));
      hash.update(row);
      const first=3*((top+8)*width+x+8);
      for (let j=0;!varied && j<row.length;j++)
        varied=Math.abs(row[j]-pixels[first+j%3])>4;
    }
    const key=hash.digest('hex');
    check(varied,'第 '+number(i)+' 格为空白或纯色');
    check(!seen.has(key),'第 '+number(i)+' 格与第 '+seen.get(key)+' 格重复');
    seen.set(key,number(i));
  }
}

function verify(bytes,grid={}) {
  check(Buffer.isBuffer(bytes) && bytes.length<=limit && jpeg(bytes),'目标图应为 3 MiB 以内的 JPEG');
  const decoded=decode(bytes);
  inspect(decoded,layout(grid.count,grid.columns));
  return {width:decoded.width,height:decoded.height,sha256:createHash('sha256').update(bytes).digest('hex')};
}

function build(input,{count,columns}={}) {
  check(path.isAbsolute(input) && fs.realpathSync(input)===input,'请选择无软链接的本机绝对路径');
  const {sheet,grid}=fs.lstatSync(input).isDirectory()
    ? assemble(input,count,columns)
    : {sheet:read(input,count===undefined||(count===16&&(columns??4)===4)?4096:undefined),grid:layout(count,columns)};
  inspect(sheet,grid);
  // A partially filled last row is padding, never another publishable image.
  const used=grid.count%grid.columns;
  if(used)for(let y=sheet.height-sheet.height/grid.rows;y<sheet.height;y++){
    const start=3*y*sheet.width;
    sheet.pixels.fill(24,start+3*used*sheet.width/grid.columns,start+3*sheet.width);
  }
  const raw=['-f','rawvideo','-pix_fmt','rgb24','-s',sheet.width+'x'+sheet.height];
  for (const quality of [3,5,8,12,18,25]) {
    const bytes=ffmpeg(sheet.pixels,raw,['-pix_fmt','yuvj444p','-c:v','mjpeg','-q:v',String(quality)]);
    if (bytes.length<=limit) return {bytes,grid,...verify(bytes,grid)};
  }
  throw Error('目标图细节过多，请降低输入分辨率后重试');
}

// Keep the grid out of card thumbnails. Use the director's selected angles in order.
function poster(bytes,picks,grid={}){
  const {count,columns,rows}=layout(grid.count,grid.columns);
  const {width,height,pixels}=decode(bytes);
  const w=width/columns,h=height/rows;
  check(Number.isInteger(w)&&Number.isInteger(h)&&Array.isArray(picks)&&picks.length>=1&&picks.length<=4&&
    picks.every(x=>Number.isInteger(x)&&x>=1&&x<=count),'请选择有效的封面格号');
  const stride=w*3,out=Buffer.alloc(stride*picks.length*h);
  for(const [n,id] of picks.entries()){
    const i=id-1;
    for(let y=0;y<h;y++){
      const at=((Math.floor(i/columns)*h+y)*width+(i%columns)*w)*3;
      pixels.copy(out,(y*picks.length+n)*stride,at,at+stride);
    }
  }
  return ffmpeg(out,['-f','rawvideo','-pix_fmt','rgb24','-s',(w*picks.length)+'x'+h],
    ['-vf','scale=846:360:force_original_aspect_ratio=increase:flags=lanczos,crop=846:360',
     '-pix_fmt','yuvj420p','-c:v','mjpeg','-q:v','3']);
}
module.exports={build,verify,poster,layout};
