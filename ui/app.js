'use strict';

const $ = id => document.getElementById(id);
const set = (id, value) => {
  const el = $(id), str = String(value);
  if (el.textContent !== str) el.textContent = str;
};
const numberFormat = new Intl.NumberFormat('en-US');
const num = n => numberFormat.format(n);
const digits = (n, width = 0) => n.toString(16).toUpperCase().padStart(width, '0');
const hex = n => '0x' + digits(n, S.index?.meta.bits === 32 ? 8 : 12);
const clamp = (x, min, max) => Math.max(min, Math.min(max, x));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const bytes = n => {
  let i = 0;
  while (n >= 1024 && i < 4) { n /= 1024; ++i; }
  return Number(n.toFixed(2)) + ' ' + ['B','KiB','MiB','GiB','TiB'][i];
};
const emptyFilter = () => ({ op:'all', tid:null, pc:null, sites:null, omitStack:false });
const S = {
  index:null, frame:null, source:null, worker:null, view:null, pos:1,
  pin:null, hover:-1, keyCell:-1, follow:false, mode:'trail', trail:0,
  filter:emptyFilter(), playing:false, rate:2000, loop:false, busy:0, links:true,
  perf:{ index:0, frame:0 }, live:false, frozen:false, revision:0, hoverPoint:null, filterAnchor:null
};
const streaming = () => S.live && !S.frozen;
const demos = {
  transpose:{ name:'矩阵转置', icon:'grid', sub:'按行读取，按列写入', hint:'为什么写入形成了竖条？' },
  tiled:{ name:'分块转置', icon:'layers', sub:'每次处理一个 16 × 16 小块', hint:'分块后，访问范围有什么变化？' },
  gather:{ name:'随机读取', icon:'scatter', sub:'从随机位置读取，按顺序写入', hint:'为什么读取分散、写入连续？' }
};
const { N, W, H, cellFor, addressFor, toAddress } = MemoryPaint;
const paint = new MemoryPaint.Renderer($('matrix'), $('marks'), $('density'), redraw);
const maxBytes = 128 + 24 * 10_000_000;
const html = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = text;
  return el;
};
let toastTimer, busyTimer, serial = 0, pending = false, again = false, wantJump = false;
let frameStart, framePos, raf = 0, gridKey = '', lastSelected = '', lastLog = '', lastStats = '';
let resizeId = 0;
let logCapacity = 8;
const pressed = (el, yes) => el.setAttribute('aria-pressed', String(yes));
function toast(message, duration = 2700) {
  clearTimeout(toastTimer);
  set('toast', message);
  $('toast').hidden = false;
  toastTimer = setTimeout(() => $('toast').hidden = true, duration);
}
function notice(message, retryKey) {
  $('notice').hidden = !message;
  $('notice').querySelector('span').textContent = message || '';
  $('reopen').hidden = !retryKey;
  $('reopen').onclick = retryKey ? () => send({ action:'reopen', key:retryKey }) : null;
}
$('notice').querySelector('button.icon').onclick = () => notice('');
function busy(label, cancel) {
  clearTimeout(busyTimer);
  $('cancelLoad').hidden = !cancel;
  $('cancelLoad').onclick = cancel || null;
  if (!label) { $('busy').hidden = true; return; }
  set('busyText', label);
  $('busyProgress').hidden = true;
  busyTimer = setTimeout(() => $('busy').hidden = false, 160);
}
function progress(label, percent) {
  const value = clamp(Math.round(percent),0,100);
  set('busyText',label + ' · ' + value + '%');
  $('busyProgress').hidden = false;
  $('busyProgress').value = value;
}

