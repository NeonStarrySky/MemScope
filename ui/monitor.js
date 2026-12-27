'use strict';

const Monitor = (() => {
  const screen = html('div','');
  screen.id='scope';
  screen.hidden=true;
  screen.innerHTML = `
    <header class="topbar">
      <div class="brand"><img alt="" width="32" height="32">MemScope</div><div class="divider"></div>
      <span class="mo-state"><b></b><span id="moState">监视中</span></span>
      <strong id="moTarget"></strong><span class="tag" id="moSample"></span>
      <div class="stretch"></div><span class="mono" id="moTime">00:00</span>
      <button class="quiet icon" id="moInfo" aria-label="监视详情与快捷键" title="监视详情与快捷键"><i data-icon="info"></i></button>
      <button class="quiet small" id="moDock" title="将监视器靠右置顶，保留目标程序窗口位置"><i data-icon="dock"></i><span>靠右置顶</span></button>
      <button class="outlined" id="moPause" title="暂停地图，目标继续运行（空格）"><i data-icon="pause"></i><span>定格</span></button>
      <button class="outlined" id="moFinish" title="停止采集，目标继续运行"><i data-icon="stop"></i>结束监视</button>
      <button class="outlined" id="moBack" hidden><i data-icon="left"></i>返回</button>
      <button class="primary" id="moReplay" hidden><i data-icon="history"></i>回放样本</button>
    </header>
    <div id="moAlert" role="status" hidden></div>
    <div class="mo-body">
      <section class="panel mo-map">
        <div class="mo-row">
          <h1>实时内存地图</h1>
          <div id="moOps" class="stats">
            <button id="moRead" title="只显示读取"><b class="swatch read"></b>读 <strong>—</strong></button>
            <button id="moWrite" title="只显示写入"><b class="swatch write"></b>写 <strong>—</strong></button>
          </div>
          <span class="muted mo-unit">样本 / 秒</span>
          <div class="stretch"></div>
          <button id="moStack" class="quiet small" aria-pressed="false" title="从地图隐藏使用栈指针作基址的访问">隐藏栈</button>
          <div class="segmented"><button id="moFlow" class="active">余辉</button><button id="moHeat">热度</button></div>
        </div>
        <div class="mo-tools">
          <button id="moOverview" class="quiet small" title="回到活跃页总览 (0)"><i data-icon="layers"></i><span>活跃页总览</span></button>
          <div class="divider"></div>
          <button id="moGoto" class="quiet small" title="跳到数据地址 (G)"><i data-icon="search"></i><span class="mono" id="moRange"></span></button>
          <div class="stretch"></div>
          <button id="moLess" class="quiet icon small" aria-label="缩小"><i data-icon="minus"></i></button>
          <button id="moScale" class="quiet small mono" title="选择每格字节数"></button>
          <button id="moMore" class="quiet icon small" aria-label="放大"><i data-icon="plus"></i></button>
          <button id="moFit" class="quiet icon small" aria-label="恢复总览" title="恢复总览 (0)"><i data-icon="fit"></i></button>
        </div>
        <div id="moPlot">
          <div id="moX" class="mono"></div><div id="moY" class="mono"></div>
          <div id="moGrid" tabindex="0" role="application" aria-label="地址地图，方向键移动，回车锁定">
            <canvas id="moMatrix"></canvas><canvas id="moOverlay"></canvas>
            <div id="moWaiting"><span class="spinner"></span><strong>正在等待首批访问</strong><span>启动和图形初始化可能需要几十秒</span></div>
          </div>
        </div>
        <div class="mo-legend">
          <span>读取</span><i></i><span>读写</span><i></i><span>写入</span>
          <div class="stretch"></div>
          <span id="moHint">单击锁定 · 双击聚焦 · 滚轮缩放</span>
          <button class="quiet mini" id="moFade"><i data-icon="history"></i><span></span><i data-icon="down"></i></button>
        </div>
        <div class="mo-scrub" id="moScrub" hidden>
          <button class="quiet small icon" id="moPrev" aria-label="上一个样本" title="上一个样本 (←)"><i data-icon="prev"></i></button>
          <button class="quiet small icon" id="moNext" aria-label="下一个样本" title="下一个样本 (→)"><i data-icon="next"></i></button>
          <span>样本</span><span class="mono" id="moPosition"></span>
          <input type="range" id="moSeek" min="1" max="1" step="1" value="1" aria-label="浏览保留的样本">
          <button class="quiet small" id="moLast">最新</button>
        </div>
      </section>
      <aside class="panel mo-side">
        <div class="mo-row"><h2 id="moKind">最近访问</h2><div class="stretch"></div>
          <button class="quiet small" id="moUnlock" hidden><i data-icon="pinOff"></i>解除锁定</button>
          <button class="quiet small" id="moFocus"><i data-icon="focus"></i>聚焦</button></div>
        <div class="mo-data">
          <div><span id="moRW" class="badge">—</span><span class="mono" id="moWidth"></span>
            <div class="stretch"></div><span id="moAgo" class="muted"></span></div>
          <strong id="moAddr" class="mono">—</strong>
          <div id="moBytes"></div>
          <dl>
            <div><dt>指令偏移</dt><dd class="mono" id="moPC">—</dd></div>
            <div><dt>线程 ID</dt><dd class="mono" id="moThread">—</dd></div>
            <div><dt>当前页读 / 写</dt><dd class="mono" id="moPageRW">—</dd></div>
          </dl>
        </div>
        <div class="mo-row mo-sep"><h2>活跃内存页</h2><div class="stretch"></div><span class="muted">4 KiB / 页</span></div>
        <div id="moHot"></div>
      </aside>
      <section class="panel mo-chart">
        <div class="mo-row">
          <i data-icon="pulse"></i><h2>读写速率</h2><span class="muted">最近 10 秒</span>
          <div class="stretch"></div>
          <div class="mo-stat" title="当前显示会话已接收的样本量"><span>已接收</span><strong id="moCount">0</strong></div>
          <div class="mo-stat" title="程序忙碌、定格或后台时，未读取的过期批次会被跳过"><span>跳过批次</span><strong id="moLoss">0</strong></div>
          <div class="mo-stat mo-fps" title="地图绘制帧率，目标程序帧率需独立测量"><span>地图帧率</span><strong id="moFPS">—</strong></div>
        </div>
        <div class="mo-graph"><div id="moValues" class="mono"></div><canvas id="moTrend"></canvas></div>
        <div class="mo-ticks mono"><span>−10 s</span><span>−8 s</span><span>−6 s</span><span>−4 s</span><span>−2 s</span><span>现在</span></div>
      </section>
    </div>`;
  document.body.appendChild(screen);
  screen.querySelector('img').src=document.querySelector('.brand img').src;
  screen.querySelectorAll('i[data-icon]').forEach(el=>icon(el,el.dataset.icon));
  const grid=$('moGrid'), trend=$('moTrend'), lines=$('moOverlay');
  const fmt=(a,bits)=>'0x'+digits(a,bits===32?8:12);
  const compact=n=>n>=1e6?(n/1e6).toFixed(2)+' M':n>=1000?(n/1000).toFixed(1)+' k':num(Math.round(n));
  const second=t=>[Math.floor(t/60000),Math.floor(t/1000)%60].map(x=>String(x).padStart(2,'0')).join(':');
  let nowSession=null, renderer=null;
  const time=()=>performance.now();
  const address=(a)=>fmt(a,nowSession.bits);
  const label=(id,v)=>{const e=$(id).querySelector('span');if(e.textContent!==v)e.textContent=v;};
  function start(buffer,info) {
    if (nowSession) { host?.releaseBuffer(buffer); return; }
    dialog.close(); closeMenu(); hideTip(); stopPlayback();
    S.live=true;
    $('app').hidden=true;
    screen.hidden=false;
    const t=time();
    const s=nowSession={...info, data:new StreamData(buffer,info.bits,info.rate), buffer, started:t, last:t, paintAt:t,
      segment:t, uiAt:-1e6, rateAt:t, trend:[], reads:0,writes:0, readRate:0,writeRate:0,
      frames:0, counter:0, fps:0, paused:false, ended:false, locked:null, hover:-1, heat:false,
      viewTime:t, activeRows:[], lastReset:-1, marks:'', sizeDirty:true, cursor:null, hoverTime:0};
    if (!renderer) renderer=new MemoryPaint.Renderer($('moMatrix'), lines, trend,()=>{ if(nowSession) nowSession.sizeDirty=true; });
    renderer.resize();
    $('moAlert').hidden=true;
    $('moWaiting').hidden=false;
    $('moWaiting').querySelector('strong').textContent='正在等待首批访问';
    $('moWaiting').querySelector('span:last-child').textContent='启动和图形初始化可能需要几十秒';
    $('moWaiting').querySelector('.spinner').hidden=false;
    $('moPause').hidden=$('moFinish').hidden=false;
    $('moDock').hidden=!host;
    docked(false);
    $('moFinish').disabled=false;
    $('moBack').hidden=$('moReplay').hidden=true;
    $('moHot').replaceChildren();
    set('moTarget',s.name); set('moSample',(s.bits===64?'x64':'x86')+' · '+(s.rate===1?'逐条':'1 / '+s.rate+' 抽样'));
    $('moHot').onpointerleave=()=>{s.holdList=false;};
    $('moHot').onpointerenter=()=>{s.holdList=true;};
    $('moHot').onfocusin=()=>{s.holdList=true;};
    $('moHot').onfocusout=()=>{s.holdList=false;};
    set('moFPS','—');
    status(s); viewChanged(s);
    tick(s,t);
  }
  function end(info) {
    const s=nowSession;
    if (!s || s.key!==info.key || s.ended) return;
    if (!s.paused) update(s,time(),true);
    const d=s.data;
    d.shared=null;
    host?.releaseBuffer(s.buffer); s.buffer=null;
    s.ended=true;
    if (info.warning) {set('moAlert',info.warning); $('moAlert').hidden=false;}
    if (!d.count) {
      $('moWaiting').querySelector('.spinner').hidden=true;
      $('moWaiting').querySelector('strong').textContent='没有收到样本';
      $('moWaiting').querySelector('span:last-child').textContent='可以返回后尝试逐条监视';
    }
    $('moPause').hidden=$('moFinish').hidden=true;
    $('moDock').hidden=true;
    $('moBack').hidden=$('moReplay').hidden=false;
    $('moReplay').disabled=!d.count;
    status(s); paintNow(s,true);
  }
  function leave(replay) {
    const s=nowSession;
    if (!s?.ended) return;
    const raw=replay?s.data.snapshot():null;
    nowSession=null;
    cancelAnimationFrame(s.raf);
    closeMenu(); hideTip(); S.live=false;
    screen.hidden=true; $('app').hidden=false;
    if (raw) openBuffer(raw,{sample:s.rate, loss:s.data.skipped+s.data.producerSkipped,live:true,
      offset:Math.max(0,s.data.count-s.data.cap)});
    else {syncInputs(); redraw();}
  }
  function status(s) {
    screen.classList.toggle('mo-still',s.paused||s.ended);
    const browse=!!s.data.count && (s.paused||s.ended);
    $('moScrub').hidden=!browse;
    screen.querySelector('.mo-legend').hidden=browse;
    if (browse) {
      $('moSeek').max=Math.min(s.data.count,s.data.cap);
      const m=Number($('moSeek').max);
      $('moSeek').value=s.cursor==null?m:m+s.cursor-s.data.count+1;
      cursorInfo();
    }
    set('moState',s.ended?'已结束':s.paused?'已定格':'监视中');
    icon($('moPause').firstChild,s.paused?'play':'pause');
    label('moPause',s.paused?'继续':'定格');
    $('moPause').title=s.paused?'回到最新访问（空格）':'定格地图，目标继续运行（空格）';
    set('moFPS',s.ended||s.paused?(s.fps?s.fps.toFixed(1)+' FPS':'—'):'—');
    pressed($('moPause'),s.paused);
    $('moPause').disabled=!s.data.count;
    $('moWaiting').hidden=!!s.data.count;
    $('moFinish').title=s.paused?'结束并保留定格时的样本，目标继续运行':'结束并保留最新样本，目标继续运行';
    if (!s.ended) set('moHint',s.paused?'已定格 · 继续时将跳至最新访问':'单击锁定 · 双击聚焦 · 滚轮缩放');
    else set('moHint','点击回放样本，逐条检查近期访问');
  }
  function pause() {
    const s=nowSession;
    if (!s || s.ended || !s.data.count) return;
    s.paused=!s.paused;
    if (!s.paused) {
      s.cursor=null; s.marks='';
      s.paintAt=s.rateAt=s.segment=s.last=time(); s.counter=0;
      s.trend.length=0; s.readRate=s.writeRate=0;
      const head=Atomics.load(s.data.shared,33);
      const n=(head-s.data.head)>>>0;
      s.data.skipped+=n; s.data.head=head;
      s.data.heat.fill(0); s.data.seen.fill(0);
      s.data.last.fill(0); s.data.pending.fill(0);
    }
    status(s); paintNow(s,true);
  }
  function cursorInfo() {
    const pos=Number($('moSeek').value), total=Number($('moSeek').max);
    set('moPosition',num(pos)+' / '+num(total));
    $('moPrev').disabled=pos<=1;
    $('moNext').disabled=$('moLast').disabled=pos>=total;
  }
  function scrub(value) {
    const s=nowSession,d=s.data;
    if (!(s.ended||s.paused) || !d.count) return;
    const n=Math.min(d.count,d.cap);
    const pos=clamp(Number(value),1,n);
    s.cursor=d.count-n+pos-1;
    $('moSeek').value=pos;
    s.locked=null; s.hover=-1;
    d.op=0; d.hideStack=false;
    cursorInfo();
    const addr=d.event(s.cursor).addr;
    if(d.cell(addr)<0) center(addr,d.scale);
    else viewChanged(s);
  }
  $('moSeek').oninput=e=>scrub(e.target.value);
  $('moPrev').onclick=()=>scrub(Number($('moSeek').value)-1);
  $('moNext').onclick=()=>scrub(Number($('moSeek').value)+1);
  $('moLast').onclick=()=>scrub($('moSeek').max);
  function tick(s,t) {
    if (s!==nowSession || s.ended) return;
    if (!s.paused && (t>=s.paintAt-1.3 || !s.frames)) {
      const frame=1000/60;
      s.paintAt=s.paintAt<t-frame ? t+frame : s.paintAt+frame;
      update(s,t,false);
      paintNow(s,false);
      s.frames++; ++s.counter;
      if (t-s.segment>=980) {
        s.fps=s.counter*1000/(t-s.segment);
        set('moFPS',s.fps.toFixed(1)+' FPS'); s.segment=t; s.counter=0;
      }
    } else if (s.sizeDirty) paintNow(s,true);
    s.raf=requestAnimationFrame(next=>tick(s,next));
  }
  function update(s,t,final) {
    const d=s.data;
    const was=d.count;
    d.read(t);
    if (!was && d.count) status(s);
    if (d.rank(t,final,s.locked!=null||s.hover>=0&&t-s.hoverTime<1500&&d.pages.length>0)) axes(s);
    const elapsed=Math.max(0,t-s.last);
    d.decay(elapsed);
    s.viewTime=s.last=t;
    if (t-s.rateAt>=100 || final && t-s.rateAt>45) {
      const k=1000/(t-s.rateAt);
      const read=(d.reads-s.reads)*k, write=(d.writes-s.writes)*k;
      s.readRate=s.readRate*.56+read*.44; s.writeRate=s.writeRate*.56+write*.44;
      s.trend.push({t,read,write});
      while(s.trend.length && s.trend[0].t<t-10150)s.trend.shift();
      s.rateAt=t; s.reads=d.reads; s.writes=d.writes;
      s.chartDirty=true;
    }
  }
  function paintNow(s,immediate) {
    if (s.sizeDirty) { renderer.resize(); s.sizeDirty=false; s.marks=''; immediate=true; }
    const d=s.data;
    if (s.lastReset!==d.resets) {axes(s); s.lastReset=d.resets;}
    const heat=d.heat, c=renderer.colors;
    let peak=1;
    for(let i=0;i<N;i++) peak=Math.max(peak,heat[i]+heat[i+N]);
    const norm=1/Math.log(peak+1);
    for(let i=0;i<N;i++) {
      const k=i*4, r=heat[i], w=heat[i+N], sum=r+w;
      if (sum<.015) {
        const valid=d.focus!=null || i*d.scale<d.pages.length*4096;
        c[k]=valid?33:24; c[k+1]=valid?45:33; c[k+2]=valid?58:44;
      } else {
        const age=Math.max(0,cursorTime(s)-Math.max(d.seen[i],d.seen[i+N]));
        const a=Math.log(1+sum)*norm;
        const z=s.heat ? .94*a+.12*Math.min(1,sum) :
          Math.min(1,.56*Math.sqrt(a)+.55*Math.exp(-3*age/d.pulse)*Math.min(1,sum));
        const f=w/sum, mix=1-2*Math.abs(.5-f);
        c[k]=Math.min(255,33+(36+184*f+17*mix)*z);
        c[k+1]=Math.min(255,45+(184-69*f-87*mix)*z);
        c[k+2]=Math.min(255,58+(146-113*f+110*mix)*z);
      }
      c[k+3]=255;
    }
    renderer.draw(c,renderer.ratio);
    mark(s);
    if (s.chartDirty || immediate) { chart(s); s.chartDirty=false; }
    if (immediate || s.viewTime-s.uiAt>120) {
      s.uiAt=s.viewTime; metrics(s); inspect(s); hotList(s);
    }
  }
  function cursorTime(s) {return s.cursor==null?s.viewTime:s.data.times[s.cursor&131071];}
  function mark(s) {
    const d=s.data, pin=d.cell(s.locked??(s.cursor!=null?d.event(s.cursor)?.addr:null)), h=s.hover;
    const key=pin+':'+h;
    if (key===s.marks) return;
    s.marks=key;
    const ctx=lines.getContext('2d'), w=lines.width/64, ht=lines.height/32;
    ctx.clearRect(0,0,lines.width,lines.height);
    for (const i of [h,pin]) {
      if (i<0) continue;
      const x=(i%64)*w,y=(i>>6)*ht;
      ctx.lineWidth=Math.min(1.6*renderer.ratio,w*.35,ht*.35);
      ctx.fillStyle=i===pin?'#ffffff0f':'#ffffff08';
      ctx.fillRect(x,0,w,lines.height); ctx.fillRect(0,y,lines.width,ht);
      ctx.strokeStyle=i===pin?'#fff':'#c6dae9';
      ctx.strokeRect(x+1,y+1,w-2,ht-2);
    }
  }
  function metrics(s) {
    const d=s.data;
    set('moCount',num(d.count));
    set('moLoss',num(d.skipped+d.producerSkipped));
    $('moLoss').classList.toggle('mo-amber',!!(d.skipped+d.producerSkipped));
    set('moTime',second(s.viewTime-s.started));
    for(const [id,v] of [['moRead',s.readRate],['moWrite',s.writeRate]]) {
      const b=$(id).querySelector('strong'), value=compact(v);
      if (b.textContent!==value) b.textContent=value;
    }
    if (!s.ended && !s.paused) {
      const stale=d.count && s.viewTime-d.lastTime>1500;
      set('moState',!d.count?'启动中':stale?'等待数据':'监视中');
      screen.classList.toggle('mo-idle',!!stale || !d.count);
    }
  }
  function inspect(s) {
    const d=s.data, cell=s.locked!=null?d.cell(s.locked):s.hover, target=d.address(cell);
    let e=cell>=0?d.event(d.last[cell]-1):s.cursor!=null?d.event(s.cursor):d.latest;
    if (cell<0 && (d.op && e?.write+1!==d.op || d.hideStack && e?.sp)) {
      const idx=s.cursor??(d.count-1);
      e=null;
      for (let j=idx;j>=Math.max(0,d.count-d.cap);j--) {
        e=d.event(j);
        if ((!d.op || e.write+1===d.op) && (!d.hideStack || !e.sp)) break;
        e=null;
      }
    }
    const addr=e?.addr??target, pg=addr!=null && d.pageMap.get(addr-(addr&4095));
    const image=d.header[8]+d.header[9]*4294967296;
    set('moKind',s.locked!=null?'锁定地址':cell>=0?'悬停地址':s.cursor!=null?'所选样本':'最近访问');
    $('moUnlock').hidden=s.locked==null;
    $('moFocus').disabled=addr==null;
    set('moRW',e?e.write?'写入':'读取':'空闲');
    $('moRW').className='badge '+(e?(e.write?'write':'read'):'');
    set('moWidth',e?bytes(e.size):'');
    const age=e?s.viewTime-d.times[e.pos&131071]:0;
    set('moAgo',e?(e.sp?'栈相对 · ':'')+(s.cursor!=null?'−'+Math.round(age)+' ms':age<130?'刚刚':(age/1000).toFixed(1)+' 秒前'):'近期无样本');
    set('moAddr',addr==null?'—':address(addr));
    $('moAddr').title=target!=null?'锁定区间起点 '+address(target):'样本的数据地址';
    set('moThread',e?String(e.tid):'—');
    set('moPC',e?'＋0x'+digits(e.pc-image):'—');
    $('moPC').title=e?s.name+' · '+address(e.pc):'';
    set('moPageRW',pg?num(pg.reads)+' / '+num(pg.writes):'—');
    const ratio=pg?pg.reads/(pg.reads+pg.writes)*100:0;
    $('moBytes').style.setProperty('--a',ratio+'%');
    $('moBytes').style.opacity=pg?1:0;
    s.addr=addr;
  }
  function hotList(s) {
    if (s.holdList && !s.ended) return;
    const list=s.data.pageList;
    if (s.activeRows===list) return;
    s.activeRows=list;
    const wrap=$('moHot'); wrap.replaceChildren();
    const max=list[0]?.activity||1;
    for (const p of list) {
      const row=html('button','mo-hotrow');
      row.append(html('span','mono',address(p.base)),html('span','mono',compact(p.reads+p.writes)));
      const bar=html('i');
      bar.style.setProperty('--w',Math.max(1,p.activity/max*100)+'%');
      bar.style.setProperty('--a',p.reads/(p.reads+p.writes)*100+'%');
      row.appendChild(bar);
      row.title='聚焦此页 · 累计收到 '+num(p.reads)+' 读、'+num(p.writes)+' 写 · 条长表示近期相对活跃度';
      row.onclick=()=>center(p.base+2048,2);
      wrap.appendChild(row);
    }
  }
  function chart(s) {
    const ctx=trend.getContext('2d'), w=trend.width, h=trend.height, ratio=renderer.ratio;
    ctx.clearRect(0,0,w,h);
    let peak=100;
    for (const b of s.trend) peak=Math.max(peak,b.read,b.write);
    const unit=10**(Math.floor(Math.log10(peak))-1);
    peak=Math.ceil(peak/(unit*2))*unit*2;
    const values=[compact(peak),compact(peak*.5),'0'];
    if (s.peak!==peak) { $('moValues').replaceChildren(...values.map(v=>html('span','',v))); s.peak=peak; }
    ctx.strokeStyle='#273342'; ctx.lineWidth=1;
    ctx.beginPath();
    for(let j=0;j<=5;j++) {ctx.moveTo(j*w/5,0); ctx.lineTo(j*w/5,h);}
    for(let j=0;j<=2;j++) {ctx.moveTo(0,j*(h-1)/2+.5); ctx.lineTo(w,j*(h-1)/2+.5);}
    ctx.stroke();
    const points=s.trend;
    if (!points.length) return;
    for (const [col,name] of [['#46dfcb','read'],['#ffa262','write']]) {
      ctx.beginPath();
      const left=s.viewTime-10000, first=(points[0].t-left)*w/10000;
      let y=0;
      for (const b of points) {
        const x=(b.t-left)*w/10000;
        y=(1-b[name]/peak)*(h-5*ratio)+2.5*ratio; ctx.lineTo(x,y);
      }
      ctx.lineTo(w,y); ctx.lineWidth=1.65*ratio; ctx.lineJoin='round'; ctx.strokeStyle=col; ctx.stroke();
      const gradient=ctx.createLinearGradient(0,0,0,h);
      gradient.addColorStop(0,col+'4d'); gradient.addColorStop(1,col+'05'); ctx.fillStyle=gradient;
      ctx.lineTo(w,h);ctx.lineTo(first,h);ctx.closePath();ctx.fill();
    }
  }
  trend.onpointermove=e=>{
    const s=nowSession, a=trend.getBoundingClientRect();
    const t=(a.right-e.clientX)/a.width*10;
    const item=s.trend.find(b=>b.t>=s.viewTime-t*1000);
    if (!item||item.t-s.viewTime+t*1000>300) return hideTip();
    showTip(e,'<strong>'+t.toFixed(1)+' 秒前 · 样本/秒</strong><div><b class="swatch read"></b>'+num(Math.round(item.read))+
      '<b class="swatch write"></b>'+num(Math.round(item.write))+'</div>',true);
  };
  trend.onpointerleave=hideTip;
  function axes(s) {
    const d=s.data, compact=d.focus===null;
    set('moRange',compact ? (d.pages.length?d.pages.length+' 页 · 空隙已折叠':'等待数据') :
      address(d.focus)+' – '+address(d.focus+d.scale*N-1));
    label('moOverview',compact?'活跃页总览':'返回总览');
    set('moScale',bytes(d.scale)+' / 格');
    $('moMore').disabled=d.scale<=1;
    $('moLess').disabled=d.scale>=65536;
    const x=$('moX'),y=$('moY');
    x.replaceChildren(); y.replaceChildren();
    for(let i=0;i<8;i++) {
      x.appendChild(html('span','','+'+digits(i*8*d.scale,3)));
      const cell=i*256;
      y.appendChild(html('span','',compact?d.address(cell)!=null?'#'+num(cell+1):'':'+'+digits(cell*d.scale,4)));
    }
  }
  function viewChanged(s) {
    const d=s.data;
    pressed($('moStack'),d.hideStack);
    pressed($('moRead'),d.op===1);
    pressed($('moWrite'),d.op===2);
    $('moFlow').classList.toggle('active',!s.heat);
    $('moHeat').classList.toggle('active',s.heat);
    label('moFade','衰减 '+d.pulse+' ms');
    d.rebuild(cursorTime(s),s.cursor==null?d.count:s.cursor+1); d.decay(0);
    paintNow(s,true);
  }
  function center(addr,scale,cell=1024) {
    if (addr==null) return;
    const s=nowSession,d=s.data;
    d.scale=clamp(scale,1,65536);
    d.focus=clamp(Math.floor(addr/d.scale-cell)*d.scale,0,d.max-N*d.scale);
    if (d.cell(s.locked)<0) s.locked=null;
    s.hover=-1;
    viewChanged(s);
  }
  function zoom(factor,cell) {
    const s=nowSession, d=s.data;
    const index=cell??(s.hover>=0?s.hover:d.cell(s.locked));
    const addr=d.address(index)??s.locked??s.addr??d.latest?.addr;
    center(addr,d.scale*factor,index>=0?index:1024);
  }
  function overview() {
    const s=nowSession,d=s.data;
    d.focus=null; s.locked=null; s.hover=-1;
    d.scale=clampPow2(d.pages.length*2);
    d.rank(s.viewTime,true);
    viewChanged(s);
  }
  function hotspot(i) {
    const s=nowSession,addr=s.data.address(i);
    s.locked=addr===s.locked?null:addr; mark(s); inspect(s);
  }
  function hit(e) {
    const box=grid.getBoundingClientRect();
    return clamp(Math.floor((e.clientY-box.top)*32/box.height),0,31)*64+
           clamp(Math.floor((e.clientX-box.left)*64/box.width),0,63);
  }
  grid.onpointermove=e=>{
    const s=nowSession,d=s.data;
    const i=hit(e);
    if (s.pan && d.focus!=null) {
      const step=s.pan.cell-i;
      if (step) center(s.pan.start,d.scale,-step);
      s.pan.moved ||= !!step;
      return;
    }
    if (i===s.hover) return;
    s.hover=i; s.hoverTime=time(); mark(s); inspect(s);
    const a=d.address(i);
    if (a==null) return hideTip();
    const p=d.event(d.last[i]-1);
    showTip(e,'<strong>'+address(a)+' · '+bytes(d.scale)+'</strong>'+
        (p?'<div><b class="swatch '+(p.write?'write':'read')+'"></b>'+(p.write?'写入':'读取')+' '+bytes(p.size)+' · '+address(p.addr)+'</div>':'近期无样本')+
        '<div>单击锁定 · 双击聚焦</div>');
  };
  grid.onpointerleave=()=>{const s=nowSession;if(!s)return; s.hover=-1; hideTip();mark(s); inspect(s);};
  grid.onpointerdown=e=>{
    if (e.button!==0) return;
    const s=nowSession;
    grid.setPointerCapture(e.pointerId);
    s.pan={cell:hit(e),start:s.data.focus,moved:false}; hideTip();
  };
  grid.onpointerup=e=>{
    const s=nowSession;
    if (s.pan && !s.pan.moved) hotspot(hit(e));
    s.pan=null;
  };
  grid.onpointercancel=()=>{nowSession.pan=null;};
  grid.ondblclick=e=>{const s=nowSession;center(s.data.address(hit(e)),Math.max(1,s.data.scale/8));};
  grid.onwheel=e=>{e.preventDefault();hideTip();zoom(e.deltaY<0?.5:2,hit(e));};
  $('moUnlock').onclick=()=>{const s=nowSession; s.locked=null;mark(s);inspect(s);};
  $('moFocus').onclick=()=>center(nowSession.addr,1);
  $('moOverview').onclick=$('moFit').onclick=overview;
  $('moLess').onclick=()=>zoom(2);
  $('moMore').onclick=()=>zoom(.5);
  $('moScale').onclick=()=>showMenu($('moScale'),()=>{
    const d=nowSession.data;
    for (let n=1;n<=65536;n*=2) option(bytes(n)+' / 格',()=>zoom(n/d.scale),{selected:n===d.scale});
  },'right');
  $('moStack').onclick=()=>{const s=nowSession;s.data.hideStack=!s.data.hideStack;viewChanged(s);};
  for(const [id,op] of [['moRead',1],['moWrite',2]]) $(id).onclick=()=>{
    const s=nowSession; s.data.op=s.data.op===op?0:op;viewChanged(s);
  };
  $('moHeat').onclick=$('moFlow').onclick=e=>{
    const s=nowSession; s.heat=e.currentTarget.id==='moHeat';
    $('moFlow').classList.toggle('active',!s.heat);
    $('moHeat').classList.toggle('active',s.heat);
    paintNow(s,true);
  };
  $('moFade').onclick=()=>showMenu($('moFade'),()=>{
    const s=nowSession;
    for(const ms of [180,350,650,1200,2400]) option(ms+' ms',()=>{s.data.pulse=ms;label('moFade','衰减 '+ms+' ms');},{selected:s.data.pulse===ms});
  },'right');
  $('moGoto').onclick=()=>{
    const s=nowSession;
    showDialog('聚焦虚拟地址','<label class="field">数据地址（十六进制）<input id="moInput" spellcheck="false"></label>'+
      '<p id="moInvalid" class="problem" hidden>请输入范围内的十六进制地址。</p><div class="actions"><button class="primary" id="moJump">定位</button></div>');
    const input=$('moInput');
    if (s.addr!=null) input.value=address(s.addr);
    input.select();
    $('moJump').onclick=()=>{
      const txt=input.value.trim(), value=parseInt(txt,16);
      if (!/^(0x)?[\da-f]+$/i.test(txt)||!Number.isSafeInteger(value)||value>=s.data.max)
        return $('moInvalid').hidden=false;
      dialog.close(); s.locked=value;center(value,4);
    };
    input.onkeydown=e=>{if (e.key==='Enter') { e.preventDefault();e.stopPropagation();$('moJump').click(); }};
  };
  $('moInfo').onclick=()=>{
    const s=nowSession,d=s.data;
    showDialog('实时监视 · '+s.name,
      '<div class="tips"><div><strong>采集范围</strong><span>主程序的 CPU 数据访问尝试。每线程 4,096 条成批提交，线程退出也会提交余量。'+
      (s.rate===1?'逐条发送。':'约每 '+s.rate+' 次选 1 条，未抽中的访问不出现在地图中。')+'</span></div>'+
      '<div><strong>颜色</strong><span>青色为读取，橙色为写入，紫色表示近期读写混合。越亮表示越活跃。总览按地址折叠空隙，显示最多 128 个活跃页。页统计按起始地址归类。</span></div>'+
      '<div><strong>操作</strong><span>空格定格，用滑条或左右键逐条看保留的样本。单击锁定，双击聚焦，滚轮缩放。聚焦后可拖动。G 跳地址，0 回总览。浏览样本会清除地图筛选，曲线与页统计保留定格时的值。</span></div>'+
      '<div><strong>流量</strong><span>采集器已处理 '+num(d.total||0)+' 次，已发送 '+num(d.sent||0)+' 个样本。地图收到 '+num(d.count)+' 个。跳过 '+num(d.producerSkipped+d.skipped)+' 批，无效样本 '+num(d.invalid)+' 个。未插桩位置 '+num(d.missed||0)+' 个。</span></div>'+
      '<div><strong>显示</strong><span>'+renderer.backend+' · 地图绘制帧率与目标程序帧率相互独立。下方曲线按样本到达时间分组。页计数在淘汰后重新累计。</span></div></div>'+
      '<small>定格不暂停目标。继续时会跳到最新数据。结束监视不关闭程序，可回放当前保留的最多 131,072 条样本，未写入完整记录。</small>');
  };
  $('moPause').onclick=pause;
  function docked(on) {
    pressed($('moDock'),on);
    label('moDock',on?'恢复窗口':'靠右置顶');
    $('moDock').title=on?'取消置顶并恢复原有大小与位置':'将监视器靠右置顶，保留目标程序窗口位置';
  }
  $('moDock').onclick=()=>send({action:'dockMonitor',key:nowSession.key});
  $('moFinish').onclick=()=>{
    $('moFinish').disabled=true;
    send({action:'endMonitor',key:nowSession.key});
  };
  $('moBack').onclick=()=>leave(false);
  $('moReplay').onclick=()=>leave(true);
  new ResizeObserver(()=>{if(nowSession){nowSession.sizeDirty=true;paintNow(nowSession,true);}}).observe(grid);
  function key(e) {
    const s=nowSession;
    if (!s || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key==='Escape') {if(!menu.hidden)closeMenu();else $('moUnlock').click();return;}
    if (e.key===' ' && !e.repeat) {e.preventDefault();pause();return;}
    if (e.key===' ') {e.preventDefault();return;}
    if (e.key==='0') overview();
    if (e.key.toLowerCase()==='g') {e.preventDefault();$('moGoto').click();}
    if (e.key==='+'||e.key==='=') zoom(.5);
    if (e.key==='-') zoom(2);
    if (e.key==='?') $('moInfo').click();
    if ((s.paused||s.ended) && e.target!==grid && (e.key==='ArrowLeft'||e.key==='ArrowRight')) {
      e.preventDefault();
      scrub(Number($('moSeek').value)+(e.key==='ArrowLeft'?-1:1)*(e.shiftKey?100:1));
      return;
    }
    if (e.target===grid) {
      const steps={ArrowLeft:-1,ArrowRight:1,ArrowUp:-64,ArrowDown:64};
      if (steps[e.key]) {
        e.preventDefault();s.hover=clamp(s.hover+steps[e.key],0,2047);
        mark(s);inspect(s);
      } else if(e.key==='Enter') hotspot(s.hover);
    }
  }
  return {start,end,key,docked,get current(){return nowSession;},get backend(){return renderer?.backend;}};
})();
