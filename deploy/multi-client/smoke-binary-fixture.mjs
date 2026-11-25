// Generates/removes only a deterministic synthetic PNG for deployment smoke tests.
import assert from 'node:assert/strict';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
const [action,name]=process.argv.slice(2);
const workspace=process.env.DC_SHARED_WORKSPACE;
assert(path.isAbsolute(workspace??'')&&/^dc-binary-smoke-[a-f0-9]{12,32}\.png$/.test(name??''));
const root=await fs.realpath(workspace);
assert((await fs.lstat(workspace)).isDirectory()&&root!==path.parse(root).root);
const file=path.join(root,name);
function crc32(b){let x=0xffffffff;for(const v of b){x^=v;for(let i=0;i<8;i++)x=(x>>>1)^((x&1)?0xedb88320:0);}return (x^0xffffffff)>>>0;}
function chunk(type,data){const t=Buffer.from(type),len=Buffer.alloc(4),crc=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([t,data])));return Buffer.concat([len,t,data,crc]);}
const width=128,height=128,header=Buffer.alloc(13);
header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
const raw=Buffer.alloc(height*(width*3+1));let seed=0x12345678;
for(let y=0;y<height;y++)for(let x=1;x<=width*3;x++){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;raw[y*(width*3+1)+x]=seed&255;}
const data=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
const hash=createHash('sha256').update(data).digest('hex');
assert(data.length>24*1024);
if(action==='create')await fs.writeFile(file,data,{flag:'wx',mode:0o600});
else if(action==='remove'){const s=await fs.lstat(file);assert(s.isFile()&&!s.isSymbolicLink()&&s.size===data.length);assert((await fs.readFile(file)).equals(data));await fs.unlink(file);}
else throw Error('Use create or remove');
console.log(JSON.stringify({action,name,bytes:data.length,sha256:hash}));
