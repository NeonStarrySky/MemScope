'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { Trace, inspect, CELLS:N, HEADER, STRIDE } = require('../ui/engine.js');
require('../ui/samples.js');

const A = 0x1002ffe0000;
const B = 0x7ff801020000;

function data(n, generate) {
  const buf = new ArrayBuffer(HEADER + STRIDE*n);
  const header = new DataView(buf);
  new Uint8Array(buf).set(Buffer.from('MSCOPE01'));
  for (const [at,val] of [[8,HEADER],[12,STRIDE],[16,64],[20,0],[24,123],[28,1],[48,10000000]]) header.setUint32(at,val,true);
  header.setBigUint64(32,BigInt(B),true);
  header.setBigUint64(40,BigInt(B+65536),true);
  for (let k=0;k<n;k++) {
    const [a,w,size,t=1,sp=false] = generate(k);
    const off = HEADER + k*STRIDE;
    header.setBigUint64(off,BigInt(a),true);
    header.setBigUint64(off+8,BigInt(B+32),true);
    header.setUint32(off+16, size | (w?0x80000000:0) | (sp?0x40000000:0),true);
    header.setUint32(off+20,t,true);
  }
  return buf;
}
function fixture(n) {
  // Interleave sparse pages and consecutive pages with unaligned widths.
  return data(n,k=>[(k%3 ? A : B) + ((k*193) % 16384) + (k%5 === 0 ? 65536 : 0),
    k%4===0,[1,2,4,8,16,32,64,128][k%8],k%7===0 ? 8000 : 22,k%11===0]);
}
function compact(map) { return {compact:true,base:0,scale:map.scale}; }
function simpleGrid(trace, map, view, pos, trail=0) {
  const result = new Uint32Array(4*N);
  const ranks = new Map(Array.from(map.pages, (p,i)=>[p,i]));
  for (let j=Math.max(1,pos-trail+1);j<=pos && trail;j++) add(j);
  if (!trail) for (let j=1;j<=pos;j++) add(j);
  function add(j) {
    const {addr,size,write} = trace.event(j);
    let start = addr - view.base;
    if (view.compact) start = ranks.get(addr-addr%map.unit)*map.unit + addr%map.unit;
    const from = Math.floor(start/view.scale), until = Math.ceil((start+size)/view.scale);
    const offset = write ? N : 0;
    for (let slot=Math.max(0,from);slot<Math.min(N,until);slot++) {
      result[slot+offset] += 1;
      result[slot+offset+2*N] = j;
    }
  }
  return result;
}

