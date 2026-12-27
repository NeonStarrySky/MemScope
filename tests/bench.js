'use strict';
const fs = require('node:fs');
const { performance } = require('node:perf_hooks');
const { Trace } = require('../ui/engine.js');

const buffer = fs.readFileSync(process.argv[2]);
const bytes = buffer.byteLength === buffer.buffer.byteLength ? buffer.buffer :
  buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
const at = performance.now();
const trace = new Trace(bytes);
const index = trace.filter();
const indexed = performance.now();
const overview = { base:0, scale:index.map.scale, compact:true };
const request = { pos:index.n, view:overview, trail:0 };
const result = trace.frame(request);
const displayed = performance.now();
if (result.reads !== index.reads || result.writes !== index.writes ||
    result.current.pos !== index.n) throw Error('Count mismatch');
function trial(loops, change) {
  const latencies = [];
  for (let k=0; k<loops; ++k) {
    const req = change(k);
    const start = performance.now();
    trace.frame(req);
    latencies.push(performance.now() - start);
  }
  latencies.sort((a,b) => a-b);
  const quantile = x => +latencies[Math.floor((loops-1)*x)].toFixed(3);
  return {p50:quantile(.5),p95:quantile(.95),max:quantile(1)};
}
const seeks = trial(160,k => ({ ...request, pos:1+((k * 791923) % index.n) }));
const trail = trial(160,k => ({ ...request, trail:16384, pos:1+((k * 791923) % index.n) }));
const addr = index.map.regions[0].base;
const pan = trial(12,k => ({ ...request, view:{ base:addr + k * 4096, scale:64, compact:false } }));
const middle = trial(20,k => ({ ...request, pos:Math.floor(index.n*.61), view:{ base:addr + k*4096, scale:64, compact:false } }));
const select = trial(12,k => ({ ...request, view:{ base:addr + 11*4096, scale:64, compact:false },
  pin:{ lo:addr + k*64, hi:addr + (k+1)*64 } }));
console.log(JSON.stringify({
  n:index.n, size:buffer.byteLength, reads:index.reads, writes:index.writes,
  index_ms:+(indexed-at).toFixed(2), first_overview_ms:+(displayed-indexed).toFixed(2),
  seek_ms:seeks, trail_ms:trail, pan_ms:pan, pan_mid_ms:middle, pick_ms:select, rss_mb:Math.round(process.memoryUsage().rss/1048576)
}));
