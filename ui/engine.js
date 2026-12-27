/* Pure worker-side trace index. Shared by the desktop, the portable viewer and
 * the Node regression/benchmark harness. Positions are one-based; raw indices
 * and cell numbers are zero-based. Windows user-space VAs are exact Numbers. */
function createTraceCore() {
  'use strict';
  const CELLS = 2048, MAX_EVENTS = 10_000_000, HEADER = 128, STRIDE = 24;
  const LIMIT = 2 ** 53, U32 = 4294967296, BUCKETS = 768, BANDS = 72;
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const pow2 = n => 2 ** Math.ceil(Math.log2(Math.max(1, n)));
  const u64 = (data, i) => data[i] + data[i + 1] * U32;
  const rangeHit = (a, size, lo, hi) => a < hi && a + size > lo;

  function inspect(buffer) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < HEADER)
      throw Error('记录不完整，缺少 128 字节文件头。');
    const d = new Uint32Array(buffer, 0, HEADER / 4);
    if (d[0] !== 0x4f43534d || d[1] !== 0x31304550 || d[2] !== HEADER || d[3] !== STRIDE)
      throw Error('无法识别记录，请打开 MemScope 生成的 .mtrace 文件。');
    const count = (buffer.byteLength - HEADER) / STRIDE;
    if (!Number.isInteger(count)) throw Error('记录尾部不完整，请等采集结束后再打开。');
    if (!count) throw Error('没有采到访问。请减小跳过数量，或在采集时包含动态库。');
    if (count > MAX_EVENTS) throw Error('单份记录最多支持 1,000 万条事件。');
    const base = u64(d, 8), end = u64(d, 10);
    if ((d[4] !== 64 && d[4] !== 32) || d[5] > 1 || d[7] > 4 || d[15] > 1 ||
        end <= base || end > (d[4] === 32 ? U32 : LIMIT) || d[12] < count ||
        d[12] > MAX_EVENTS || d[13] > 1000000000)
      throw Error('文件头中的位数、地址范围或事件数量无效。');
    const bytes = new Uint8Array(buffer, 64, 64);
    const name = new TextDecoder().decode(bytes.subarray(0, bytes.includes(0) ? bytes.indexOf(0) : 64));
    return { name: name || '未命名程序', bits: d[4], libraries: !!d[5], pid: d[6],
      status: d[7], base, end, limit: d[12], skip: d[13], missed: d[14], manual:!!d[15], count };
  }

  function upperBound(array, n, x, lo = 0) {
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (array[mid] <= x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // Bound metadata even for very sparse traces. Coarsening changes the page
  // overview, never the raw addresses or the resolution of the continuous map.
  class PageIndex {
    constructor() { this.unit = 4096; this.map = new Map(); this.recent = new Array(4096); }
    add(addr, size, pos, flags, loWord) {
      const stop = addr + size;
      let base = Math.floor(addr / this.unit) * this.unit;
      const slot = (loWord >>> 12) & 4095;
      const cached = this.recent[slot];
      if (cached && cached.base === base && stop <= base + this.unit) {
        ++cached.count;
        cached.reads += 1 - (flags >>> 31);
        cached.stack += (flags >>> 30) & 1;
        cached.last = pos;
        if (cached.lo > addr) cached.lo = addr;
        if (cached.hi < stop) cached.hi = stop;
        return;
      }
      while (base < stop) {
        let page = this.map.get(base);
        if (!page) {
          page = { base, rank:0, count: 0, reads: 0, stack: 0, first: pos, last: pos,
                   lo: Math.max(base, addr), hi: Math.min(base + this.unit, stop) };
          this.map.set(base, page);
        }
        this.recent[slot] = page;
        ++page.count;
        if (!(flags >>> 31)) ++page.reads;
        if (flags & 0x40000000) ++page.stack;
        page.last = pos;
        page.lo = Math.min(page.lo, Math.max(base, addr));
        page.hi = Math.max(page.hi, Math.min(base + this.unit, stop));
        base += this.unit;
      }
      if (this.map.size > 32768) this.coarsen();
    }
    coarsen() {
      this.unit *= 4;
      const map = new Map();
      for (const p of this.map.values()) {
        const base = Math.floor(p.base / this.unit) * this.unit;
        const old = map.get(base);
        if (!old) map.set(base, { ...p, base });
        else merge(old, p);
      }
      this.map = map;
      this.recent.fill(undefined);
    }
    finish() {
      const ordered = Array.from(this.map.values()).sort((a, b) => a.base - b.base);
      const groups = [];
      let group;
      ordered.forEach((p, rank) => {
        p.rank = rank;
        if (group && group.end === p.base) {
          merge(group, p);
          group.end += this.unit;
        } else {
          group = { ...p, end: p.base + this.unit };
          groups.push(group);
        }
      });
      groups.sort((a, b) => b.count - a.count);
      this.scale = pow2(ordered.length * this.unit / CELLS);
      this.length = Math.ceil(ordered.length * this.unit / this.scale);
      this.pages = Float64Array.from(ordered, p => p.base);
      return { pages: this.pages, unit: this.unit, scale: this.scale, length: this.length,
               regions: groups.slice(0, 256), regionCount: groups.length };
    }
    offset(addr, loWord = addr) {
      const base = Math.floor(addr / this.unit) * this.unit;
      const slot = (loWord >>> 12) & 4095;
      let page = this.recent[slot];
      if (!page || page.base !== base) page = this.recent[slot] = this.map.get(base);
      return page ? page.rank * this.unit + (addr - base) : -1;
    }
    // Unlike offset(), this returns a well-defined insertion point in a gap.
    lower(addr) {
      const i = upperBound(this.pages, this.pages.length, addr) - 1;
      return i < 0 ? 0 : i * this.unit + Math.min(this.unit, addr - this.pages[i]);
    }
  }

  // Counting-sort the event positions by address. For large files this costs
  // four bytes per event. A cell lookup then scans only intersecting buckets.
  // Each event contributes one start, plus spill counts where it crosses an
  // internal boundary. This avoids double-counting an unaligned access on zoom.
  class AddressIndex {
    constructor(pages, n, maxWidth) {
      this.pages = pages;
      this.length = pages.pages.length * pages.unit;
      this.step = Math.min(pages.unit, pow2(Math.max(32, this.length / 65536, maxWidth / 32)));
      this.width = maxWidth;
      const bins = this.length / this.step;
      this.buckets = new Uint16Array(n);
      this.starts = new Uint32Array(bins + 1);
      this.reads = new Uint32Array(bins + 1);
      this.spill = [new Uint32Array(bins), new Uint32Array(bins)];
      this.last = [new Uint32Array(bins), new Uint32Array(bins)];
    }
    add(offset, flags, pos) {
      const bucket = Math.floor(offset / this.step), write = flags >>> 31;
      const end = Math.floor((offset + (flags & 0xffffff) - 1) / this.step);
      this.buckets[pos - 1] = bucket;
      ++this.starts[bucket + 1];
      this.reads[bucket + 1] += 1 - write;
      this.last[write][bucket] = pos;
      for (let i = bucket + 1; i <= end; ++i) {
        ++this.spill[write][i];
        this.last[write][i] = pos;
      }
    }
    finish(trace) {
      for (let i = 1; i < this.starts.length; ++i) {
        this.starts[i] += this.starts[i-1];
        this.reads[i] += this.reads[i-1];
      }
      // Keep separate sorted subranges for reads and writes. Binary searches
      // on them give exact counts up to an arbitrary point in the recording.
      const bins = this.starts.length - 1;
      const cursor = this.starts.slice(), writes = this.starts.slice();
      const cross = new Uint32Array(2 * bins + 1);
      for (let i = 0; i < bins; ++i) {
        writes[i] += this.reads[i+1] - this.reads[i];
        cross[i*2+1] = cross[i*2] + this.spill[0][i];
        cross[i*2+2] = cross[i*2+1] + this.spill[1][i];
      }
      // Limit extra storage for heavily overlapping, wide vector accesses.
      // In those cases the regular checkpoint path remains exact.
      const overlaps = cross[bins*2];
      this.cross = overlaps <= 2000000 ? cross : null;
      this.overflow = this.cross ? new Uint32Array(overlaps) : null;
      const extra = this.cross && cross.slice();
      const list = this.positions = new Uint32Array(this.buckets.length);
      for (let i = 0; i < list.length; ++i) {
        const j = trace.offset(i+1);
        const flags = trace.data[j+4], write = flags >>> 31;
        const bucket = this.buckets[i];
        list[write ? writes[bucket]++ : cursor[bucket]++] = i + 1;
        if (extra && overlaps) {
          const remainder = this.step <= 0x80000000 ? trace.data[j] & (this.step-1) : u64(trace.data,j) % this.step;
          const tail = remainder + (flags & 0xffffff) - 1;
          const end = bucket + Math.floor(tail / this.step);
          for (let k = bucket + 1; k <= end; ++k)
            this.overflow[extra[k * 2 + write]++] = i+1;
        }
      }
      this.buckets = null;
    }
    candidates(lo, hi, compact) {
      if (!compact) { lo = this.pages.lower(lo); hi = this.pages.lower(hi); }
      const first = Math.max(0, Math.floor((lo - this.width + 1) / this.step));
      const end = Math.min(this.starts.length - 1, Math.ceil(hi / this.step));
      const count = this.starts[end] - this.starts[first];
      const reads = this.reads[end] - this.reads[first];
      return [this.starts[first], this.starts[end], first + 1 >= end && (!reads || reads === count)];
    }
    atPosition(view, pos, final) {
      if (view.scale < this.step || view.base % this.step) return null;
      if (!final && !this.cross) return null;
      const cells = new Uint32Array(CELLS * 4);
      let lo = view.compact ? 0 : this.pages.lower(view.base) / this.step;
      for (let cell = 0; cell < CELLS; ++cell) {
        const edge = view.base + (cell + 1) * view.scale;
        const hi = (view.compact ? Math.min(edge, this.length) : this.pages.lower(edge)) / this.step;
        if (hi <= lo) continue;
        if (final) {
          const starts = this.starts[hi] - this.starts[lo];
          const reads = this.reads[hi] - this.reads[lo];
          cells[cell] = reads + this.spill[0][lo];
          cells[CELLS + cell] = starts - reads + this.spill[1][lo];
          let r = 0, w = 0;
          for (let i = lo; i < hi; ++i) {
            r = Math.max(r, this.last[0][i]);
            w = Math.max(w, this.last[1][i]);
          }
          cells[2 * CELLS + cell] = r;
          cells[3 * CELLS + cell] = w;
        } else {
          for (let op = 0; op < 2; ++op) {
            const from = this.cross[2 * lo + op], to = this.cross[2 * lo + op + 1];
            const boundary = upperBound(this.overflow, to, pos, from);
            let count = boundary - from, last = count ? this.overflow[boundary-1] : 0;
            for (let i = lo; i < hi; ++i) {
              const split = this.starts[i] + this.reads[i+1] - this.reads[i];
              const start = op ? split : this.starts[i], end = op ? this.starts[i+1] : split;
              if (start === end) continue;
              const at = upperBound(this.positions, end, pos, start);
              count += at - start;
              if (at > start) last = Math.max(last, this.positions[at-1]);
            }
            cells[op * CELLS + cell] = count;
            cells[(2 + op) * CELLS + cell] = last;
          }
        }
        lo = hi;
      }
      return cells;
    }
  }

  function merge(a, b) {
    a.count += b.count;
    a.reads += b.reads;
    a.stack += b.stack;
    a.last = Math.max(a.last, b.last);
    a.first = Math.min(a.first, b.first);
    a.lo = Math.min(a.lo, b.lo);
    a.hi = Math.max(a.hi, b.hi);
  }

  class Trace {
    constructor(buffer, report = null) {
      this.report = report;
      this.meta = inspect(buffer);
      this.data = new Uint32Array(buffer, HEADER);
      this.threads = new Map();
      this.validate();
    }
    validate() {
      const d = this.data;
      const max = this.meta.bits === 32 ? U32 : LIMIT;
      let previous = d[5], run = 0;
      for (let i = 0; i < d.length; i += 6) {
        if (this.report && !(i & 0xfffff)) this.report('校验记录', 12 * i / d.length);
        const size = d[i + 4] & 0xffffff, tid = d[i + 5];
        if (!size || size > 65536 || (d[i + 4] & 0x3f000000) || u64(d, i) >= max ||
            u64(d, i + 2) >= max || u64(d, i) + size > max)
          throw Error('第 ' + (i / 6 + 1) + ' 条访问的地址、标记或长度无效。');
        if (tid !== previous) {
          this.threads.set(previous, (this.threads.get(previous) || 0) + run);
          if (this.threads.size > 65536) throw Error('记录中的线程数过多。');
          previous = tid;
          run = 0;
        }
        ++run;
      }
      this.threads.set(previous, (this.threads.get(previous) || 0) + run);
      if (this.threads.size > 65536) throw Error('记录中的线程数过多。');
    }
    filter({ op = 'all', tid = null, pc = null, sites = null, omitStack = false, anchor = 1 } = {}) {
      const d = this.data;
      const pcs = sites === null ? null : new Set(sites);
      const filtered = op !== 'all' || tid !== null || pc !== null || pcs || omitStack;
      const order = filtered ? new Uint32Array(this.meta.count) : null;
      this.order = order;
      this.pageIndex = new PageIndex();
      this.cache = null;
      this.match = null;
      const prefix = this.prefix = new Uint32Array(2 + Math.ceil(this.meta.count / 1024));
      let n = 0, reads = 0, bytes = 0, maxWidth = 0;
      for (let i = 0; i < d.length; i += 6) {
        if (this.report && !(i & 0xfffff)) this.report('索引活跃地址', 12 + 33 * i / d.length);
        const flags = d[i + 4], write = flags >>> 31;
        if ((op === 'read' && write) || (op === 'write' && !write) ||
            (omitStack && (flags & 0x40000000)) || (tid !== null && tid !== d[i + 5]) ||
            (pc !== null && pc !== u64(d,i+2)) || (pcs && !pcs.has(u64(d,i+2)))) continue;
        if (order) order[n] = i;
        const size = flags & 0xffffff;
        maxWidth = Math.max(size, maxWidth);
        bytes += size;
        ++n;
        reads += 1 - write;
        if (!(n & 1023)) prefix[n >>> 10] = reads;
        this.pageIndex.add(u64(d, i), size, n, flags, d[i]);
      }
      this.n = n;
      const map = this.pageIndex.finish();
      this.addressIndex = n >= 100000 ? new AddressIndex(this.pageIndex, n, maxWidth) : null;
      this.chunk = Math.max(32768, Math.ceil(n / 128));
      const threads = Array.from(this.threads, ([id, count]) => ({ id, count }))
                           .sort((a, b) => b.count - a.count);
      // An operation or thread filter can remove long stretches of the trace.
      // Keep the last visible event up to the original cursor, or the first
      // visible event if the filter removes every event before it.
      const visible = order ? upperBound(order, n, (anchor - 1) * 6) : anchor;
      const position = n ? clamp(visible, 1, n) : 0;
      return { meta: this.meta, n, position, reads, writes: n - reads, bytes, threads, map,
               timeline: this.timeline(), buckets: BUCKETS, bands: BANDS };
    }
    offset(pos) { return this.order ? this.order[pos - 1] : (pos - 1) * 6; }
    event(pos) {
      if (pos < 1 || pos > this.n) return null;
      const i = this.offset(pos), d = this.data, flags = d[i + 4];
      return { pos, original: i / 6 + 1, addr: u64(d, i), pc: u64(d, i + 2), tid: d[i + 5],
               write: !!(flags >>> 31), stack: !!(flags & 0x40000000), size: flags & 0xffffff };
    }
    readCount(pos) {
      let value = this.prefix[pos >>> 10];
      for (let k = (pos & ~1023) + 1; k <= pos; ++k)
        value += 1 - (this.data[this.offset(k) + 4] >>> 31);
      return value;
    }
    // Horizontal axis: filtered event index. Vertical axis: compacted address.
    // A single read and write density raster replaces millions of DOM nodes.
    timeline() {
      const pixels = new Uint32Array(BUCKETS * BANDS * 2);
      const step = this.pageIndex.pages.length * this.pageIndex.unit / BANDS;
      const dx = BUCKETS / this.n;
      const mapScale = this.pageIndex.scale;
      const summary = new Uint32Array(CELLS * 4);
      const blocks = [summary.slice()];
      for (let k = 0; k < this.n; ++k) {
        if (this.report && !(k & 0x7ffff)) this.report('生成访问时间轴', 45 + 35 * k / this.n);
        const i = this.offset(k + 1);
        const addr = this.pageIndex.offset(u64(this.data, i),this.data[i]);
        const row = Math.min(BANDS - 1, Math.floor(addr / step));
        const col = Math.min(BUCKETS - 1, Math.floor(k * dx));
        const flags = this.data[i + 4], write = flags >>> 31;
        ++pixels[(row * BUCKETS + col) * 2 + write];
        if (this.addressIndex) this.addressIndex.add(addr, flags, k + 1);
        const start = Math.floor(addr / mapScale);
        const last = Math.floor((addr + (flags & 0xffffff) - 1) / mapScale);
        for (let j = start + write * CELLS; j <= last + write * CELLS; ++j) {
          ++summary[j];
          summary[2 * CELLS + j] = k + 1;
        }
        if ((k + 1) % this.chunk === 0) blocks.push(summary.slice());
      }
      if (this.report) this.report('整理读写位置', 80);
      this.addressIndex?.finish(this);
      if (this.report) this.report('准备绘制地图', 100);
      this.overview = { blocks, end:this.n, last:summary };
      return pixels;
    }
    // Only allocate an event list for the cell a person actually pinned.
    findMatches(pin) {
      if (!pin) { this.match = null; return null; }
      const key = pin.lo + '/' + pin.hi + '/' + !!pin.compact;
      if (this.match?.key === key) return this.match;
      const [first, end, sorted] = this.addressIndex ?
        this.addressIndex.candidates(pin.lo, pin.hi, pin.compact) : [0, this.n, true];
      const indexed = this.addressIndex && (sorted || end - first < this.n / 5);
      const count = indexed ? end - first : this.n;
      let indices = new Uint32Array(Math.min(256, count)), n = 0, reads = 0;
      for (let j = 0; j < count; ++j) {
        const pos = indexed ? this.addressIndex.positions[first + j] : j + 1;
        const i = this.offset(pos), d = this.data;
        let addr = u64(d, i);
        if (pin.compact) addr = this.pageIndex.offset(addr,d[i]);
        if (!rangeHit(addr, d[i + 4] & 0xffffff, pin.lo, pin.hi)) continue;
        if (indices.length === n) {
          const larger = new Uint32Array(Math.min(count, n * 2));
          larger.set(indices);
          indices = larger;
        }
        indices[n++] = pos;
        reads += 1 - (d[i + 4] >>> 31);
      }
      if (indexed && !sorted) indices.subarray(0,n).sort();
      return this.match = { key, indices, n, reads };
    }
    accumulate(cells, view, start, end) {
      const d = this.data, scale = view.scale, limit = scale * CELLS;
      for (let pos = start; pos <= end; ++pos) {
        const i = this.offset(pos), addr = u64(d, i);
        const offset = view.compact ? this.pageIndex.offset(addr,d[i]) : addr - view.base;
        if (offset >= limit) continue;
        const flags = d[i + 4], last = offset + (flags & 0xffffff) - 1;
        if (last < 0) continue;
        const a = Math.max(0, Math.floor(offset / scale));
        const b = Math.min(CELLS - 1, Math.floor(last / scale));
        const layer = (flags >>> 31) * CELLS;
        for (let j = a; j <= b; ++j) {
          ++cells[layer + j];
          cells[2 * CELLS + layer + j] = pos;
        }
      }
    }
    grid(view, pos, trail) {
      // A recent window is bounded independently of file size. For cumulative
      // heat, persist at most 128 checkpoints (~4 MiB) for the current view.
      const key = view.base + '/' + view.scale + '/' + view.compact;
      if (trail) {
        const cells = new Uint32Array(CELLS * 4);
        this.accumulate(cells, view, Math.max(1, pos - trail + 1), pos);
        return cells;
      }
      if (!view.compact && this.addressIndex) {
        if (this.cache?.key === key && this.cache.last && this.cache.end <= pos && pos - this.cache.end <= this.chunk) {
          this.accumulate(this.cache.last, view, this.cache.end + 1, pos);
          this.cache.end = pos;
          return this.cache.last.slice();
        }
        const grid = this.addressIndex.atPosition(view, pos, pos === this.n);
        if (grid) {
          this.cache = { key, last:grid, end:pos, blocks:[new Uint32Array(CELLS * 4)] };
          return grid.slice();
        }
        // At byte-level zoom only a small fraction of the address index is visible.
        const idx = this.addressIndex;
        const [start, end] = idx.candidates(view.base, view.base + view.scale * CELLS, false);
        if (end - start < this.n / 8) {
          const cells = new Uint32Array(CELLS * 4);
          for (let j = start; j < end; ++j) {
            const p = idx.positions[j];
            if (p > pos) continue;
            const i = this.offset(p), flags = this.data[i+4];
            const delta = u64(this.data,i) - view.base;
            const lo = Math.max(0, Math.floor(delta / view.scale));
            const hi = Math.min(CELLS, Math.ceil((delta + (flags & 0xffffff)) / view.scale));
            const layer = (flags >>> 31) * CELLS;
            for (let k = lo; k < hi; ++k) {
              ++cells[layer + k];
              const at = 2 * CELLS + layer + k;
              cells[at] = Math.max(cells[at],p);
            }
          }
          this.cache = { key, last:cells, end:pos, blocks:[new Uint32Array(CELLS*4)] };
          return cells.slice();
        }
      }
      if (!view.compact && this.cache?.key !== key)
        this.cache = { key, blocks: [new Uint32Array(CELLS * 4)], end: 0, last: null };
      const cache = view.compact ? this.overview : this.cache;
      const chunk = this.chunk;
      const block = Math.floor(pos / chunk);
      for (let i = cache.blocks.length; i <= block; ++i) {
        const data = cache.blocks[i - 1].slice();
        this.accumulate(data, view, (i - 1) * chunk + 1, i * chunk);
        cache.blocks.push(data);
      }
      const reuse = cache.last && cache.end >= block * chunk && cache.end <= pos;
      const cells = reuse ? cache.last : cache.blocks[block].slice();
      this.accumulate(cells, view, (reuse ? cache.end : block * chunk) + 1, pos);
      cache.last = cells;
      cache.end = pos;
      return cells.slice();
    }
    frame(request) {
      const { pin = null, jump = false, trail = 0, follow = false } = request;
      const view = { ...request.view };
      let pos = clamp(Math.round(request.pos), this.n ? 1 : 0, this.n);
      const match = this.findMatches(pin);
      let hit = match ? upperBound(match.indices, match.n, pos) : 0;
      if (match?.n && jump) {
        hit = Math.max(1, hit);
        pos = match.indices[hit - 1];
      }
      const current = this.event(pos);
      if (follow && !view.compact && current) {
        const span = view.scale * CELLS;
        if (current.addr < view.base || current.addr >= view.base + span)
          view.base = Math.floor(current.addr / span) * span;
      }
      const list = [];
      for (let i = match ? hit : pos; i >= 1 && list.length < 8; --i)
        list.push(this.event(match ? match.indices[i - 1] : i));
      const selected = list[0] || null;
      const prev = match && hit ? match.indices[hit - 1] === pos ? hit - 2 : hit - 1 : -1;
      const prior = match && prev >= 0 ? match.indices[prev] : 0;
      const next = match && hit < match.n ? match.indices[hit] : 0;
      const reads = this.readCount(pos);
      const pair = request.demoPair && !pin && current ?
        [this.event(pos - (current.write ? 1 : 0)), this.event(pos + (current.write ? 0 : 1))] : null;
      return { pos, reads, writes: pos - reads, view, pin, trail, list, current, selected,
        pair: pair && pair[0] && pair[1] && !pair[0].write && pair[1].write ? pair : null,
        match: match && { count: match.n, hit, reads: match.reads, prior, next },
        cells: this.grid(view, pos, trail) };
    }
  }
  return { Trace, inspect, CELLS, MAX_EVENTS, HEADER, STRIDE };
}

function runMemoryWorker(makeCore) {
  const { Trace } = makeCore();
  let trace;
  self.onmessage = event => {
    const { id, type, payload } = event.data;
    try {
      const start = performance.now();
      const report = (label, progress) => self.postMessage({ id, label, progress });
      let result;
      if (type === 'open') {
        const source = new Trace(payload.buffer, payload.buffer.byteLength > 2400000 ? report : null);
        result = source.filter(payload.filter);
        trace = source;
      } else if (type === 'filter') {
        trace.report = trace.meta.count > 100000 ? report : null;
        result = trace.filter(payload);
      } else if (type === 'frame') {
        result = trace.frame(payload);
      } else {
        throw Error('未知操作');
      }
      const transfer = type === 'frame' ? [result.cells.buffer] : [result.timeline.buffer];
      self.postMessage({ id, result, took: performance.now() - start }, transfer);
    } catch (error) {
      self.postMessage({ id, error: error.message });
    }
  };
}

if (typeof module !== 'undefined') module.exports = createTraceCore();
