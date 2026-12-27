'use strict';

const menu = $('menu'), tip = $('tooltip'), dialog = $('modal');
let anchor = null, pan = null, draggingTime = false, focusBefore = null;

function closeMenu() {
  menu.hidden = true;
  if (anchor) anchor.setAttribute('aria-expanded','false');
  anchor = null;
}
function showMenu(button, create, align = 'left') {
  const was = anchor;
  closeMenu();
  if (was === button) return;
  hideTip();
  anchor = button;
  anchor.setAttribute('aria-expanded','true');
  menu.replaceChildren();
  const rect = button.getBoundingClientRect();
  const below = innerHeight - rect.bottom > 300 || rect.top < innerHeight / 2;
  menu.style.maxHeight = Math.max(138, (below ? innerHeight - rect.bottom : rect.top) - 18) + 'px';
  create();
  menu.hidden = false;
  const width = menu.offsetWidth, height = menu.offsetHeight;
  const left = align === 'right' ? rect.right - width : rect.left;
  menu.style.left = clamp(left, 8, innerWidth - width - 8) + 'px';
  menu.style.top = clamp(below ? rect.bottom + 6 : rect.top - height - 6, 8, innerHeight - height - 8) + 'px';
  menu.scrollTop = 0;
  menu.querySelector('input')?.focus();
}
function menuTitle(str) { menu.appendChild(html('div','heading',str)); }
function menuDivider() { menu.appendChild(html('hr')); }
function option(label, action, { selected = false, icon:iconName, sub, right, mono = false } = {}) {
  const b = html('button', selected ? 'selected' : '');
  if (iconName) b.appendChild(glyph(iconName));
  const main = html('span','option');
  main.appendChild(html('span',mono ? 'mono' : '',label));
  if (sub) main.appendChild(html('small','',sub));
  b.appendChild(main);
  if (right != null) b.appendChild(html('span','right mono',right));
  else if (selected) { b.appendChild(html('span','stretch')); b.appendChild(glyph('check')); }
  b.onclick = () => { closeMenu(); action(); };
  menu.appendChild(b);
}
function showDialog(title, body) {
  closeMenu(); hideTip(); stopPlayback();
  dialog.querySelector('h2').textContent = title;
  $('content').innerHTML = body;
  if (!dialog.open) {
    focusBefore = document.activeElement;
    dialog.showModal();
  }
  dialog.scrollTop = 0;
}
$('closeDialog').onclick = () => dialog.close();
dialog.onclose = () => { focusBefore?.focus({ preventScroll:true }); };
dialog.onclick = e => {
  if (e.target !== dialog) return;
  const r = dialog.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
};
document.addEventListener('pointerdown', e => {
  if (!menu.hidden && !menu.contains(e.target) && !anchor?.contains(e.target)) closeMenu();
});
function showTip(point, content, left = false) {
  if (!menu.hidden || dialog.open || S.busy) return;
  tip.innerHTML = content;
  tip.hidden = false;
  const x = left ? point.x - tip.offsetWidth / 2 : point.x + 17;
  const y = left ? point.y - tip.offsetHeight - 15 : point.y + 16;
  tip.style.left = clamp(x, 10, innerWidth - tip.offsetWidth - 10) + 'px';
  tip.style.top = Math.max(10, y + tip.offsetHeight > innerHeight - 8 ? point.y - tip.offsetHeight - 15 : y) + 'px';
}
function hideTip() { tip.hidden = true; }
function describeCell(cell, v = S.frame?.view) {
  if (!v || !S.index) return null;
  const { map } = S.index;
  const addr = addressFor(cell, v, map);
  if (addr == null) return null;
  const packed = v.compact && v.scale > map.unit;
  const lo = packed ? cell * v.scale : addr;
  const hi = packed ? Math.min(map.unit * map.pages.length, lo + v.scale) : lo + v.scale;
  return { addr, lo, hi, compact:packed, end:packed ? toAddress(hi - 1,map) : hi - 1 };
}
function showCellTip(point, cell) {
  const block = describeCell(cell);
  if (!block || !S.frame) { hideTip(); return; }
  const cells = S.frame.cells;
  const r = cells[cell], w = cells[cell + N];
  const last = Math.max(cells[cell + N * 2], cells[cell + N * 3]);
  const range = hex(block.addr) + (block.addr === block.end ? '' : ' – ' + hex(block.end));
  showTip(point, '<strong>' + range + '</strong><div><b class="swatch read"></b>读取 ' + num(r) +
    '<b class="swatch write"></b>写入 ' + num(w) + '</div><span>' +
    (last ? '最近一次 #' + num(last) : '当前范围内尚无访问') + (block.compact ? ' · 仅含活跃页' : '') + '</span>');
}
function clearHover() {
  S.hover = S.keyCell = -1;
  S.hoverPoint = null;
  hideTip();
  drawOverlay();
}
function hover(cell, point) {
  if (!S.frame || S.busy || !S.index.n) return;
  S.hover = cell;
  S.hoverPoint = point;
  drawOverlay();
  showCellTip(point, cell);
}
function lock(cell) {
  if (!S.frame || !S.index?.n || S.busy || streaming()) return;
  const block = describeCell(cell);
  if (!block) return;
  stopPlayback();
  S.follow = false;
  pressed($('follow'),false);
  S.pin = S.pin?.lo === block.lo && S.pin?.hi === block.hi ? null : block;
  requestFrame(!!S.pin);
}
function unpin() {
  S.pin = null;
  requestFrame();
}
function setView(view, { preservePin = false } = {}) {
  if (!S.index?.n || S.busy || streaming()) return;
  if (!preservePin) S.pin = null;
  S.follow = false;
  pressed($('follow'),false);
  clearHover();
  if (!view.compact) {
    const max = S.index.meta.bits === 32 ? 2 ** 32 : 2 ** 53;
    view.scale = clamp(view.scale, 1, maxScale());
    const maxBase = max - N * view.scale;
    view.base = clamp(Math.floor(view.base / view.scale) * view.scale, 0, maxBase);
  }
  S.view = view;
  requestFrame();
}
const maxScale = () => 2 ** (S.index.meta.bits === 32 ? 21 : 36);
function focusAddress(addr, scale = S.view.scale, anchorCell = N / 2 + W / 2) {
  const cell = Math.floor(addr / scale);
  setView({ base:(cell - anchorCell) * scale, scale, compact:false });
}
function zoom(direction, at, custom) {
  if (!S.index?.n) return;
  const v = S.view, map = S.index.map;
  let i = at;
  if (i == null || i < 0) {
    i = cellFor(S.pin?.addr ?? S.frame?.current?.addr, v, map);
    if (i < 0) i = v.compact ? Math.floor(map.length / 2) : N / 2;
  }
  const a = addressFor(i, v, map) ?? S.frame.current.addr;
  const scale = clamp(custom || v.scale * (direction > 0 ? .5 : 2), 1, maxScale());
  focusAddress(a, scale, i);
}
function locate() {
  if (!S.frame?.current) return;
  const addr = S.frame.current.addr;
  const scale = S.view.compact ? Math.min(S.view.scale, 64) : S.view.scale;
  focusAddress(addr, scale);
}
function fit() { if (S.index?.n) setView(initialView()); }
function follow() {
  if (!S.index?.n) return;
  if (S.view.compact) locate();
  S.follow = !S.follow;
  S.pin = null;
  pressed($('follow'),S.follow);
  requestFrame();
  toast(S.follow ? '自动跟随当前访问' : '已固定地址范围', 1400);
}