function makeWorker() {
  const src = '(' + runMemoryWorker.toString() + ')(' + createTraceCore.toString() + ')';
  const url = URL.createObjectURL(new Blob([src], { type:'text/javascript' }));
  const worker = new Worker(url);
  URL.revokeObjectURL(url);
  const requests = new Map();
  const fail = message => {
    for (const { reject } of requests.values()) reject(Error(message));
    requests.clear();
  };
  worker.onerror = e => fail(e.message || '后台计算失败，请重新打开记录。');
  worker.onmessage = ({ data }) => {
    const r = requests.get(data.id);
    if (!r) return;
    if (data.progress != null) {
      if (r.revision === S.revision) progress(data.label,data.progress);
      return;
    }
    requests.delete(data.id);
    if (data.error) r.reject(Error(data.error));
    else r.resolve(data);
  };
  return {
    send(type, payload, transfer = []) {
      const id = ++serial;
      return new Promise((resolve, reject) => {
        requests.set(id, { resolve, reject, revision:S.revision });
        worker.postMessage({ id, type, payload }, transfer);
      });
    },
    close() { worker.terminate(); fail('记录已切换'); }
  };
}

function overview(index) { return { base:0, scale:index.map.scale, compact:true }; }
function fitRegion(region) {
  const scale = 2 ** Math.max(0, Math.ceil(Math.log2((region.hi - region.lo) / N)));
  const base = Math.floor(region.lo / scale) * scale;
  if (base + N * scale < region.hi) return { base:Math.floor(base / (2 * scale)) * 2 * scale, scale:scale * 2, compact:false };
  return { base, scale, compact:false };
}
function initialView() {
  const regions = S.index.map.regions;
  return regions.length === 1 ? fitRegion(regions[0]) : overview(S.index);
}
function resetUI() {
  S.frame = null;
  S.hover = S.keyCell = -1;
  S.pin = null;
  S.follow = false;
  S.hoverPoint = null;
  hideTip();
  gridKey = lastSelected = lastLog = lastStats = '';
  $('empty').hidden = !!S.index.n;
  paint.resize();
  paint.graph(S.index);
  drawRuler();
  syncTools();
}

function showIndex(result, source, keep = false) {
  const v = S.view;
  const keepView = keep && result.n && v && !v.compact && S.source?.sites === S.filter.sites &&
    result.map.regions.some(r => r.lo < v.base + N * v.scale && r.hi > v.base);
  S.index = result;
  S.source = source;
  source.sites = S.filter.sites;
  S.view = keepView ? v : initialView();
  S.pos = result.n ? keep ? result.position
    : source.demo ? 20958 : result.n : 0;
  if (!keep) {
    S.filterAnchor = null;
    S.loop = !!source.demo;
    S.trail = 0;
    S.mode = source.demo || source.live ? 'trail' : 'heat';
    S.rate = source.demo ? 2000 : result.n > 400_000 ? 100_000 : 10_000;
  }
  const { meta } = result;
  set('sourceName', source.demo ? demos[source.demo].name : meta.name);
  set('sourceTag', source.demo ? '实测示例' : source.live ? !S.live ? '预览快照' : S.frozen ? '预览暂停' : '实时预览' : meta.bits === 64 ? 'x64' : 'x86');
  set('lesson', source.demo ? demos[source.demo].hint : source.live ?
    '预览 #' + num(source.offset + 1) + ' – #' + num(source.offset + meta.count) : '如何读懂这张内存地图？');
  $('source').title = source.demo ? '切换示例或打开记录' : meta.name;
  if (source.sample) {
    set('sourceTag','监视样本 · 1/'+source.sample);
    set('lesson','已保留 '+num(meta.count)+' 个样本');
  }
  let message = source.sample ? '监视快照仅含最近接收的样本。'+(source.sample>1?'约每 '+source.sample+' 次选 1 次。':'')+
    '会话中共跳过 '+num(source.loss)+' 批。' : '';
  if (!source.demo && !source.live && !source.report) {
    if (meta.status === 0) message = '这份记录没有结束标记，当前显示可读取的完整事件。';
    if (meta.status === 2) message = '已记录 ' + num(meta.count) + ' 次访问，达到设定上限。目标程序可以继续运行。';
    if (meta.status === 3) message = '已停止采集，保留了 ' + num(meta.count) + ' 次已写入的访问。';
    if (meta.status === 4) message = '记录写入异常，请检查磁盘空间。当前显示可读取的完整事件。';
    if (meta.missed) message += ' 有 ' + num(meta.missed) + ' 个指令位置未能采集。';
    if (source.warning) message += ' ' + source.warning;
  }
  notice(message);
  showFunctions(source.report);
  resetUI();
}