test('header and record limits reject malformed input without silent rounding',()=>{
  const b = data(1,()=>[A,false,4]);
  assert.equal(inspect(b).base,B);
  assert.throws(()=>inspect(new ArrayBuffer(0)),/128/);
  assert.throws(()=>inspect(b.slice(0,-1)),/尾部/);
  assert.throws(()=>inspect(b.slice(0,128)),/没有/);
  for (const [off,v] of [[0,1],[16,48],[16,32],[12,16],[20,5],[28,22],[48,0],[52,1000000001],[60,2],[144,0],[144,65537],[144,0x12000001],[132,0x00200000]]) {
    const raw = b.slice(0);
    new DataView(raw).setUint32(off,v,true);
    assert.throws(()=>new Trace(raw));
  }
});
test('a single crossing read paints both cells but counts one event',()=>{
  const t = new Trace(data(1,()=>[A+63,false,2]));
  const a = t.filter();
  const f = t.frame({pos:1,view:{base:A,scale:64}});
  assert.deepEqual([f.reads,f.writes,f.cells[0],f.cells[1],f.cells[2]],[1,0,1,1,0]);
  assert.equal(a.bytes,2);
  assert.equal(t.event(1).pc,B+32);
  assert.equal(t.event(1).addr,A+63);
});
test('the last byte of a page, the next page, and sparse address gaps stay distinct',()=>{
  const trace = new Trace(data(3,k=>[[A+4095,false,4],[B,true,2],[B+1,false,1]][k]));
  const idx = trace.filter();
  assert.deepEqual([...idx.map.pages],[A,A+4096,B]);
  assert.equal(idx.map.regions.length,2);
  assert.equal(trace.pageIndex.lower(A-1),0);
  assert.equal(trace.pageIndex.lower(A+25000),8192);
  assert.equal(trace.pageIndex.lower(B+7),8199);
  const v = compact(idx.map);
  assert.deepEqual(trace.frame({pos:3,view:v}).cells,simpleGrid(trace,idx.map,v,3));
});
test('thread, operation and SP filters preserve original order and reset caches',()=>{
  const t = new Trace(fixture(100100));
  const s = t.filter({tid:8000,op:'write',omitStack:true});
  let i=1;
  for (let k=0;k<100100;k++) {
    if (k%7 || k%4 || k%11===0) continue;
    assert.equal(t.event(i++).original,k+1);
  }
  assert.equal(s.n,i-1);
  assert.equal(t.readCount(s.n),0);
  assert.equal(t.filter({tid:7777}).n,0);
  assert.equal(t.frame({view:{base:0,scale:1},pos:0}).selected,null);
  const all=t.filter();
  assert.equal(all.n,100100);
  for (const n of [1,1023,1024,1025,99000,all.n]) assert.equal(t.readCount(n),n-Math.ceil(n/4));
});
test('filtering stays at or immediately before the raw cursor even on bursty traces',()=>{
  const t = new Trace(data(100,k=>[A+k, k>=10 && k<98, 1,k%3]));
  assert.equal(t.filter({op:'read',anchor:75}).position,10);
  assert.equal(t.event(10).original,10);
  assert.equal(t.filter({op:'write',anchor:75}).position,65);
  assert.equal(t.event(65).original,75);
  assert.equal(t.filter({op:'write',anchor:3}).position,1);
  assert.equal(t.filter({tid:500,anchor:75}).position,0);
  assert.equal(t.filter({anchor:75}).position,75);
});
test('instructions with matching low words are separated, filters can be combined',()=>{
  const buf=fixture(12);
  const d=new DataView(buf);
  d.setBigUint64(HEADER+8,BigInt(B+32-2**32),true);
  const t=new Trace(buf);
  assert.equal(t.filter({pc:B+32}).n,11);
  assert.equal(t.filter({pc:B+32,op:'write'}).n,2);
  assert.equal(t.event(1).original,5);
  assert.equal(t.filter({pc:B+32-2**32,tid:8000,omitStack:true}).n,0);
  const sites=[B+32-2**32];
  assert.equal(t.filter({sites}).n,1);
  assert.equal(t.filter({sites,pc:B+32}).n,0);
  assert.equal(t.filter({sites:[...sites,B+32],op:'write'}).n,3);
  assert.equal(t.filter({sites:[]}).n,0);
  assert.equal(t.filter({sites:null}).n,12);
});
test('cached, sparse, fine, cumulative, filtered and recent grids match a direct scan',()=>{
  const t = new Trace(fixture(222501));
  for (const filter of [{},{op:'read'}]) {
    const index=t.filter(filter);
    assert.ok(t.addressIndex);
    const views=[compact(index.map),{base:A,scale:1},{base:A+352,scale:8},
      {base:A-4096,scale:64},{base:A+131072,scale:4096},{base:B-128,scale:128},
      {base:0,scale:2**36}];
    for(const v of views) {
      for (const [p,trail] of [[index.n,0],[97073,0],[32767,0],[32768,0],[129000,8192],[12003,0],[index.n,0]]) {
        const f=t.frame({pos:p,trail,view:v});
        assert.deepEqual(f.cells,simpleGrid(t,index.map,v,p,trail));
      }
    }
  }
});
test('pinned-cell jumps include spanning operands, retain order, skip the current match and stop at edges',()=>{
  const t = new Trace(fixture(121321)), idx=t.filter();
  const view=compact(idx.map);
  for(const pin of [{lo:A+64,hi:A+128},{lo:B,hi:B+1},{lo:B+50000,hi:B+60000},
                    {lo:1792,hi:8192,compact:true},{lo:A,hi:B+4096*20}]) {
    const hits=[];
    for(let j=1;j<=idx.n;++j) {
      const e=t.event(j);
      const start=pin.compact ? t.pageIndex.offset(e.addr) : e.addr;
      if (start < pin.hi && start+e.size > pin.lo) hits.push(j);
    }
    const m=t.findMatches(pin);
    assert.deepEqual(Array.from(m.indices.subarray(0,m.n)),hits);
    const f=t.frame({view,pin,pos:1,jump:true});
    assert.equal(f.pos,hits[0]||1);
    assert.equal(f.match.prior,0);
    assert.equal(f.match.next,hits[1]||0);
    const last=t.frame({view,pin,pos:idx.n,jump:true});
    assert.equal(last.match.next,0);
    assert.equal(last.match.prior,hits.at(-2)||0);
  }
});
test('adaptive page coarsening and packed multi-page cells preserve coverage',()=>{
  const trace=new Trace(data(100050,k=>[A + k*131072 + k%13,k%3,4]));
  const idx=trace.filter(),v=compact(idx.map);
  assert.ok(idx.map.unit>4096);
  assert.ok(idx.map.pages.length<=32768);
  assert.deepEqual(trace.frame({view:v,pos:idx.n}).cells,simpleGrid(trace,idx.map,v,idx.n));
  for(const addr of [A,A+65536,A+131072*67000]) {
    const pin={lo:addr,hi:addr+8192};
    const m=trace.findMatches(pin);
    assert.equal(m.n,addr===A+65536?0:1);
  }
});
test('three real samples have two matrices and exactly 16,384 paired accesses',()=>{
  for (const [type, encoded] of Object.entries(globalThis.MemScopeSamples)) {
    const b=zlib.gunzipSync(Buffer.from(encoded,'base64'));
    const t=new Trace(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength));
    const index=t.filter(), base=index.map.pages[0];
    assert.deepEqual([index.reads,index.writes,index.bytes],[16384,16384,131072]);
    for(let i=0;i<16384;++i){
      const r=t.event(i*2+1), w=t.event(i*2+2);
      assert.ok(!r.write && w.write && r.size===4 && w.size===4);
      const from=(r.addr-base)/4, to=(w.addr-base-65536)/4;
      if(type==='gather') assert.equal(to,i);
      else assert.equal(to,from%128*128+Math.floor(from/128));
      if(type==='transpose') assert.equal(from,i);
    }
  }
});
