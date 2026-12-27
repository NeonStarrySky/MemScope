'use strict';

// An exported report carries one recording and a PC table from its own local PDB.
// Opening another file always drops the table; it cannot describe another run.
const embeddedReport = (() => {
  const data = document.getElementById('reportData');
  if (!data) return null;
  const record = JSON.parse(data.textContent);
  data.remove();
  const symbols = new Map();
  for (const group of record.groups) {
    group.sites = [];
    for (const [pc, file, line] of group.instructions) {
      symbols.set(pc, { group, file, line });
      group.sites.push(pc);
    }
    group.count = group.reads + group.writes;
  }
  return { ...record, symbols };
})();

async function loadReport() {
  if (S.live || S.busy || !embeddedReport) return;
  busy('正在打开实测记录…');
  try {
    const { payload, fileName } = embeddedReport;
    const packed = Uint8Array.from(atob(payload), c => c.charCodeAt(0));
    const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'));
    const buffer = await new Response(stream).arrayBuffer();
    if (buffer.byteLength !== 128 + embeddedReport.count * 24 || buffer.byteLength > maxBytes)
      throw Error('记录长度与报告不符。');
    await openBuffer(buffer, { report:embeddedReport, blob:new Blob([buffer]), fileName });
  } catch (e) {
    busy(null);
    notice('报告载入失败。' + e.message);
  }
}
const percentOf = (count, n) => (100 * count / n).toFixed(2) + '%';
function filterFunction(group) {
  // A function is a new slice of the original stream, not a new trace.
  if (S.busy || !S.source?.report) return;
  const sites = group?.sites === S.filter.sites ? null : group?.sites ?? null;
  if (S.filter.pc === S.source.report.spot?.pc) {
    S.mode = 'heat';
    S.rate = S.index.meta.count > 400_000 ? 100_000 : 10_000;
    S.loop = false;
  }
  S.filterAnchor = S.index.meta.count;
  setFilter({ ...emptyFilter(),sites });
}
function functionMenu() {
  const report = S.source?.report;
  if (!report) return;
  showMenu($('showFunctions'), () => {
    menuTitle('按整段记录的访存次数排序');
    option('全部访问', () => filterFunction(null), { right:num(report.count),selected:!S.filter.sites });
    menuDivider();
    for (const group of report.groups) {
      option(group.name, () => filterFunction(group), {
        mono:true, right:num(group.count), selected:S.filter.sites === group.sites,
        sub:'读 ' + num(group.reads) + '　写 ' + num(group.writes) + '　' + percentOf(group.count,report.count)
      });
      menu.lastElementChild.title = group.name + ' · ' + hex(group.start);
    }
  }, 'right');
}
function showFunctions(report) {
  const bar = $('functions');
  bar.hidden = !report;
  const focus = $('reportSpot');
  focus.hidden = !report?.spot;
  if (report?.spot) {
    const active = report.spot.pc === S.filter.pc;
    pressed(focus,active);
    focus.querySelector('span').textContent = active ? '回到全部访问' : report.spot.label;
    focus.title = report.spot.hint;
  }
  $('functionRow').hidden = $('lineRow').hidden = !report;
  if (!report) {
    document.title = 'MemScope · 内存访问可视化';
    return;
  }
  const { groups, count, title } = report;
  document.title = title + ' · MemScope';
  set('sourceName',title);
  set('sourceTag',S.index.meta.bits === 64 ? 'x64 · PDB' : 'x86 · PDB');
  set('lesson', report.spot?.pc === S.filter.pc ? '为什么会出现重复的斜线？' : '这些函数在读写什么？');
  bar.replaceChildren();
  const all = html('button','function-all');
  all.id = 'allFunctions';
  all.append(glyph('layers'),html('span','','全部访问'),html('strong','mono',num(count)));
  pressed(all,!S.filter.sites);
  all.onclick = () => filterFunction(null);
  all.title = '恢复完整记录，清除所有筛选';
  bar.appendChild(all);
  const chosen = groups.find(g => g.sites === S.filter.sites);
  const visible = groups.slice(0,4);
  if (chosen && !visible.includes(chosen)) visible[visible.length-1] = chosen;
  for (const group of visible) {
    const b = html('button','function-choice');
    const share = percentOf(group.count,count);
    b.title = group.name + ' · ' + num(group.count) + ' 次，占整份记录的 ' + share +
      '\n读取 ' + num(group.reads) + ' 次，写入 ' + num(group.writes) + ' 次';
    b.setAttribute('aria-label',group.name + '，' + share);
    pressed(b,chosen === group);
    b.onclick = () => filterFunction(group);
    const ratio = html('span','function-ratio');
    ratio.style.setProperty('--ratio',100 * group.reads / group.count + '%');
    b.append(html('strong','',group.label),html('span','mono',share),ratio);
    bar.appendChild(b);
  }
  const more = html('button','quiet function-more');
  more.id = 'showFunctions';
  more.setAttribute('aria-haspopup','true');
  more.append(glyph('code'),html('span','',groups.length + ' 个函数'),glyph('down'));
  more.onclick = functionMenu;
  bar.appendChild(more);
}
function showSymbol(pc) {
  const entry = S.source.report.symbols.get(pc);
  const label = $('currentFunction');
  label.disabled = !entry;
  const f = entry?.group;
  set('currentFunction', f ? f.short : '—');
  label.title = f ? f.name + ' · 点击切换函数筛选' : '';
  pressed(label,!!f && S.filter.sites === f.sites);
  set('currentLine', entry?.file ? entry.file + ':' + entry.line : '—');
  $('currentLine').title = $('currentLine').textContent;
}
$('currentFunction').onclick = () => {
  const entry = S.source?.report?.symbols.get(S.frame?.selected?.pc);
  if (entry) filterFunction(entry.group);
};
function explainReport() {
  const r = S.source.report;
  let content = '<p>' + esc(r.description) + '</p>';
  if (r.spot) content += '<div class="spot-note">' + esc(r.spot.hint) + '</div>';
  content += '<div class="tips report-tips">';
  for (const g of r.groups.slice(0,4)) {
    content += '<div><strong>' + esc(g.label) + '</strong><span><b class="mono">' + esc(g.short) +
      '</b>　' + percentOf(g.count,r.count) + '<br>' + (g.hint ? esc(g.hint) + '<br>' : '') +
      '读取 ' + num(g.reads) + ' 次，写入 ' + num(g.writes) + ' 次。</span></div>';
  }
  content += '</div><small>点击顶部函数，单独看这部分访问。横条的青色和橙色表示函数内读写比例。百分比按整份记录的访问次数计算，不能用来判断耗时或缓存命中率。优化和内联可能影响 PDB 行号。</small>' +
    '<div class="actions"><button id="reportHelp" class="outlined">查看操作指南</button><button id="reportAll" class="primary">回到全部访问</button></div>';
  showDialog(r.title,content);
  $('reportHelp').onclick = help;
  $('reportAll').onclick = () => { dialog.close(); filterFunction(null); };
}
$('reportSpot').onclick = async () => {
  if (S.busy || !S.source?.report?.spot) return;
  const r = S.source.report, spot = r.spot;
  if (spot.pc === S.filter.pc) return filterFunction(null);
  const group = r.symbols.get(spot.pc)?.group;
  if (!group) return;
  S.mode = 'trail';
  S.trail = 0;
  S.loop = true;
  S.rate = 500;
  S.filterAnchor = 1;
  await setFilter({ ...emptyFilter(), sites:group.sites, pc:spot.pc });
  if (S.source?.report !== r || S.filter.pc !== spot.pc) return;
  S.view = initialView();
  seek(spot.position);
  toast('已定位到一条指令。用 ← 和 → 比较相邻地址，按空格连续播放。',3500);
};