async function openBuffer(buffer, source) {
  const token = ++S.revision;
  stopPlayback();
  closeMenu();
  S.busy = token;
  const candidate = source.live && S.source?.live && S.worker ? S.worker : makeWorker();
  let cancelled = false;
  if (!source.live) busy('正在解析访问记录…', () => {
    cancelled = true;
    candidate.close();
  });
  try {
    const filter = emptyFilter();
    const reply = await candidate.send('open', { buffer, filter }, [buffer]);
    if (token !== S.revision) { if (candidate !== S.worker) candidate.close(); return; }
    if (candidate !== S.worker) S.worker?.close();
    S.worker = candidate;
    S.filter = filter;
    S.perf.index = reply.took;
    showIndex(reply.result, source);
  } catch (e) {
    if (candidate !== S.worker) candidate.close();
    if (token === S.revision) {
      const message = cancelled ? '已取消加载。' : '记录未打开。' + e.message;
      if (source.key) {
        notice(message + '完整文件保存在 ' + source.path, source.key);
        if (S.source?.live) {
          S.source.fullKey = source.key;
          set('sourceTag','预览快照');
        }
      } else if (cancelled) toast(message);
      else notice(message);
    }
  } finally {
    if (token === S.revision) {
      S.busy = 0;
      if (!source.live || !incoming) busy(null);
      requestFrame();
    }
  }
}
async function loadDemo(id) {
  if (S.live) return toast('请先结束采集。');
  try {
    const data = Uint8Array.from(atob(MemScopeSamples[id]), c => c.charCodeAt(0));
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
    const buffer = await new Response(stream).arrayBuffer();
    return openBuffer(buffer, { demo:id, blob:new Blob([buffer]), fileName:id + '.mtrace' });
  } catch (e) { notice('示例加载失败。请使用新版 Edge 或 Chrome。' + e.message); }
}
async function loadFile(file) {
  if (!file) return;
  if (S.live) return toast('请先结束采集。');
  if (file.name?.toLowerCase().endsWith('.exe')) {
    if (host?.postMessageWithAdditionalObjects) {
      host.postMessageWithAdditionalObjects({ action:'dropTarget' }, [file]);
      return;
    }
    return captureDialog();
  }
  if (file.size > maxBytes) return notice('单份记录上限为 1,000 万条事件。');
  try {
    stopPlayback();
    const buffer = await new Promise((resolve,reject) => {
      const reader = new FileReader();
      busy('正在读取本地记录…',() => reader.abort());
      reader.onabort = () => resolve(null);
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(reader.result);
      reader.onprogress = e => { if (e.lengthComputable && e.total) progress('读取本地文件', e.loaded/e.total * 100); };
      reader.readAsArrayBuffer(file);
    });
    if (!buffer) { busy(null); toast('已取消读取。'); return; }
    return openBuffer(buffer, { blob:file, fileName:file.name });
  } catch (e) { busy(null); notice('无法读取文件。' + e.message); }
}

async function setFilter(changes) {
  if (!S.worker || S.busy || streaming()) return;
  stopPlayback();
  closeMenu();
  const token = ++S.revision;
  S.busy = token;
  busy('正在筛选并重建地址索引…');
  try {
    const filter = { ...S.filter, ...changes };
    const anchor = S.filterAnchor ?? S.frame?.current?.original ?? 1;
    const reply = await S.worker.send('filter', { ...filter, anchor });
    if (token !== S.revision) return;
    S.filter = filter;
    S.filterAnchor = anchor;
    S.perf.index = reply.took;
    showIndex(reply.result, S.source, true);
  } catch (e) {
    if (token === S.revision) notice(e.message);
  } finally {
    if (token === S.revision) {
      S.busy = 0;
      busy(null);
      requestFrame();
    }
  }
}

