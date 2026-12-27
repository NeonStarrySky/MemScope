'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const StreamData=require('../ui/stream');
const {Trace}=require('../ui/engine');

function setup(rate=1) {
  const d=new StreamData(new ArrayBuffer(12288+256*24576),64,rate);
  d.shared.set([0x4f43534d,0x31304550,128,24,64,0,78,0,0x400000,0,0x410000,0,262144]);
  return d;
}
function batch(d,seq,n,start=0) {
  const i=(seq-1)&d.mask, offset=3072+i*d.batchSize*6, w=d.shared;
  w[33]=seq; w[256+i]=n; w[1280+i]=seq;
  for (let j=0;j<n;j++) {
    const a=offset+j*6;
    w[a]=start+4*j; w[a+1]=0x132; w[a+2]=0x400201;
    w[a+4]=4+((j&1)*0x80000000); w[a+5]=42;
  }
}

test('slot validation and loss accounting on busy and torn slots',()=>{
  const d=setup(1);
  for(let k=1;k<=400;k++) batch(d,k,1);
  d.shared[1280+399%256]=0;
  d.shared[256+398%256]=1500;
  assert.equal(d.read(5),d.limit-2);
  assert.equal(d.skipped,400-d.count);
  assert.equal(d.read(6),0);
  assert.equal(d.framesWithData,1);
  assert.equal(d.event(0).addr,0x13200000000);
});

test('wrapping display history remains an ordered trace with complete 64-bit PCs and data',()=>{
  const d=setup();
  for(let seq=1;seq<=150;seq++) {
    batch(d,seq,1024,4096*seq);
    assert.equal(d.read(seq),1024);
  }
  assert.equal(d.count,153600);
  assert.equal(d.reads,d.writes);
  assert.equal(d.event(0),null);
  const buf=d.snapshot(), trace=new Trace(buf);
  trace.filter();
  assert.equal(trace.meta.count,131072);
  for (let k of [1,500,32768,100000,131072]) {
    const row=trace.event(k);
    assert.equal(row.addr,0x13200000000+23*4096+(k-1)*4);
    assert.equal(row.pc,0x400201);
    assert.equal(row.tid,42);
    assert.equal(!!row.write,k%2===0);
  }
});
test('page overview, spanning, read/write, stack filter, decay and remap',()=>{
  const d=setup();
  const block=new Uint32Array([4095,0,1,0,4,5,4096,0,2,0,0xc0000004,5]);
  d.ingest(block,2,120); d.rank(120); d.decay(0);
  const a=d.cell(4095), b=d.cell(4096);
  assert.equal(a+1,b);
  assert.equal(d.heat[a],1);
  assert.equal(d.heat[b],1);
  assert.equal(d.heat[b+2048],1);
  assert.equal(d.address(b),4096);
  d.op=2; d.rebuild(120); d.decay(0);
  assert.equal(d.heat[b],0); assert.equal(d.heat[b+2048],1);
  d.hideStack=true; d.rebuild(120); d.decay(0);
  assert.equal(d.heat[b+2048],0);
  d.focus=4095; d.op=0; d.scale=1; d.rebuild(120);
  d.decay(0); assert.deepEqual([...d.heat.slice(0,5)],[1,1,1,1,0]);
  d.decay(650); assert.ok(d.heat[0]<0.1);
  const val=d.heat[0];
  d.rebuild(770); assert.ok(Math.abs(d.heat[0]-val)<1e-5);
});
test('malformed slots never reach the replay queue',()=>{
  const d=setup();
  batch(d,1,4);
  d.shared[3072+4]=0;
  d.shared[3072+6+4]=0x04000004;
  d.shared[3072+12+1]=0xffffffff;
  d.shared[3072+18+3]=0xffffffff;
  assert.equal(d.read(1),0); assert.equal(d.invalid,4);
  assert.equal(d.snapshot(),null);
});
