'use strict';

// The source is a read-only WebView2 shared buffer. Never trust a slot across
// a frame boundary: the client may already be a full revolution ahead.
class StreamData {
  constructor(buffer, bits, rate=8) {
    if (buffer.byteLength !== 12288 + 256*1024*24) throw Error('无效的监视缓冲区。');
    this.shared = new Uint32Array(buffer);
    this.max = 2 ** Math.min(53,bits);
    this.slot = new Uint32Array(6144);
    this.raw = new Uint32Array(131072*6);
    this.times = new Float64Array(131072);
    this.limit = rate===64 ? 1024 : rate===8 ? 192 : 72;
    this.mask = rate===64 ? 1023 : rate===8 ? 511 : 255;
    this.batchSize = rate===1 ? 1024 : 4096/rate;
    this.header = new Uint32Array(32);
    this.head = this.count = this.reads = this.writes = 0;
    this.pageMap = new Map();
    this.pages = [];
    this.ranks = new Map();
    this.focus = null;
    this.scale = 64;
    this.auto = true;
    this.op = 0;
    this.hideStack = false;
    this.pageList = [];
    this.lastRank = this.lastTime = -Infinity;
    this.epoch = this.invalid = this.skipped = this.producerSkipped = 0;
    this.framesWithData = this.skippedHistory = 0;
    this.heat = new Float32Array(4096);
    this.seen = new Float64Array(4096);
    this.pending = new Uint32Array(4096);
    this.last = new Float64Array(2048);
    this.cap = 131072;
    this.latest = null;
    this.pulse = 650;
    this.resets = 0;
  }
  read(now) {
    const d = this.shared;
    if (!d) return 0;
    const head = Atomics.load(d,33);
    this.producerSkipped = d[32];
    this.total = d[34] + d[35]*4294967296;
    this.sent = d[36] + d[37]*4294967296;
    this.missed = d[14];
    if (d[0] === 0x4f43534d && d[1] === 0x31304550) this.header.set(d.subarray(0,32));
    const limit = this.limit; // shed stale work instead of queuing frames
    let left = (head - this.head) >>> 0;
    if (left > limit) {
      this.skipped += left - limit;
      left = limit;
    }
    let added = 0;
    while (left) {
      const seq = (head - --left) >>> 0, i = (seq-1)&this.mask;
      if (!seq) continue;
      if (Atomics.load(d,1280+i) !== seq) { ++this.skipped; continue; }
      const n = d[256+i];
      if (!n || n > this.batchSize) { ++this.skipped; continue; }
      const off = 3072 + i*this.batchSize*6;
      this.slot.set(d.subarray(off,off+n*6));
      if (Atomics.load(d,1280+i) !== seq) { ++this.skipped; continue; }
      added += this.ingest(this.slot,n,now);
    }
    this.head = head;
    if (added) { this.lastTime = now; ++this.framesWithData; }
    return added;
  }
  ingest(data,n,now) {
    const start = this.count;
    let page = null;
    for (let j=0; j<n*6; j+=6) {
      const addr = data[j]+data[j+1]*4294967296, flags = data[j+4];
      const size = flags & 0xffffff;
      if (!size || size > 65536 || flags & 0x3f000000 || addr + size > this.max ||
          data[j+2]+data[j+3]*4294967296 >= this.max) { this.invalid++; continue; }
      const pos = this.count++, slot = (pos & 131071)*6;
      this.times[pos&131071]=now;
      for (let k=0;k<6;k++) this.raw[slot+k] = data[j+k];
      const w = flags >>> 31;
      if (w) ++this.writes; else ++this.reads;
      const base = addr - (addr & 4095);
      if (!page || page.base !== base) {
        page = this.pageMap.get(base);
        if (!page) {
          if (this.pageMap.size >= 4096) {
            // Bounded LRU approximation. Remove an old cohort, not one sort
            // per new page when a sparse workload traverses a large array.
            const all = Array.from(this.pageMap.values()).sort((a,b)=>a.when-b.when);
            for (let l=0;l<1024;l++) this.pageMap.delete(all[l].base);
            this.skippedHistory += 1024;
          }
          page = {base,when:now,reads:0,writes:0,prevR:0,prevW:0,activity:0};
          this.pageMap.set(base,page);
        }
      }
      page.when = now;
      if (w) ++page.writes; else ++page.reads;
      this.mark(addr,size,flags,pos,now);
    }
    if (this.count !== start) this.latest = this.event(this.count-1);
    return this.count-start;
  }
  event(pos) {
    if (pos < 0 || pos < this.count - this.cap || pos >= this.count) return null;
    const i=(pos & 131071)*6, d=this.raw;
    return {addr:d[i]+d[i+1]*4294967296,pc:d[i+2]+d[i+3]*4294967296,
            size:d[i+4]&0xffffff,write:d[i+4]>>>31,sp:!!(d[i+4]&0x40000000),tid:d[i+5],pos};
  }
  mark(addr,size,flags,pos,now,weight=1) {
    const w=flags>>>31;
    if ((this.op && this.op!==w+1) || (this.hideStack && (flags&0x40000000))) return;
    const scale=this.scale, focus=this.focus;
    let off=0;
    if (focus===null) {
      const low=addr&4095, rank=this.ranks.get(addr-low);
      if (low+size>4096) {
        const part=4096-low;
        this.mark(addr+part,size-part,flags,pos,now,weight);
        size=part;
      }
      if (rank===undefined) return;
      off=rank*4096+low;
    } else {
      off=addr-focus;
      if (off+size<=0 || off>=scale*2048) return;
    }
    const lo=Math.max(0,Math.floor(off/scale)), hi=Math.min(2048,Math.ceil((off+size)/scale));
    for (let cell=lo;cell<hi;cell++) {
      const idx=cell+2048*w;
      if (weight===1) ++this.pending[idx]; else this.heat[idx]+=weight;
      this.seen[idx]=now;
      this.last[cell]=pos+1;
    }
  }
  rank(now,force=false,hold=false) {
    if (!force && (now-this.lastRank < 450 || !this.count)) return false;
    this.lastRank=now;
    const list=[];
    for (const p of this.pageMap.values()) {
      p.activity=p.activity*.34+(p.reads-p.prevR)+(p.writes-p.prevW);
      p.prevR=p.reads; p.prevW=p.writes;
      if (now-p.when<2200 || force) list.push(p);
    }
    list.sort((a,b)=>b.activity-a.activity||b.when-a.when||a.base-b.base);
    if (!list.length) return false;
    this.pageList=list.slice(0,6);
    if (hold || this.focus!==null || (!force && this.pages.length && now-this.epoch<1800)) return false;
    const chosen=list.slice(0,128).map(p=>p.base).sort((a,b)=>a-b);
    const scale=clampPow2(chosen.length*2);
    if (chosen.length===this.pages.length && chosen.every((v,i)=>v===this.pages[i])) return false;
    this.pages=chosen;
    this.scale=scale;
    this.ranks=new Map(chosen.map((addr,i)=>[addr,i]));
    this.epoch=now;
    this.rebuild(now);
    return true;
  }
  address(cell) {
    if (cell<0 || cell>=2048) return null;
    const off=cell*this.scale;
    if (this.focus!==null) return this.focus+off;
    const page=this.pages[Math.floor(off/4096)];
    return page==null ? null : page+off%4096;
  }
  cell(addr) {
    if (addr==null) return -1;
    const low=addr&4095;
    const off=this.focus!==null ? addr-this.focus : this.ranks.get(addr-low)*4096+low;
    return off>=0 && off<2048*this.scale ? Math.floor(off/this.scale) : -1;
  }
  rebuild(now,until=this.count) {
    this.heat.fill(0); this.seen.fill(0); this.pending.fill(0); this.last.fill(0);
    ++this.resets;
    for (let pos=Math.max(0,this.count-this.cap);pos<until;pos++) {
      const j=(pos&131071)*6, d=this.raw;
      const t=this.times[pos&131071];
      this.mark(d[j]+d[j+1]*4294967296,d[j+4]&0xffffff,d[j+4],pos,t,
          Math.exp(-Math.max(0,now-t)*2.4/this.pulse));
    }
  }
  decay(elapsed) {
    const f=Math.exp(-elapsed*2.4/this.pulse);
    for (let i=0;i<4096;i++) {
      this.heat[i]=this.heat[i]*f+this.pending[i];
      this.pending[i]=0;
    }
  }
  snapshot() {
    const n=Math.min(this.count,this.cap);
    if (!n || !this.header[0]) return null;
    const d=new Uint32Array(32+6*n);
    d.set(this.header);
    d[7]=3; d[12]=n; d[13]=0; d[14]=this.missed||0; d[15]=0;
    const start=((this.count-n)&131071)*6, first=Math.min(n*6,this.raw.length-start);
    d.set(this.raw.subarray(start,start+first),32);
    if (first<n*6) d.set(this.raw.subarray(0,n*6-first),32+first);
    return d.buffer;
  }
}
function clampPow2(n) { return Math.min(256,Math.max(4,2**Math.ceil(Math.log2(n)))); }
if (typeof module!=='undefined') module.exports=StreamData;