// Backpressure: at most one frame is in flight. During rapid scrubbing only the
// latest requested position is retained. A seek never creates a queue of frames.
async function requestFrame(jump = false) {
  if (!S.worker || S.busy) return;
  if (jump) S.filterAnchor = null;
  wantJump = wantJump || jump;
  if (pending) { again = true; return; }
  pending = true;
  const token = S.revision;
  const req = { pos:S.pos, view:S.view, trail:S.trail, pin:S.pin, follow:S.follow, jump:wantJump,
    demoPair:!!S.source.demo && S.filter.op === 'all' && S.filter.pc === null };
  wantJump = false;
  try {
    const { result:frame, took } = await S.worker.send('frame', req);
    if (token !== S.revision) return;
    if (!again) {
      S.pos = frame.pos;
      S.view = frame.view;
    }
    S.perf.frame = took;
    S.frame = frame;
    paintFrame();
  } catch (e) {
    if (token === S.revision) { stopPlayback(); notice('绘制失败。' + e.message); }
  } finally {
    pending = false;
    if (again) { again = false; requestFrame(); }
  }
}

function axisNumber(value) {
  if (value < 0x1000000) return '+' + digits(value, 4);
  return '+' + bytes(value).replace('iB', '').replace(' ', '');
}
function axes(view) {
  const key = [view.base, view.scale, view.compact, S.follow].join();
  if (key === gridKey) return;
  gridKey = key;
  const { map } = S.index, x = $('axisX'), y = $('axisY');
  x.replaceChildren();
  y.replaceChildren();
  for (let i = 0; i < W; i += 8) {
    const el = html('span', '', axisNumber(view.scale * i));
    el.style.left = (i / W * 100) + '%';
    x.appendChild(el);
  }
  for (let j = 0; j < H; j += 4) {
    const marker = view.compact ? '#' + num(j * W + 1) : axisNumber(view.scale * W * j);
    if (view.compact && j * W >= map.length) continue;
    const el = html('span', '', marker);
    el.style.top = ((j + .5) / H * 100) + '%';
    y.appendChild(el);
  }
  const end = view.base + view.scale * N - 1;
  set('regionTitle', view.compact ? '活跃页总览' : '连续地址');
  set('addressRange', view.compact ? num(map.pages.length) + ' 个活跃区块 · 已折叠空隙' : hex(view.base) + ' – ' + hex(end));
  set('scale', bytes(view.scale) + ' / 格');
  $('minus').disabled = streaming() || !S.index.n || view.scale >= maxScale();
  $('plus').disabled = streaming() || !S.index.n || view.scale <= 1;
  $('search').title = (view.compact ? '按地址紧排活跃区块' : hex(view.base) + ' – ' + hex(end)) + ' · 定位地址 (G)';
}

