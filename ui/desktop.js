'use strict';
const host = window.chrome?.webview;
function send(message) { host?.postMessage(message); }
function start() {
  if (embeddedReport) return loadReport();
  loadDemo('transpose').then(() => { if (host) send({ action:'ready' }); });
}
function help() {
  showDialog('如何读懂内存地图', [
    '<div class="tips">',
    '<div><strong>读写方向</strong><span>青色是读取，橙色是写入，紫色表示一格中两者都有。点击顶部的读取或写入可单独筛选。</span></div>',
    '<div><strong>地址顺序</strong><span>连续视图从左到右、从上到下排列。行列标注是相对起点的十六进制偏移。总览将活跃区块按地址紧排，隐藏空隙。</span></div>',
    '<div><strong>亮度含义</strong><span>轨迹越亮，访问越近。热度越亮，访问越多。下方的范围菜单可以只看最近几次访问。</span></div>',
    '<div><strong>逐步查看</strong><span>白框标出当前访问。单击锁定一格，再用详情中的箭头在同格访问之间跳转。双击放大，滚轮缩放，拖动平移。</span></div>',
    '<div><strong>单条指令</strong><span>点击右侧的指令地址，只看这条指令的访问。比较相邻两次访问的地址差，可找出连续读取和跨行写入。再点一次恢复。</span></div>',
    '<div><strong>示例连线</strong><span>暂停示例，移开鼠标。实线连接刚完成的一对读写，虚线指向下一次写入。普通记录只显示实测地址，不推测数据流。</span></div>',
    '<div><strong>实时预览</strong><span>预览最近提交的最多 8,192 次访问，序号从 1 开始。点「暂停预览」可检查这段记录，后台继续采集。结束后自动打开完整记录。</span></div>',
    '<div><strong>时间轴</strong><span>横向是访问序号，纵向是折叠空隙后的起始地址。多线程按批次合并，回放速度由你设置。</span></div></div>',
    '<h3>常用键盘操作</h3><div class="hotkeys">',
    ...[['播放或暂停','Space'],['前后单步','← / →'],['跳转序号','J'],['搜索地址','G'],['缩放','+ / −'],['恢复视图','0'],['定位当前访问','L'],['切换跟随','F'],['首尾跳转','Home / End'],['解除锁定','Esc']]
      .map(([label,k]) => '<div>' + label + '<kbd>' + k + '</kbd></div>'),
    '</div><small>这里显示用户态虚拟地址和访问范围。颜色无法说明字节值、物理内存位置或实际缓存命中情况。</small>'
  ].join(''));
}
function explain() {
  if (S.source?.report) return explainReport();
  const id = S.source?.demo;
  if (!id) return help();
  const next = id === 'transpose' ? 'tiled' : 'transpose';
  const details = {
    transpose:[
      'B[c][r] = A[r][c]',
      'A 和 B 都是 128 × 128 的行优先矩阵，每个元素占 4 字节。上半部是 A，下半部是 B。',
      '当 c 增加 1，读取 A 的地址前进 4 字节，写入 B 的地址前进一整行，也就是 512 字节。每格 64 字节时，相邻写入相距 8 格，中间隔着 7 格。'
    ],
    tiled:[
      'for (每个 16 × 16 小块)\n    B[c][r] = A[r][c]',
      '普通转置每轮跨越目标矩阵的 128 行。这次先做完一个 16 × 16 小块，再移动到另一个小块。',
      '彩色区域更集中，相邻的访问更有可能复用近期触及的地址。这里记录的是地址访问，实际缓存表现还取决于硬件。'
    ],
    gather:[
      'B[i] = A[随机下标]',
      '读取的下标来自固定种子的伪随机序列，写入位置每次向前移动 4 字节。',
      '上半部亮点散落，下半部依次填满。切换到热度，可以分辨哪些源地址被反复读取。'
    ]
  }[id];
  showDialog(demos[id].hint, '<p>' + details[1] + '</p><div class="example">' + esc(details[0]) +
    '</div><p>' + details[2] + '</p><small>示例来自 matrix.exe 的实测记录，仅保留一次运算中两个数组的访问。切换读写筛选或缩放后，图案也会变化。</small>' +
    '<div class="actions"><button class="outlined" id="fromStart">从头播放</button><button class="primary" id="compare">对比' +
    demos[next].name + '</button></div>');
  $('compare').onclick = () => { dialog.close(); loadDemo(next); };
  $('fromStart').onclick = async () => {
    dialog.close();
    await loadDemo(id);
    seek(1);
    togglePlay();
  };
}
function sessionInfo() {
  if (!S.index) return;
  const { meta, n, bytes:volume, threads } = S.index;
  const states = ['未结束或异常中断','已结束','已达上限','已手动停止','写入错误'];
  const rows = [
    ['程序',meta.name + ' · ' + meta.bits + ' 位'],
    ['来源',S.source.sample ? '监视样本 · 1/'+S.source.sample : S.source.demo ? '实测示例 · 仅两个数组' : S.source.live ? '最近一批的实时预览' :
      meta.libraries ? '主程序与动态库等用户态指令' : '主程序指令'],
    ['采集状态',S.source.live ? S.live ? '正在采集' : '仅预览快照' : states[meta.status]],
    ['开始方式',meta.manual ? '手动开始（批次边界）' : '立即记录'],
    ['主模块起点',hex(meta.base)],['进程 ID',meta.pid],['线程数',num(threads.length)],
    ['当前筛选 / 总事件', num(n) + ' / ' + num(meta.count)],
    ['筛选后的访问字节总量',bytes(volume)],S.source.sample ? ['跳过批次',num(S.source.loss)] : ['跳过设置',num(meta.skip) + ' 次'],
    ['渲染方式',paint.backend],['建立索引',S.perf.index.toFixed(1) + ' ms']
  ];
  const info = rows.map(([k,v]) => '<div><dt>' + k + '</dt><dd title="' + esc(v) + '">' + esc(v) + '</dd></div>').join('');
  const saved = S.source.path;
  showDialog('记录信息', '<dl>' + info + '</dl>' +
    (saved ? '<div class="example">' + esc(saved) + '</div>' : '') +
    '<small>每条记录包含数据地址、指令地址、方向、长度和线程。事件代表指令尝试的访问。导出保留当前记录中的全部事件，包含被筛选隐藏的部分。</small>' +
    (S.source.fullKey ? '<div class="actions"><button class="primary" id="retrySnapshot">打开完整记录</button></div>' :
    S.live || S.source.live ? '' : '<div class="actions">' +
    (saved && host ? '<button class="outlined" id="folder">打开所在文件夹</button>' : '') +
    '<button class="primary" id="save">另存为 .mtrace</button></div>'));
  if ($('retrySnapshot')) $('retrySnapshot').onclick = () => { dialog.close(); send({ action:'reopen',key:S.source.fullKey }); };
  if ($('folder')) $('folder').onclick = () => send({ action:'folder', key:S.source.key });
  if ($('save')) $('save').onclick = () => {
    if (S.source.key && host) { send({ action:'save', key:S.source.key }); return; }
    const a = html('a');
    a.href = URL.createObjectURL(S.source.blob);
    a.download = S.source.fileName || 'record.mtrace';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  };
}
$('help').onclick = help;
$('explain').onclick = explain;
$('sessionInfo').onclick = sessionInfo;