const grid = $('grid');
function getCell(e) {
  const rect = grid.getBoundingClientRect();
  const x = Math.floor((e.clientX - rect.left) * W / rect.width);
  const y = Math.floor((e.clientY - rect.top) * H / rect.height);
  return x >= 0 && x < W && y >= 0 && y < H ? y * W + x : -1;
}
grid.onpointerdown = e => {
  if (e.button !== 0 || !S.frame || !S.index.n || S.busy || streaming()) return;
  pan = { x:e.clientX, y:e.clientY, v:{ ...S.view }, cell:getCell(e), moved:false, pointer:e.pointerId };
  grid.setPointerCapture(e.pointerId);
};
grid.onpointermove = e => {
  if (pan && pan.pointer === e.pointerId) {
    const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
    if (Math.hypot(dx,dy) > 5) pan.moved = true;
    if (!pan.moved) return;
    if (pan.v.compact) {
      if (!pan.warned) { toast('总览已折叠空隙。双击一格，进入连续地址视图。'); pan.warned = true; }
      return;
    }
    grid.classList.add('panning');
    const cells = Math.round(dx * W / grid.clientWidth) + Math.round(dy * H / grid.clientHeight) * W;
    setView({ ...pan.v, base:pan.v.base - cells * pan.v.scale });
    return;
  }
  hover(getCell(e), { x:e.clientX, y:e.clientY });
};
grid.onpointerleave = () => { if (!pan) clearHover(); };
grid.onpointerup = e => {
  if (!pan || pan.pointer !== e.pointerId) return;
  if (!pan.moved) lock(pan.cell);
  grid.classList.remove('panning');
  pan = null;
  if (grid.hasPointerCapture(e.pointerId)) grid.releasePointerCapture(e.pointerId);
  if (e.pointerType === 'touch') clearHover();
};
grid.onpointercancel = () => { pan = null; grid.classList.remove('panning'); clearHover(); };
grid.ondblclick = e => {
  if (!S.frame || !S.index?.n || S.busy || streaming()) return;
  const addr = addressFor(getCell(e), S.view, S.index.map);
  if (addr != null) focusAddress(addr, Math.max(1, S.view.compact ? Math.min(64,S.view.scale) : S.view.scale / 4));
};
let wheel = 0;
grid.addEventListener('wheel', e => {
  if (!S.frame || !S.index.n || streaming() || !e.deltaY) return;
  e.preventDefault();
  const dy = e.deltaY * (e.deltaMode ? 30 : 1);
  if (dy * wheel < 0) wheel = 0;
  wheel += dy;
  if (Math.abs(wheel) < 32) return;
  zoom(wheel < 0 ? 1 : -1, getCell(e));
  wheel = 0;
}, { passive:false });
$('plot').onkeydown = e => {
  if (!S.frame || !S.index?.n || streaming()) return;
  const offsets = { ArrowUp:-W, ArrowDown:W, ArrowLeft:-1, ArrowRight:1 };
  if (e.key === 'Enter' && S.keyCell >= 0) { lock(S.keyCell); return; }
  if (!(e.key in offsets)) return;
  e.preventDefault(); e.stopPropagation();
  if (S.keyCell < 0) S.keyCell = Math.max(0,cellFor(S.frame.current.addr, S.view, S.index.map));
  S.keyCell = clamp(S.keyCell + offsets[e.key], 0, (S.view.compact ? S.index.map.length : N) - 1);
  const r = grid.getBoundingClientRect();
  hover(S.keyCell, { x:r.left + (S.keyCell % W + .5) * r.width / W, y:r.top + ((S.keyCell >> 6) + .5) * r.height / H });
};
$('plot').onblur = () => { if (S.keyCell >= 0) clearHover(); };