function syncTools() {
  $('ops').classList.toggle('filtered', S.filter.op !== 'all');
  document.querySelectorAll('[data-op]').forEach(el => pressed(el, S.filter.op === el.dataset.op));
  document.querySelectorAll('[data-style]').forEach(el => {
    const on = el.dataset.style === S.mode;
    pressed(el, on);
    el.classList.toggle('active', on);
  });
  $('filters').classList.toggle('on', S.filter.tid !== null || S.filter.omitStack || S.filter.pc !== null);
  $('filters').querySelector('span').textContent = S.filter.pc !== null ? '单条指令' :
    S.filter.tid !== null ? 'TID ' + S.filter.tid : S.filter.omitStack ? '隐藏栈访问' : '全部线程';
  $('trail').querySelector('span').textContent = S.trail ? '最近 ' + num(S.trail) + ' 次' : S.mode === 'heat' ? '累计访问' : '全部轨迹';
  if (S.mode === 'trail') { set('keyStart', '较早'); set('keyEnd', '最近'); }
  pressed($('follow'), S.follow);
  pressed($('loop'), S.loop);
  $('pair').hidden = !S.source?.demo || S.filter.op !== 'all' || S.filter.pc !== null;
  pressed($('pcFilter'),S.filter.pc !== null);
  pressed($('pair'),S.links);
  $('rate').querySelector('span').textContent = num(S.rate) + ' 次/秒';
  $('total').textContent = '/ ' + num(S.index.n);
  $('timeline').setAttribute('aria-valuemax', Math.max(1, S.index.n));
  syncInputs();
}
function syncInputs() {
  const locked = streaming(), off = locked || !S.index?.n;
  for (const id of ['capture','monitor','source','open']) $(id).disabled = S.live;
  for (const id of ['play','loop','position','rate','fit','search','follow','region','scale','trail','pair'])
    $(id).disabled = off;
  for (const button of document.querySelectorAll('#ops button, #styles button, #filters, #clearFilter'))
    button.disabled = locked;
  $('previous').disabled = $('home').disabled = off || S.pos <= 1;
  $('next').disabled = off || S.pos >= S.index.n;
  $('minus').disabled = off || S.view.scale >= maxScale();
  $('plus').disabled = off || S.view.scale <= 1;
  $('locate').disabled = off || !S.frame?.current;
  $('pcFilter').disabled = locked || (!S.frame?.selected && S.filter.pc === null);
  $('app').classList.toggle('streaming',locked);
  $('timeline').setAttribute('aria-disabled',String(off));
}

