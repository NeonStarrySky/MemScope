'use strict';

// A single 64 × 32 texture update per frame. The GPU draws cell gaps and
// corners at native resolution. Axes and pointer marks are separate layers.
const MemoryPaint = (() => {
  const W = 64, H = 32, N = W * H;
  const idle = [34, 45, 58], read = [66, 225, 202], write = [255, 156, 86], both = [183, 150, 255];
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const vertex = '#version 300 es\n' +
    'void main(){vec2 p=vec2((gl_VertexID<<1)&2, gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}';
  const fragment = '#version 300 es\n' +
    'precision highp float; uniform sampler2D colors; uniform vec2 bounds; uniform float dpr;' +
    'out vec4 outColor; void main(){vec2 p=vec2(gl_FragCoord.x,bounds.y-gl_FragCoord.y);' +
    'vec2 cell=bounds/vec2(64.,32.); vec2 g=p/cell; vec2 uv=fract(g);' +
    'float s=min(cell.x,cell.y);float gap=min(1.32*dpr,s*.105);float r=min(1.65*dpr,s*.13);' +
    'vec2 m=abs(uv-.5)*cell-cell*.5+gap+r;float dist=length(max(m,0.))+min(max(m.x,m.y),0.)-r;' +
    'vec3 c=texelFetch(colors,ivec2(g),0).rgb; c*=1.+.045*(.5-uv.y);' +
    'outColor=vec4(mix(c,vec3(.07059,.09412,.12549),smoothstep(-.55,.55,dist)),1.);}';

  function initGL(canvas) {
    const gl = canvas.getContext('webgl2', { alpha:false, antialias:false, depth:false, stencil:false,
                                            powerPreference:'low-power', preserveDrawingBuffer:true });
    if (!gl) return null;
    const program = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const bounds = gl.getUniformLocation(program, 'bounds'), dpr = gl.getUniformLocation(program, 'dpr');
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    return (colors, ratio) => {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(bounds, canvas.width, canvas.height);
      gl.uniform1f(dpr, ratio);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, colors);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  }

  function fallback(canvas) {
    const ctx = canvas.getContext('2d', { alpha:false });
    return (colors, ratio) => {
      const w = canvas.width / W, h = canvas.height / H;
      const gap = Math.min(1.25 * ratio, Math.min(w, h) * .105);
      ctx.fillStyle = '#121820';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < N; ++i) {
        const k = i * 4;
        ctx.fillStyle = 'rgb(' + colors[k] + ',' + colors[k + 1] + ',' + colors[k + 2] + ')';
        const x = (i % W) * w + gap, y = (i >> 6) * h + gap;
        if (ctx.roundRect && Math.min(w, h) > 7) {
          ctx.beginPath();
          ctx.roundRect(x, y, w - 2 * gap, h - 2 * gap, Math.min(1.6 * ratio, h * .13));
          ctx.fill();
        } else ctx.fillRect(x, y, w - 2 * gap, h - 2 * gap);
      }
    };
  }

  function size(canvas) {
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width * dpr)), h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return dpr;
  }

  function compactOffset(addr, map) {
    const pages = map.pages;
    let lo = 0, hi = pages.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (pages[mid] <= addr) lo = mid + 1;
      else hi = mid;
    }
    if (lo === 0 || addr - pages[lo - 1] >= map.unit) return -1;
    return (lo - 1) * map.unit + (addr - pages[lo - 1]);
  }
  function toAddress(offset, map) {
    const index = Math.floor(offset / map.unit);
    return index < 0 || index >= map.pages.length ? null : map.pages[index] + offset % map.unit;
  }
  function cellFor(addr, view, map) {
    if (addr == null) return -1;
    const delta = view.compact ? compactOffset(addr, map) : addr - view.base;
    const c = Math.floor(delta / view.scale);
    return c < 0 || c >= N ? -1 : c;
  }
  function addressFor(cell, view, map) {
    if (cell < 0 || cell >= N) return null;
    return view.compact ? toAddress(cell * view.scale, map) : view.base + cell * view.scale;
  }

  class Renderer {
    constructor(canvas, marks, timeline, redraw) {
      this.canvas = canvas;
      this.marks = marks;
      this.timeline = timeline;
      this.colors = new Uint8Array(N * 4);
      this.redraw = redraw;
      this.setup();
    }
    setup() {
      let fn = null;
      try { fn = initGL(this.canvas); } catch (error) { console.warn('WebGL2', error.message); }
      if (fn) {
        this.backend = 'WebGL 2';
        this.canvas.addEventListener('webglcontextlost', event => {
          event.preventDefault();
          this.useCanvas();
          this.redraw();
        }, { once:true });
        this.draw = fn;
      } else this.useCanvas();
    }
    useCanvas() {
      // A canvas cannot switch context types. Replace a failed GL canvas first.
      const clone = this.canvas.cloneNode(false);
      this.canvas.replaceWith(clone);
      this.canvas = clone;
      this.backend = 'Canvas 2D';
      this.draw = fallback(clone);
    }
    resize() {
      this.ratio = size(this.canvas);
      size(this.marks);
      size(this.timeline);
    }
    grid(frame, map, mode) {
      const { cells, pos, trail, view } = frame;
      const colors = this.colors;
      let max = 1;
      for (let i = 0; i < N; ++i) max = Math.max(max, cells[i] + cells[i + N]);
      const inv = 1 / Math.log2(1 + max);
      const span = Math.max(1, trail ? Math.min(pos, trail) : pos);
      for (let i = 0; i < N; ++i) {
        const r = cells[i], w = cells[i + N], k = i * 4;
        if (!r && !w) {
          const off = view.compact && i >= map.length;
          colors[k] = off ? 23 : idle[0];
          colors[k + 1] = off ? 31 : idle[1];
          colors[k + 2] = off ? 41 : idle[2];
        } else {
          const color = r && w ? both : r ? read : write;
          const last = Math.max(cells[i + N * 2], cells[i + N * 3]);
          const age = (pos - last) / span;
          const brightness = mode === 'heat'
            ? .2 + .8 * Math.log2(1 + r + w) * inv
            : .22 + .70 * Math.pow(Math.max(0, 1 - age), 1.85) + .15 * Math.exp(-age * 55);
          for (let j = 0; j < 3; ++j)
            colors[k + j] = Math.min(255, idle[j] + brightness * (color[j] - idle[j]));
        }
        colors[k + 3] = 255;
      }
      this.draw(colors, this.ratio);
      return max;
    }
    link(ctx, frame, map, width, height) {
      const [from,to] = frame.pair;
      const a = cellFor(from.addr,frame.view,map), b = cellFor(to.addr,frame.view,map);
      if (a < 0 || b < 0 || a === b) return;
      const x1 = (a % W + .5) * width / W, y1 = ((a >> 6) + .5) * height / H;
      const x2 = (b % W + .5) * width / W, y2 = ((b >> 6) + .5) * height / H;
      const dy = y2 - y1;
      if (Math.hypot(x2-x1,dy) < 30) return;
      ctx.save();
      ctx.scale(this.ratio,this.ratio);
      const gradient = ctx.createLinearGradient(x1,y1,x2,y2);
      gradient.addColorStop(0,'#86ffeb');
      gradient.addColorStop(.5,'#ccdae3');
      gradient.addColorStop(1,'#ffbb88');
      ctx.beginPath();
      ctx.moveTo(x1,y1);
      ctx.bezierCurveTo(x1,y1 + dy*.71,x2,y2 - dy*.71,x2,y2);
      ctx.strokeStyle = '#091119cb';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = gradient;
      ctx.lineWidth = 1.6;
      ctx.setLineDash(frame.current.write ? [] : [5,4]);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const [x,y,color] of [[x1,y1,'#64f1da'],[x2,y2,'#ffac72']]) {
        ctx.beginPath();
        ctx.arc(x,y,Math.min(4.2,height/H*.31),0,2*Math.PI);
        ctx.fillStyle = '#101a24';
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.7;
        ctx.stroke();
      }
      if (width > 505 && Math.abs(dy) > 56 && ctx.roundRect) {
        const subscript = addr => {
          const i = (addr - map.pages[0]) / 4 % 16384;
          return '[' + Math.floor(i / 128) + '][' + (i % 128) + ']';
        };
        const left = 'A' + subscript(from.addr), right = 'B' + subscript(to.addr);
        ctx.font = '600 12px Consolas, monospace';
        ctx.textBaseline = 'middle';
        const aWidth = ctx.measureText(left).width, bWidth = ctx.measureText(right).width;
        const labelWidth = aWidth + bWidth + 50;
        const x = clamp((x1 + x2 - labelWidth) / 2, 2, width - labelWidth - 2);
        const y = (y1 + y2) / 2;
        ctx.beginPath();
        ctx.roundRect(x,y - 13,labelWidth,26,7);
        ctx.fillStyle = '#0b121bf7';
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#435465';
        ctx.stroke();
        ctx.fillStyle = '#66ead5';
        ctx.fillText(left,x+10,y+1);
        ctx.fillStyle = '#ffab6d';
        ctx.fillText(right,x+40+aWidth,y+1);
        const at = x+25+aWidth;
        ctx.strokeStyle = '#c3d0de';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(at-6,y); ctx.lineTo(at+6,y);
        ctx.moveTo(at+2,y-4); ctx.lineTo(at+6,y); ctx.lineTo(at+2,y+4);
        ctx.stroke();
      }
      ctx.restore();
    }
    overlay(frame, map, hover, connect) {
      const { current, view, pin } = frame;
      const ctx = this.marks.getContext('2d'), ratio = this.ratio;
      const width = this.marks.width, height = this.marks.height;
      const w = width / W, h = height / H;
      ctx.clearRect(0, 0, width, height);
      if (connect) this.link(ctx,frame,map,width/ratio,height/ratio);
      const box = (cell, color, weight) => {
        if (cell < 0 || cell >= N) return;
        const x = cell % W * w, y = (cell >> 6) * h;
        const lw = Math.min(weight * ratio, Math.min(w, h) / 3);
        ctx.lineWidth = lw;
        ctx.strokeStyle = color;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x + lw / 2, y + lw / 2, w - lw, h - lw, 2 * ratio);
        else ctx.rect(x + lw / 2, y + lw / 2, w - lw, h - lw);
        ctx.stroke();
      };
      if (current) {
        const cell = cellFor(current.addr, view, map);
        const atEnd = cellFor(current.addr + current.size - 1, view, map);
        if (cell >= 0 || atEnd >= 0) {
          const start = Math.max(0, cell);
          const end = atEnd >= start ? atEnd : N - 1;
          ctx.shadowColor = current.write ? '#ff9953' : '#53ffdb';
          ctx.shadowBlur = 6 * ratio;
          for (let i = start; i <= Math.min(start + 255, end); i++) box(i, '#f7fffe', 1.65);
          ctx.shadowBlur = 0;
        }
      }
      if (pin) {
        const cell = cellFor(pin.addr, view, map);
        box(cell, '#fff', 2.2);
        if (cell >= 0) {
          ctx.fillStyle = '#fff';
          ctx.beginPath();
          ctx.arc((cell % W + .5) * w, ((cell >> 6) + .5) * h, Math.min(w, h) * .16, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      if (hover >= 0) {
        ctx.fillStyle = '#bde7ff0d';
        ctx.fillRect(0, (hover >> 6) * h, width, h);
        ctx.fillRect(hover % W * w, 0, w, height);
        box(hover, '#fff', 1.5);
      }
    }
    graph(index) {
      const { timeline, buckets, bands } = index;
      const ctx = this.timeline.getContext('2d');
      const width = this.timeline.width, height = this.timeline.height;
      ctx.clearRect(0, 0, width, height);
      const tmp = document.createElement('canvas');
      tmp.width = buckets;
      tmp.height = bands;
      const aux = tmp.getContext('2d');
      const image = aux.createImageData(buckets, bands);
      for (let i = 0; i < buckets * bands; ++i) {
        const r = timeline[i * 2], w = timeline[i * 2 + 1];
        if (!r && !w) continue;
        const k = i * 4, col = r && w ? both : r ? read : write;
        image.data[k] = col[0];
        image.data[k + 1] = col[1];
        image.data[k + 2] = col[2];
        image.data[k + 3] = Math.min(250, 105 + 45 * Math.log2(Math.max(1, (r + w) * 32768 / index.n)));
      }
      aux.putImageData(image, 0, 0);
      ctx.fillStyle = '#101620';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#26313d';
      for (let i = 1; i < 32; ++i) ctx.fillRect(Math.round(i / 32 * width), 0, 1, height);
      for (let j = 1; j < 4; ++j) ctx.fillRect(0, Math.round(j / 4 * height), width, 1);
      // Retain single-row traces when the timeline is shorter than the raster.
      ctx.imageSmoothingEnabled = height < bands || width < buckets;
      ctx.drawImage(tmp, 0, 0, width, height);
    }
  }
  return { Renderer, W, H, N, cellFor, addressFor, compactOffset, toAddress };
})();