$('plus').onclick = () => zoom(1);
$('minus').onclick = () => zoom(-1);
$('fit').onclick = fit;
$('pair').onclick = () => {
  S.links = !S.links;
  pressed($('pair'), S.links);
  if (S.links) {
    stopPlayback();
    if (S.pin) unpin();
    if (S.trail === 1) { S.trail = 0; syncTools(); requestFrame(); }
  }
  drawOverlay();
};
$('follow').onclick = follow;
$('locate').onclick = locate;
$('pcFilter').onclick = () => {
  if (S.filter.pc !== null) setFilter({ pc:null });
  else if (S.frame?.selected) setFilter({ pc:S.frame.selected.pc });
};
$('unpin').onclick = unpin;
$('pinPrev').onclick = () => { if (S.frame?.match?.prior) seek(S.frame.match.prior); };
$('pinNext').onclick = () => { if (S.frame?.match?.next) seek(S.frame.match.next); };
$('copy').onclick = async () => {
  const address = $('eventAddress').textContent;
  try { await navigator.clipboard.writeText(address); toast('地址已复制'); }
  catch {
    const range = document.createRange();
    range.selectNodeContents($('eventAddress'));
    const selection = getSelection();
    selection.removeAllRanges(); selection.addRange(range);
    toast('已选中地址，请按 Ctrl+C 复制');
  }
};
$('events').onclick = e => {
  const row = e.target.closest('button');
  if (!row) return;
  const item = S.frame.list.find(event => event.pos === Number(row.dataset.pos));
  if (!item) return;
  if (!S.pin && cellFor(item.addr, S.view, S.index.map) < 0) focusAddress(item.addr);
  seek(item.pos);
};
$('ops').onclick = e => {
  const op = e.target.closest('button')?.dataset.op;
  if (op) setFilter({ op:S.filter.op === op ? 'all' : op });
};
$('clearFilter').onclick = () => setFilter(emptyFilter());
$('styles').onclick = e => {
  const style = e.target.closest('button')?.dataset.style;
  if (!style || !S.index) return;
  S.mode = style;
  syncTools(); paintFrame();
};
$('source').onclick = () => showMenu($('source'), () => {
  if (embeddedReport) {
    option(embeddedReport.title,loadReport,{ icon:'terminal', sub:'内置实测记录 · 含函数标记', selected:!!S.source?.report });
    menuDivider();
  }
  menuTitle('切换实测示例');
  Object.entries(demos).forEach(([key,d]) => option(d.name, () => loadDemo(key),
    { icon:d.icon, sub:d.sub, selected:S.source?.demo === key }));
  menuDivider();
  option('打开本地记录…', () => $('file').click(), { icon:'folder', right:'Ctrl+O' });
  if (S.index) option('当前记录信息与导出', sessionInfo, { icon:'info' });
});
$('filters').onclick = () => showMenu($('filters'), () => {
  const { threads, meta } = S.index;
  option('全部线程', () => setFilter({ tid:null }), { selected:S.filter.tid === null, right:num(meta.count) });
  option('隐藏栈指针相对访问', () => setFilter({ omitStack:!S.filter.omitStack }), { selected:S.filter.omitStack });
  if (S.filter.pc !== null)
    option('取消指令筛选', () => setFilter({ pc:null }), { icon:'filter', sub:hex(S.filter.pc) });
  if (S.filter.sites || S.filter.op !== 'all' || S.filter.tid !== null || S.filter.pc !== null || S.filter.omitStack)
    option('清除所有筛选', () => setFilter(emptyFilter()), { icon:'close' });
  menuDivider();
  menuTitle('按线程筛选 · ' + num(threads.length) + ' 个');
  for (const t of threads.slice(0, 512))
    option('TID ' + t.id, () => setFilter({ tid:t.id }), { mono:true, selected:t.id === S.filter.tid, right:num(t.count) });
  if (threads.length > 512) menuTitle('显示访问量最高的 512 个线程');
},'right');
$('region').onclick = () => showMenu($('region'), () => {
  const { map } = S.index;
  option('活跃页总览', () => setView(overview(S.index)),
    { icon:'layers', selected:S.view.compact, sub:'按虚拟地址排序，折叠未访问的区块' });
  option('连续地址', () => {
    if (S.view.compact) focusAddress(S.frame.current.addr,Math.min(64,S.view.scale));
  }, { icon:'grid', selected:!S.view.compact, sub:'从左到右、从上到下，保留实际间距' });
  menuDivider();
  menuTitle('访问最集中的连续区域 · ' + num(map.regionCount) + ' 段');
  for (const group of map.regions) {
    const label = group.stack > group.count * .5 ? '栈指针相对访问居多' :
      group.lo >= S.index.meta.base && group.hi <= S.index.meta.end ? '主程序映像' : '连续页';
    option(hex(group.base), () => {
      setView(fitRegion(group));
      if (S.pos < group.first || S.pos > group.last) seek(group.last);
    }, { mono:true, sub:label + ' · ' + bytes(group.end-group.base), right:num(group.count) + ' 次触及' });
  }
});
$('scale').onclick = () => showMenu($('scale'), () => {
  menuTitle('每格覆盖的字节数');
  for (const scale of [1,2,4,8,16,32,64,128,256,512,1024,4096,16384,65536,1048576])
    option(bytes(scale), () => zoom(1, null, scale), { right:'共 ' + bytes(N * scale), selected:scale === S.view.scale });
}, 'right');
$('trail').onclick = () => showMenu($('trail'), () => {
  menuTitle('地图统计范围');
  for (const n of [0,1,128,1024,4096,16384,65536])
    option(n ? '最近 ' + num(n) + ' 次' : '从开头到当前', () => {
      S.trail = n;
      syncTools(); requestFrame();
    }, { selected:n === S.trail });
}, 'right');
function jumpForm(addr) {
  if (!S.index?.n || streaming()) return;
  stopPlayback();
  showMenu($(addr ? 'search' : 'position'), () => {
    menuTitle(addr ? '定位虚拟地址（十六进制）' : '跳到第几次访问');
    const form = html('form','menu-form'), input = html('input');
    input.placeholder = addr ? '0x0000…' : '1 – ' + num(S.index.n);
    input.spellcheck = false;
    input.setAttribute('aria-label', input.placeholder);
    const error = html('div','error');
    error.hidden = true;
    form.append(input, html('button','', '跳转'));
    form.onsubmit = e => {
      e.preventDefault();
      const value = input.value.trim().replaceAll(',','');
      if (addr && /^(0x)?[a-f\d]+$/i.test(value)) {
        const n = parseInt(value,16);
        if (Number.isSafeInteger(n) && n < 2 ** Math.min(53, S.index.meta.bits)) {
          closeMenu();
          focusAddress(n, Math.min(S.view.scale,64));
          const v = S.view, lo = Math.floor(n / v.scale) * v.scale;
          S.pin = { addr:lo, lo, hi:lo + v.scale, compact:false };
          requestFrame(true);
          return;
        }
      } else if (!addr && /^\d+$/.test(value) && +value >= 1 && +value <= S.index.n) {
        closeMenu(); seek(+value); return;
      }
      error.hidden = false;
      error.textContent = addr ? '请输入有效的十六进制虚拟地址。' : '请输入范围内的整数。';
      input.focus();
    };
    menu.append(form,error);
  });
}
$('search').onclick = () => jumpForm(true);
$('position').onclick = () => jumpForm(false);
$('rate').onclick = () => showMenu($('rate'), () => {
  menuTitle('回放速度 · 每秒访问次数');
  for (const rate of [1,10,100,500,2000,10000,100000,1000000])
    option(num(rate) + ' 次/秒', () => {
      const active = S.playing;
      stopPlayback();
      S.rate = rate;
      syncTools();
      if (active) togglePlay();
    }, { selected:S.rate === rate });
});
$('home').onclick = () => seek(1);
$('previous').onclick = () => seek(S.pos - 1);
$('next').onclick = () => seek(S.pos + 1);
$('play').onclick = togglePlay;
$('loop').onclick = () => { S.loop = !S.loop; pressed($('loop'),S.loop); };