for (let i = 0; i < 64; ++i) $('byteDiagram').appendChild(html('b'));
const byteCells = [...$('byteDiagram').children];
function inspectEvent(frame) {
  const item = frame.selected, match = frame.match;
  const signature = [item?.pos, match?.hit, match?.count, frame.pin?.addr, frame.pos,
    frame.view.scale, frame.view.compact, S.revision].join();
  if (signature === lastSelected) return;
  lastSelected = signature;
  set('inspectorTitle', match ? '已锁定地址块' : '访问详情');
  set('logTitle', match ? '本格访问' : '最近访问');
  $('pinControls').hidden = $('unpin').hidden = !match;
  $('locate').hidden = !!match;
  $('locate').disabled = streaming() || !item;
  $('copy').disabled = !item && !frame.pin;
  if (match) {
    $('pinPrev').disabled = !match.prior;
    $('pinNext').disabled = !match.next;
    $('pinControls').querySelector('span').textContent = match.count ?
      '第 ' + num(match.hit) + ' / ' + num(match.count) + ' 次 · 本格' : '本格暂无访问';
    $('pinControls').title = '整份记录中，本格读取 ' + num(match.reads) + ' 次，写入 ' + num(match.count - match.reads) + ' 次';
  }
  const badge = $('typeBadge');
  const kind = item?.write ? 'write' : 'read';
  badge.className = 'badge' + (item ? ' ' + kind : '');
  if (item) badge.replaceChildren(glyph(kind), document.createTextNode(item.write ? '写入' : '读取'));
  else badge.textContent = match?.next ? '尚未访问' : '无访问';
  set('width', item ? bytes(item.size) : '—');
  set('eventNo', item ? '#' + num(item.pos) : '');
  $('eventNo').title = item ? '完整记录中的序号 #' + num((S.source.offset || 0) + item.original) : '';
  set('eventAddress', item ? hex(item.addr) : frame.pin ? hex(frame.pin.addr) : '—');
  const offset = item ? item.addr % 64 : 0;
  const size = item ? Math.min(item.size, 64 - offset) : 0;
  $('byteDiagram').style.setProperty('--byte-color', 'var(--' + kind + ')');
  byteCells.forEach((el, i) => el.classList.toggle('active', i >= offset && i < offset + size));
  const extra = item ? item.size - size : 0;
  set('byteHint', item ? '偏移 +' + digits(offset, 2) + (extra ? ' · 跨界 ' + bytes(extra) : ' · 64 B 区间') : '64 B 区间');
  $('byteDiagram').title = item ? '区间起点 ' + hex(item.addr - offset) + '，每格 1 字节。高亮表示本次访问范围，不代表字节值。' : '';
  const byPC = S.filter.pc !== null;
  set('pc', item ? hex(item.pc) : byPC ? hex(S.filter.pc) : '—');
  if (S.source.report) showSymbol(item?.pc);
  set('tid', item ? String(item.tid) : '—');
  const meta = S.index.meta;
  const inMain = addr => addr >= meta.base && addr < meta.end;
  const origin = item ? (inMain(item.pc) ? meta.name + ' + ' + hex(item.pc - meta.base) : '位于主模块之外') + ' · ' : '';
  const action = byPC ? '取消指令筛选' : '只看这条指令发出的访问';
  $('pcFilter').disabled = streaming() || (!item && !byPC);
  $('pcFilter').title = origin + action;
  $('pcFilter').setAttribute('aria-label',action);
  $('deltaRow').hidden = !byPC;
  if (byPC) {
    const prior = frame.list[1];
    let delta = prior ? '不同线程' : '—';
    if (prior && prior.tid === item.tid) {
      const d = item.addr - prior.addr;
      const dist = Math.abs(d), scale = frame.view.scale;
      delta = (d > 0 ? '+' : d < 0 ? '−' : '') + bytes(dist);
      if (!frame.view.compact && dist && dist % scale === 0 && dist / scale <= 9999)
        delta += ' · ' + num(dist / scale) + ' 格';
    }
    set('delta',delta);
    $('deltaRow').title = '与' + (match ? '本格' : '当前筛选中') + '上一次访问的起始地址之差。同线程时显示。';
  }
  const demo = S.source.demo && item;
  set('originLabel', demo ? '数组位置' : '访问区域');
  let description = '—';
  if (demo) {
    const at = (item.addr - S.index.map.pages[0]) / 4;
    const cell = at % 16384;
    description = (item.write ? 'B' : 'A') + '[' + Math.floor(cell / 128) + '][' + (cell % 128) + ']';
  } else if (item) {
    description = item.stack ? '栈指针相对寻址' : inMain(item.addr) ? '主程序映像' : '主程序映像外';
  }
  set('origin', description);
  const key = [item?.pos, frame.pin?.addr, S.revision].join();
  if (key === lastLog) return;
  lastLog = key;
  const log = $('events');
  if (!frame.list.length) {
    log.replaceChildren(html('p', 'no-events', match?.next ? '点击右箭头跳到本格的首次访问。' : '这里还没有访问记录。'));
    return;
  }
  if (log.firstElementChild?.tagName !== 'BUTTON') log.replaceChildren();
  const visible = Math.min(logCapacity, frame.list.length);
  for (let i = 0; i < visible; ++i) {
    const event = frame.list[i];
    let row = log.children[i];
    if (!row) {
      row = html('button', i === 0 ? 'current' : '');
      row.append(html('span'), html('span','serial'), html('span','item-addr'), html('span','item-size'));
      log.appendChild(row);
    }
    row.dataset.pos = event.pos;
    row.title = '跳至第 ' + num(event.pos) + ' 次 · 指令 ' + hex(event.pc);
    const [token, pos, address, len] = row.children;
    token.textContent = event.write ? 'W' : 'R';
    token.className = 'token ' + (event.write ? 'write' : 'read');
    pos.textContent = '#' + num(event.pos);
    address.textContent = hex(event.addr);
    len.textContent = bytes(event.size);
  }
  while (log.children.length > visible) log.lastChild.remove();
}
new ResizeObserver(([entry]) => {
  const limit = Math.max(0, Math.floor(entry.contentRect.height / (matchMedia('(max-height:800px), (max-width:1150px)').matches ? 29 : 32)));
  if (limit === logCapacity) return;
  logCapacity = limit;
  lastSelected = lastLog = '';
  if (S.frame && !S.busy) inspectEvent(S.frame);
}).observe($('events'));