let target = null, savedDir = '', lastLiveCount = -1, incoming = null, latest = null;
function captureDialog(wantMonitor = false) {
  if (S.live) return toast('已有一个采集任务正在运行。');
  if (!host) {
    showDialog('在桌面版采集程序', '<p>这个离线查看器可以回放示例和 .mtrace 文件。要采集已有的 Windows 程序，请打开桌面发行包里的 <em>MemScope.exe</em>。</p>' +
      '<p>在桌面版中点击「采集程序」，选择一个可信的本地 EXE，检查参数后开始。整个过程无需修改目标的源码。</p>' +
      '<div class="actions"><button class="outlined" id="openHere">打开已有记录</button><button class="primary" id="demoHere">体验实测示例</button></div>');
    $('openHere').onclick = () => { dialog.close(); $('file').click(); };
    $('demoHere').onclick = () => { dialog.close(); loadDemo('transpose'); };
    return;
  }
  showDialog('启动程序', [
    '<div id="launchMode" class="segmented"><button id="useMonitor">实时监视</button><button id="useTrace">完整采集</button></div>',
    '<div class="field">目标程序<div class="choose-path"><input id="target" readonly placeholder="选择本地 .exe" aria-label="目标程序"><button id="browse" class="outlined">浏览…</button></div></div>',
    '<small id="architecture">支持 Windows x64 和 x86 原生程序。<button id="tryExample" class="link">使用示例 matrix.exe</button></small>',
    '<label class="field">命令行参数 <input id="args" maxlength="4096" placeholder="可留空，按 Windows 命令行格式填写" spellcheck="false"></label>',
    '<div id="monitorSettings"><label class="field">发送到地图的样本<select id="sampling"><option value="64">轻量 · 每 64 次约取 1 次</option><option value="8">精细 · 每 8 次约取 1 次</option><option value="1">逐条 · 适合访问量小的程序</option></select></label>',
    '<small>持续观察主程序的 CPU 读写，无需写记录文件。抽样降低传输和绘图开销，程序仍会受到插桩影响。结束后可检查最近的样本。</small></div>',
    '<div id="traceSettings"><div class="pair"><label class="field">最多记录<select id="cap"><option value="100000">10 万次 · 2.4 MB</option><option value="500000">50 万次 · 12 MB</option><option value="1000000" selected>100 万次 · 24 MB</option><option value="5000000">500 万次 · 120 MB</option><option value="10000000">1,000 万次 · 240 MB</option></select></label>',
    '<label class="field">先跳过的访问次数<input id="skip" type="number" min="0" max="1000000000" step="1" value="0"></label></div>',
    '<label class="checkbox"><input type="checkbox" id="manual">先启动程序，等我点击后再开始记录</label>',
    '<small id="manualHint" hidden>开始和停止按批次生效。每个线程的第一批可能包含点击前的部分访问。等待阶段也有采集开销。</small>',
    '<label class="checkbox"><input type="checkbox" id="libraries">同时记录主程序之外的用户态指令（含动态库）</label>',
    '<small>默认记录主程序发出的访问，包括它读写的栈和堆。到达上限后停止写入，目标程序继续运行。</small>',
    '<small id="pathHint"></small></div>',
    '<label class="checkbox"><input type="checkbox" id="console">显示控制台，供交互式命令行程序使用</label>',
    '<p class="warning">采集会实际运行所选文件，并可能使它变慢。请只选择可信且允许分析的程序。</p>',
    '<p id="problem" class="problem" role="alert" hidden></p>',
    '<div class="actions"><button class="quiet" id="cancelCapture">取消</button><button id="run" class="primary" disabled>开始采集</button></div>'
  ].join(''));
  const mode = live => {
    wantMonitor = live;
    $('monitorSettings').hidden = !live;
    $('traceSettings').hidden = live;
    $('useMonitor').classList.toggle('active',live);
    $('useTrace').classList.toggle('active',!live);
    pressed($('useMonitor'),live); pressed($('useTrace'),!live);
    set('run',live ? '启动并监视' : $('manual').checked ? '启动并等待' : '开始采集');
  };
  $('useMonitor').onclick = () => mode(true);
  $('useTrace').onclick = () => mode(false);
  mode(wantMonitor === true);
  if (savedDir) set('pathHint', '记录保存在 ' + savedDir);
  $('cancelCapture').onclick = () => dialog.close();
  const choose = action => {
    target = null;
    $('target').value = '';
    $('args').value = '';
    $('architecture').firstChild.textContent = '支持 Windows x64 和 x86 原生程序。';
    $('run').disabled = true;
    send({ action });
  };
  $('browse').onclick = () => choose('choose');
  $('tryExample').onclick = () => choose('example');
  $('manual').onchange = () => {
    $('manualHint').hidden = !$('manual').checked;
    set('run', $('manual').checked ? '启动并等待' : '开始采集');
  };
  if (target) showTarget();
  $('run').onclick = () => {
    if (!target || (!wantMonitor && !$('skip').reportValidity())) return;
    $('run').disabled = true;
    $('problem').hidden = true;
    if (wantMonitor) return send({action:'monitor', target:target.key, args:$('args').value,
        console:$('console').checked, rate:Number($('sampling').value)});
    send({ action:'start', target:target.key, args:$('args').value, limit:Number($('cap').value),
           skip:Number($('skip').value), libraries:$('libraries').checked, console:$('console').checked,
           manual:$('manual').checked });
  };
}
function showTarget() {
  if (!dialog.open || !$('target')) return;
  $('target').value = target.path;
  $('target').title = target.path;
  $('target').scrollLeft = $('target').scrollWidth;
  $('architecture').firstChild.textContent = '已识别 ' + target.bits + ' 位程序。';
  $('problem').hidden = true;
  $('run').disabled = false;
  $('args').value = '';
}
function liveControls(on) {
  S.live = on;
  $('live').hidden = !on;
  if (!on) {
    latest = null;
    S.frozen = false;
    $('freeze').hidden = true;
    $('waiting').hidden = true;
    $('app').classList.remove('capturing');
  }
  syncInputs();
}
async function displayLatest() {
  if (!latest || S.busy || !streaming() || incoming || latest.count <= lastLiveCount) return;
  const { count, preview } = latest;
  lastLiveCount = count;
  const data = Uint8Array.from(atob(preview), c => c.charCodeAt(0));
  await openBuffer(data.buffer, { live:true, offset:count - (data.byteLength - 128) / 24 });
  if (!S.live || incoming) return;
  $('waiting').hidden = true;
  $('app').classList.remove('capturing');
  $('freeze').hidden = false;
  liveControls(true);
}
function freezePreview(on) {
  stopPlayback(); closeMenu(); clearHover();
  S.frozen = on;
  const b = $('freeze');
  pressed(b,on);
  icon(b.firstElementChild, on ? 'play' : 'pause');
  b.lastChild.nodeValue = on ? '继续预览' : '暂停预览';
  b.title = on ? '回到最新一批访问' : '暂停画面并检查本批访问，采集继续';
  if (S.source?.live) set('sourceTag', on ? '预览暂停' : '实时预览');
  syncInputs();
  if (on) toast('画面已暂停，采集仍在继续。可以逐条回看这段访问。');
  else if (latest) {
    lastLiveCount = -1;
    displayLatest();
  }
}
$('freeze').onclick = () => freezePreview(!S.frozen);
function showWaiting(name, manual) {
  $('waiting').hidden = false;
  $('app').classList.add('capturing');
  $('waiting').querySelector('strong').textContent = manual ? '等待你开始记录' : '正在等待第一批访问';
  $('waiting').querySelector('span').textContent = manual ? '在目标程序中准备好后，点击上方的「开始记录」。' :
    '采集器按批提交数据。访问较少的程序会在退出时提交剩余记录。';
  $('beginRecording').hidden = !manual;
  $('beginRecording').disabled = false;
  set('liveTitle',(manual ? '已启动 ' : '正在采集 ') + name);
  $('stop').lastChild.nodeValue = manual ? '取消记录' : '结束采集';
}
async function nativeMessage({ data:m }) {
  if (!m || !m.type) return;
  switch (m.type) {
    case 'monitorDock': Monitor.docked(m.docked); break;
    case 'monitorEnd': Monitor.end(m); break;
    case 'config': savedDir = m.directory; break;
    case 'target':
      target = m;
      if (!dialog.open && m.initial) captureDialog();
      showTarget();
      break;
    case 'error':
      if (m.running && S.live) {
        $('beginRecording').disabled = false;
        $('stop').disabled = false;
        set('liveTitle','采集任务仍在运行');
        notice(m.text);
      } else if (dialog.open && $('problem')) {
        $('problem').hidden = false;
        set('problem',m.text);
        $('run').disabled = !target;
      } else {
        incoming = null;
        liveControls(false); busy(null); notice(m.text);
      }
      break;
    case 'message': toast(m.text); break;
    case 'begin':
      dialog.close(); stopPlayback(); notice(''); liveControls(true);
      freezePreview(false);
      $('freeze').hidden = true;
      $('freeze').disabled = false;
      lastLiveCount = -1;
      $('stop').disabled = false;
      showWaiting(m.name, m.waiting);
      set('liveCount',''); set('liveTime','');
      $('live').querySelector('.progress div').style.width = '0%';
      break;
    case 'recording':
      showWaiting(m.name,false);
      break;
    case 'progress': {
      set('liveTime', (m.elapsed / 1000).toFixed(1) + ' s');
      set('liveCount',num(m.count) + ' / ' + num(m.limit));
      $('live').querySelector('.progress div').style.width = (100 * m.count / m.limit) + '%';
      if (m.preview && S.live) latest = m;
      await displayLatest();
      break;
    }
    case 'record': {
      stopPlayback(); closeMenu();
      if (dialog.open) dialog.close();
      $('freeze').disabled = true;
      $('stop').disabled = true;
      busy('正在载入采集结果…', () => {
        incoming = null;
        send({ action:'cancelRead',key:m.key });
        liveControls(false);
        busy(null);
        if (S.source?.live) { S.source.fullKey = m.key; set('sourceTag','预览快照'); }
        notice('已取消加载。完整文件保存在 ' + m.path, m.key);
      });
      try {
        if (!Number.isSafeInteger(m.size) || m.size < 128 || m.size > maxBytes)
          throw Error('记录大小超出范围。');
        incoming = { key:m.key, path:m.path, warning:m.warning, offset:0, data:new Uint8Array(m.size) };
        send({ action:'read', key:m.key });
      } catch (e) {
        send({ action:'cancelRead',key:m.key });
        liveControls(false); busy(null); notice('记录保存在 ' + m.path + '。' + e.message, m.key);
      }
      break;
    }
  }
}
$('capture').onclick = () => captureDialog(false);
$('monitor').hidden = !host;
$('monitor').onclick = () => captureDialog(true);
$('beginRecording').onclick = () => {
  $('beginRecording').disabled = true;
  send({ action:'beginRecording' });
};
$('stop').onclick = () => {
  $('stop').disabled = true;
  $('beginRecording').disabled = true;
  set('liveTitle','正在结束采集…');
  send({ action:'stop' });
};
host?.addEventListener('message', nativeMessage);
host?.addEventListener('sharedbufferreceived', e => {
  if (e.additionalData?.monitor) return Monitor.start(e.getBuffer(),e.additionalData);
  const { key, offset } = e.additionalData;
  const source = e.getBuffer();
  try {
    if (!incoming || key !== incoming.key) return;
    if (offset !== incoming.offset) throw Error('记录块的顺序异常。');
    incoming.data.set(new Uint8Array(source), offset);
    incoming.offset += source.byteLength;
    progress('载入采集结果',100 * incoming.offset / incoming.data.byteLength);
    if (incoming.offset === incoming.data.length) {
      const { data, path, warning } = incoming;
      incoming = null;
      liveControls(false);
      openBuffer(data.buffer, { key, path, warning });
    } else {
      send({ action:'read', key });
    }
  } catch (err) {
    send({ action:'cancelRead',key });
    incoming = null;
    liveControls(false);
    busy(null);
    notice('载入记录失败。' + err.message, key);
  } finally { host.releaseBuffer(source); }
});
start();