const track = $('timeline');
function dragTime(e) {
  if (!S.index?.n || S.busy || streaming()) return;
  const rect = track.getBoundingClientRect();
  const f = clamp((e.clientX - rect.left) / rect.width,0,1);
  const pos = Math.round(1 + f * (S.index.n - 1));
  $('ghost').hidden = false;
  $('ghost').style.left = f * 100 + '%';
  showTip({ x:e.clientX, y:rect.top }, '<strong>#' + num(pos) + '</strong> ' + (100 * f).toFixed(1) + '%', true);
  if (draggingTime) seek(pos);
}
track.onpointerdown = e => {
  if (e.button !== 0) return;
  draggingTime = true;
  track.setPointerCapture(e.pointerId);
  dragTime(e);
};
track.onpointermove = dragTime;
track.onpointerleave = () => { if (!draggingTime) { $('ghost').hidden = true; hideTip(); } };
track.onpointerup = track.onpointercancel = e => {
  draggingTime = false;
  $('ghost').hidden = true;
  if (track.hasPointerCapture(e.pointerId)) track.releasePointerCapture(e.pointerId);
  hideTip();
};
document.onkeydown = e => {
  if (dialog.open) return;
  if (typeof Monitor !== 'undefined' && Monitor.current) return Monitor.key(e);
  if (!$('busy').hidden) {
    if (e.key === 'Escape' && !$('cancelLoad').hidden) $('cancelLoad').click();
    if (!['Tab','Enter',' '].includes(e.key)) e.preventDefault();
    return;
  }
  if (!menu.hidden && e.key === 'Escape') { closeMenu(); return; }
  if (e.target.matches('input,select,textarea') || e.altKey || e.metaKey) return;
  if (e.ctrlKey) {
    if (e.key.toLowerCase() === 'o') { e.preventDefault(); $('open').click(); }
    return;
  }
  if (e.key === '?' || e.key === 'F1') { e.preventDefault(); help(); return; }
  if (!S.index?.n || S.busy || streaming()) return;
  const key = e.key.toLowerCase();
  const handlers = {
    ' ':togglePlay, arrowleft:() => seek(S.pos - (e.shiftKey ? 100 : 1)),
    arrowright:() => seek(S.pos + (e.shiftKey ? 100 : 1)), home:() => seek(1),
    end:() => seek(S.index.n), '+':() => zoom(1), '=':() => zoom(1), '-':() => zoom(-1),
    '0':fit, f:follow, g:() => jumpForm(true), j:() => jumpForm(false), l:locate,
    escape:() => { unpin(); clearHover(); }
  };
  if (handlers[key]) {
    e.preventDefault();
    if (key === ' ' && e.repeat) return;
    closeMenu();
    handlers[key]();
  }
};
$('open').onclick = () => { closeMenu(); $('file').click(); };
$('file').onchange = e => { loadFile(e.target.files[0]); e.target.value = ''; };
window.ondragover = e => {
  e.preventDefault();
  if (e.dataTransfer.types.includes('Files') && !dialog.open) {
    $('dropzone').lastChild.nodeValue = host ? '拖入 EXE 配置采集，或拖入 .mtrace 回放' : '松开以打开 .mtrace 记录';
    $('dropzone').hidden = false;
  }
};
window.ondragleave = e => { if (!e.relatedTarget) $('dropzone').hidden = true; };
window.ondrop = e => {
  e.preventDefault();
  $('dropzone').hidden = true;
  if (!dialog.open) loadFile(e.dataTransfer.files[0]);
};