function paintFrame() {
  const f = S.frame;
  if (!f || !S.index) return;
  const max = paint.grid(f, S.index.map, S.mode);
  drawOverlay();
  axes(f.view);
  if (S.mode === 'heat') {
    set('keyStart', '1 次');
    set('keyEnd', num(max) + ' 次');
  }
  const key = [f.pos, S.revision].join();
  if (key !== lastStats) {
    lastStats = key;
    set('reads', num(f.reads));
    set('writes', num(f.writes));
    set('now', num(f.pos));
    $('home').disabled = $('previous').disabled = streaming() || f.pos <= 1;
    $('next').disabled = streaming() || f.pos >= S.index.n;
    const fraction = f.pos > 0 && S.index.n === 1 ? 1 : (f.pos - 1) / Math.max(1, S.index.n - 1);
    $('needle').hidden = !f.pos;
    $('needle').style.left = (100 * fraction) + '%';
    $('future').style.width = (100 - 100 * Math.max(0, fraction)) + '%';
    $('timeline').setAttribute('aria-valuenow', f.pos || 1);
  }
  inspectEvent(f);
  if (S.hoverPoint && S.hover >= 0) showCellTip(S.hoverPoint, S.hover);
}
function drawOverlay() {
  if (!S.frame) return;
  const connect = S.links && !S.playing && S.frame.pair && S.trail !== 1 && S.hover < 0;
  paint.overlay(S.frame, S.index.map, S.hover, connect);
}
function drawRuler() {
  const ticks = $('ticks');
  ticks.replaceChildren();
  const n = S.index.n;
  if (!n) return;
  const parts = Math.min(8, n - 1);
  for (let i = 0; i <= parts; ++i) {
    const t = parts ? i / parts : 0;
    const tick = html('span','',num(1 + Math.round(t * (n - 1))));
    tick.style.left = (100 * t) + '%';
    ticks.appendChild(tick);
  }
}
function redraw() {
  if (!S.index || S.busy) return;
  paint.resize();
  paint.graph(S.index);
  paintFrame();
}
new ResizeObserver(() => {
  cancelAnimationFrame(resizeId);
  resizeId = requestAnimationFrame(redraw);
}).observe($('grid'));
window.addEventListener('resize', () => { closeMenu(); redraw(); });

function seek(pos, { keepPin = true } = {}) {
  stopPlayback();
  if (!S.index?.n || S.busy || streaming()) return;
  S.filterAnchor = null;
  if (!keepPin) S.pin = null;
  S.pos = clamp(Math.round(pos), 1, S.index.n);
  requestFrame();
}
function playState() {
  icon($('play').firstElementChild, S.playing ? 'pause' : 'play');
  $('play').setAttribute('aria-label', S.playing ? '暂停' : '播放');
  drawOverlay();
}
function stopPlayback() {
  if (!S.playing) return;
  S.playing = false;
  cancelAnimationFrame(raf);
  playState();
}
function tick(t) {
  if (!S.playing) return;
  const n = S.index.n;
  let pos = framePos + Math.floor((t - frameStart) / 1000 * S.rate);
  if (pos > n) {
    if (!S.loop) {
      stopPlayback();
      S.pos = n;
      requestFrame();
      return;
    }
    pos = (pos - 1) % n + 1;
  }
  if (S.pos !== pos) {
    S.pos = clamp(pos, 1, n);
    requestFrame();
  }
  raf = requestAnimationFrame(tick);
}
function togglePlay() {
  if (S.playing) return stopPlayback();
  if (!S.index?.n || S.busy || streaming()) return;
  S.filterAnchor = null;
  if (S.pos === S.index.n) S.pos = 1;
  framePos = S.pos;
  frameStart = performance.now();
  S.playing = true;
  playState();
  requestFrame();
  raf = requestAnimationFrame(tick);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) stopPlayback(); });
