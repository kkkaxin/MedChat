/**
 * 影像处理核心（纯 TypeScript，运行于渲染进程）
 * 覆盖 CT 看片与相册处理所需：灰度、窗宽窗位、亮度/对比度/Gamma、
 * 直方图均衡、CLAHE、高斯/中值降噪、锐化、Sobel、反相、Jet/Hot/Bone 伪彩、
 * 旋转/翻转/裁剪/缩放、直方图与统计。
 */

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface EnhanceState {
  gray: boolean;
  invert: boolean;
  winLevelEnabled: boolean;
  windowWidth: number; // HU/灰阶宽度（8bit 显示域 1..4096）
  windowLevel: number; // 窗位
  brightness: number; // -100..100
  contrast: number; // -100..100
  gamma: number; // 0.1..3.0（1 为不变）
  equalize: boolean;
  clahe: boolean;
  claheClip: number; // 默认 2.0
  claheTiles: number; // 默认 8
  sharpen: number; // 0..100
  gaussian: boolean;
  median: boolean;
  sobel: boolean;
  pseudo: 'none' | 'jet' | 'hot' | 'bone';
}

export function defaultEnhanceState(): EnhanceState {
  return {
    gray: false,
    invert: false,
    winLevelEnabled: false,
    windowWidth: 256,
    windowLevel: 128,
    brightness: 0,
    contrast: 0,
    gamma: 1,
    equalize: false,
    clahe: false,
    claheClip: 2,
    claheTiles: 8,
    sharpen: 0,
    gaussian: false,
    median: false,
    sobel: false,
    pseudo: 'none',
  };
}

export function cloneImage(img: RgbaImage): RgbaImage {
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

export function luminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

// ---------------------------------------------------------------------------
// LUT
// ---------------------------------------------------------------------------
function buildToneLut(st: EnhanceState): Uint8Array {
  const lut = new Uint8Array(256);
  const c = 1 + st.contrast / 100;
  const g = Math.max(0.1, st.gamma);
  for (let i = 0; i < 256; i += 1) {
    let v = i;
    v = (v - 128) * c + 128;
    v += st.brightness * 1.2;
    v = clamp255(v);
    if (g !== 1) v = 255 * Math.pow(v / 255, 1 / g);
    lut[i] = clamp255(Math.round(v));
  }
  return lut;
}

function jetColor(t: number): [number, number, number] {
  // 与经典 Jet 色表一致：低值深蓝 → 青 → 绿 → 黄 → 高值深红
  const r = clamp255(Math.round(255 * (1.5 - Math.abs(4 * t - 3))));
  const g = clamp255(Math.round(255 * (1.5 - Math.abs(4 * t - 2))));
  const b = clamp255(Math.round(255 * (1.5 - Math.abs(4 * t - 1))));
  return [r, g, b];
}

function hotColor(t: number): [number, number, number] {
  // 黑 → 红 → 黄 → 白
  const r = clamp255(Math.round(255 * Math.min(1, t * 3)));
  const g = clamp255(Math.round(255 * Math.min(1, Math.max(0, t * 3 - 1))));
  const b = clamp255(Math.round(255 * Math.min(1, Math.max(0, t * 3 - 2))));
  return [r, g, b];
}

function boneColor(t: number): [number, number, number] {
  // 黑 → 蓝灰 → 骨白
  const r = clamp255(Math.round(255 * (t + 0.08 * Math.sin(t * Math.PI * 2)) * 0.95 + 10 * (1 - t) * t));
  const g = clamp255(Math.round(255 * (t + 0.05 * Math.sin(t * Math.PI * 2))));
  const b = clamp255(Math.round(255 * (0.85 * t + 0.15)));
  return [r, g, b];
}

const LUTS: Record<string, Uint8Array> = {};
function pseudoLut(kind: 'jet' | 'hot' | 'bone'): Uint8Array {
  if (LUTS[kind]) return LUTS[kind];
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i += 1) {
    const t = i / 255;
    const [r, g, b] = kind === 'jet' ? jetColor(t) : kind === 'hot' ? hotColor(t) : boneColor(t);
    lut[i * 3] = r;
    lut[i * 3 + 1] = g;
    lut[i * 3 + 2] = b;
  }
  LUTS[kind] = lut;
  return lut;
}

// ---------------------------------------------------------------------------
// 直方图 / 均衡 / CLAHE
// ---------------------------------------------------------------------------
export function luminanceHistogram(img: RgbaImage): Uint32Array {
  const hist = new Uint32Array(256);
  const { data } = img;
  for (let i = 0; i < data.length; i += 4) {
    hist[luminance(data[i], data[i + 1], data[i + 2]) | 0]++;
  }
  return hist;
}

function equalizeLut(hist: Uint32Array, total: number): Uint8Array {
  const lut = new Uint8Array(256);
  let acc = 0;
  let first = -1;
  for (let i = 0; i < 256; i += 1) {
    acc += hist[i];
    lut[i] = clamp255(Math.round((acc / total) * 255));
    if (first < 0 && acc > 0) first = i;
  }
  // 让最小非零值映射到 0 附近，避免整体发灰
  const offset = lut[first];
  if (offset > 0) {
    for (let i = 0; i < 256; i += 1) lut[i] = clamp255(lut[i] - offset);
  }
  return lut;
}

/** CLAHE：分块直方图裁剪 + 双线性插值（与 OpenCV createCLAHE(clipLimit, tileGridSize) 行为接近） */
export function claheLutMap(lum: Uint8Array, w: number, h: number, tiles: number, clipLimit: number): Uint8Array {
  const tx = Math.max(1, Math.min(tiles, w));
  const ty = Math.max(1, Math.min(tiles, h));
  const tileW = Math.ceil(w / tx);
  const tileH = Math.ceil(h / ty);
  const luts: Uint8Array[] = [];
  for (let by = 0; by < ty; by += 1) {
    for (let bx = 0; bx < tx; bx += 1) {
      const hist = new Uint32Array(256);
      let count = 0;
      const x0 = bx * tileW;
      const y0 = by * tileH;
      const x1 = Math.min(w, x0 + tileW);
      const y1 = Math.min(h, y0 + tileH);
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          hist[lum[y * w + x]]++;
          count++;
        }
      }
      // 裁剪并均匀重分配超出部分
      const limit = Math.max(1, Math.floor((clipLimit * count) / 256));
      let excess = 0;
      for (let i = 0; i < 256; i += 1) {
        if (hist[i] > limit) {
          excess += hist[i] - limit;
          hist[i] = limit;
        }
      }
      if (excess > 0) {
        const share = Math.floor(excess / 256);
        const rem = excess - share * 256;
        for (let i = 0; i < 256; i += 1) hist[i] += share + (i < rem ? 1 : 0);
      }
      const lut = new Uint8Array(256);
      let acc = 0;
      for (let i = 0; i < 256; i += 1) {
        acc += hist[i];
        lut[i] = clamp255(Math.round((acc / Math.max(1, count)) * 255));
      }
      luts.push(lut);
    }
  }
  if (countTilesEmpty(luts)) return lum; // 极端情况

  const out = new Uint8Array(w * h);
  const tileIndex = (bx: number, by: number): Uint8Array => luts[by * tx + bx];
  for (let y = 0; y < h; y += 1) {
    // 当前位置在“Tile 网格坐标”中的位置（以块中心为整数点）
    const gy = (y + 0.5) / tileH - 0.5;
    const by0 = Math.max(0, Math.min(ty - 1, Math.floor(gy)));
    const by1 = Math.max(0, Math.min(ty - 1, by0 + 1));
    const fy = Math.max(0, Math.min(1, gy - by0));
    for (let x = 0; x < w; x += 1) {
      const gx = (x + 0.5) / tileW - 0.5;
      const bx0 = Math.max(0, Math.min(tx - 1, Math.floor(gx)));
      const bx1 = Math.max(0, Math.min(tx - 1, bx0 + 1));
      const fx = Math.max(0, Math.min(1, gx - bx0));
      const v = lum[y * w + x];
      const l00 = tileIndex(bx0, by0)[v];
      const l10 = tileIndex(bx1, by0)[v];
      const l01 = tileIndex(bx0, by1)[v];
      const l11 = tileIndex(bx1, by1)[v];
      const top = l00 * (1 - fx) + l10 * fx;
      const bottom = l01 * (1 - fx) + l11 * fx;
      out[y * w + x] = Math.round(top * (1 - fy) + bottom * fy);
    }
  }
  return out;
}

function countTilesEmpty(luts: Uint8Array[]): boolean {
  return luts.length === 0;
}

// ---------------------------------------------------------------------------
// 邻域滤波
// ---------------------------------------------------------------------------
function blur3x3(src: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  // 分离高斯：[1 2 1]/4 横向 + 纵向，等价 3x3 高斯 [1 2 1;2 4 2;1 2 1]/16
  const tmp = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const xl = Math.max(0, x - 1);
      const xr = Math.min(w - 1, x + 1);
      const i = (y * w + x) * 4;
      const il = (y * w + xl) * 4;
      const ir = (y * w + xr) * 4;
      for (let c = 0; c < 3; c += 1) tmp[i + c] = (src[il + c] + 2 * src[i + c] + src[ir + c] + 2) >> 2;
      tmp[i + 3] = src[i + 3];
    }
  }
  for (let y = 0; y < h; y += 1) {
    const yu = Math.max(0, y - 1);
    const yd = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      const iu = (yu * w + x) * 4;
      const id = (yd * w + x) * 4;
      for (let c = 0; c < 3; c += 1) out[i + c] = (tmp[iu + c] + 2 * tmp[i + c] + tmp[id + c] + 2) >> 2;
      out[i + 3] = src[i + 3];
    }
  }
  return out;
}

function median3x3(src: Uint8ClampedArray, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  const win = new Uint8Array(9);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        let k = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          const yy = Math.max(0, Math.min(h - 1, y + dy));
          for (let dx = -1; dx <= 1; dx += 1) {
            const xx = Math.max(0, Math.min(w - 1, x + dx));
            win[k++] = src[(yy * w + xx) * 4 + c];
          }
        }
        // 插入排序 9 个元素
        for (let a = 1; a < 9; a += 1) {
          const v = win[a];
          let b = a - 1;
          while (b >= 0 && win[b] > v) {
            win[b + 1] = win[b];
            b--;
          }
          win[b + 1] = v;
        }
        out[i + c] = win[4];
      }
      out[i + 3] = src[i + 3];
    }
  }
  return out;
}

function sharpenUnsharp(src: RgbaImage, amount: number): RgbaImage {
  const { width: w, height: h, data } = src;
  const blurred = blur3x3(data, w, h);
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    for (let c = 0; c < 3; c += 1) {
      out[i + c] = clamp255(data[i + c] + amount * (data[i + c] - blurred[i + c]));
    }
    out[i + 3] = data[i + 3];
  }
  return { width: w, height: h, data: out };
}

function sobelEdge(src: RgbaImage): RgbaImage {
  const { width: w, height: h, data } = src;
  const lum = new Float32Array(w * h);
  for (let p = 0; p < w * h; p += 1) lum[p] = luminance(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]);
  const out = new Uint8ClampedArray(data.length);
  const at = (x: number, y: number): number => lum[Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x))];
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const gx =
        -at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1) + at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1);
      const gy =
        -at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1) + at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1);
      const mag = clamp255(Math.hypot(gx, gy));
      const i = (y * w + x) * 4;
      out[i] = mag;
      out[i + 1] = mag;
      out[i + 2] = mag;
      out[i + 3] = data[i + 3];
    }
  }
  return { width: w, height: h, data: out };
}

// ---------------------------------------------------------------------------
// 增强管线（顺序与旧影像工作台一致）
// 灰度 → 窗宽窗位 → 亮度/对比度/Gamma → 均衡/CLAHE → 高斯/中值 → 锐化 → Sobel → 反相 → 伪彩
// ---------------------------------------------------------------------------
export function applyEnhancements(src: RgbaImage, st: EnhanceState): RgbaImage {
  const w = src.width;
  const h = src.height;
  let out: RgbaImage = cloneImage(src);
  let grayLike = false;

  if (st.gray) {
    const d = out.data;
    for (let i = 0; i < d.length; i += 4) {
      const v = Math.round(luminance(d[i], d[i + 1], d[i + 2]));
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    grayLike = true;
  }

  if (st.winLevelEnabled) {
    const d = out.data;
    const ww = Math.max(1, st.windowWidth);
    const lo = st.windowLevel - ww / 2;
    const scale = 255 / ww;
    for (let i = 0; i < d.length; i += 4) {
      const base = grayLike ? d[i] : luminance(d[i], d[i + 1], d[i + 2]);
      const v = clamp255(Math.round((base - lo) * scale));
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    grayLike = true;
  }

  if (st.brightness !== 0 || st.contrast !== 0 || st.gamma !== 1) {
    const lut = buildToneLut(st);
    const d = out.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = lut[d[i]];
      d[i + 1] = lut[d[i + 1]];
      d[i + 2] = lut[d[i + 2]];
    }
  }

  if (st.equalize || st.clahe) {
    const d = out.data;
    const n = w * h;
    const lum = new Uint8Array(n);
    for (let p = 0; p < n; p += 1) {
      lum[p] = Math.round(luminance(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]));
    }
    let mapped: Uint8Array = lum;
    if (st.equalize) {
      const hist = new Uint32Array(256);
      for (let p = 0; p < n; p += 1) hist[lum[p]]++;
      const lut = equalizeLut(hist, n);
      const tmp = new Uint8Array(n);
      for (let p = 0; p < n; p += 1) tmp[p] = lut[lum[p]];
      mapped = tmp;
    }
    if (st.clahe) {
      mapped = claheLutMap(mapped, w, h, st.claheTiles, st.claheClip);
    }
    for (let p = 0; p < n; p += 1) {
      const i = p * 4;
      if (grayLike) {
        d[i] = d[i + 1] = d[i + 2] = mapped[p];
      } else {
        const oldL = lum[p];
        const newL = mapped[p];
        const k = oldL > 2 ? newL / oldL : 0;
        d[i] = clamp255(Math.round(d[i] * k));
        d[i + 1] = clamp255(Math.round(d[i + 1] * k));
        d[i + 2] = clamp255(Math.round(d[i + 2] * k));
      }
    }
  }

  if (st.gaussian) out = { width: w, height: h, data: blur3x3(out.data, w, h) };
  if (st.median) out = { width: w, height: h, data: median3x3(out.data, w, h) };
  if (st.sharpen > 0) out = sharpenUnsharp(out, (st.sharpen / 100) * 1.8);
  if (st.sobel) {
    out = sobelEdge(out);
    grayLike = true;
  }
  if (st.invert) {
    const d = out.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = 255 - d[i];
      d[i + 1] = 255 - d[i + 1];
      d[i + 2] = 255 - d[i + 2];
    }
  }
  if (st.pseudo !== 'none') {
    const lut = pseudoLut(st.pseudo);
    const d = out.data;
    for (let i = 0; i < d.length; i += 4) {
      const l = Math.round(luminance(d[i], d[i + 1], d[i + 2]));
      d[i] = lut[l * 3];
      d[i + 1] = lut[l * 3 + 1];
      d[i + 2] = lut[l * 3 + 2];
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 几何变换（作用于“底图”，增强状态独立在外层实时叠加）
// ---------------------------------------------------------------------------
export function rotate90(img: RgbaImage, clockwise: boolean): RgbaImage {
  const { width: w, height: h, data } = img;
  const out = new Uint8ClampedArray(data.length);
  const nw = h;
  const nh = w;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const nx = clockwise ? h - 1 - y : y;
      const ny = clockwise ? x : w - 1 - x;
      const src = (y * w + x) * 4;
      const dst = (ny * nw + nx) * 4;
      out[dst] = data[src];
      out[dst + 1] = data[src + 1];
      out[dst + 2] = data[src + 2];
      out[dst + 3] = data[src + 3];
    }
  }
  return { width: nw, height: nh, data: out };
}

export function rotate180(img: RgbaImage): RgbaImage {
  const n = img.width * img.height;
  const out = new Uint8ClampedArray(img.data.length);
  for (let p = 0; p < n; p += 1) {
    const src = p * 4;
    const dst = (n - 1 - p) * 4;
    out[dst] = img.data[src];
    out[dst + 1] = img.data[src + 1];
    out[dst + 2] = img.data[src + 2];
    out[dst + 3] = img.data[src + 3];
  }
  return { width: img.width, height: img.height, data: out };
}

export function flipImage(img: RgbaImage, horizontal: boolean): RgbaImage {
  const { width: w, height: h, data } = img;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const sx = horizontal ? w - 1 - x : x;
      const sy = horizontal ? y : h - 1 - y;
      const src = (sy * w + sx) * 4;
      const dst = (y * w + x) * 4;
      out[dst] = data[src];
      out[dst + 1] = data[src + 1];
      out[dst + 2] = data[src + 2];
      out[dst + 3] = data[src + 3];
    }
  }
  return { width: w, height: h, data: out };
}

export function cropImage(img: RgbaImage, x: number, y: number, w: number, h: number): RgbaImage {
  const x0 = Math.max(0, Math.min(img.width - 1, Math.round(x)));
  const y0 = Math.max(0, Math.min(img.height - 1, Math.round(y)));
  const x1 = Math.max(x0 + 1, Math.min(img.width, Math.round(x + w)));
  const y1 = Math.max(y0 + 1, Math.min(img.height, Math.round(y + h)));
  const nw = x1 - x0;
  const nh = y1 - y0;
  const out = new Uint8ClampedArray(nw * nh * 4);
  for (let yy = 0; yy < nh; yy += 1) {
    const src = ((y0 + yy) * img.width + x0) * 4;
    out.set(img.data.subarray(src, src + nw * 4), yy * nw * 4);
  }
  return { width: nw, height: nh, data: out };
}

export function scaleImage(img: RgbaImage, factor: number): RgbaImage {
  const nw = Math.max(1, Math.round(img.width * factor));
  const nh = Math.max(1, Math.round(img.height * factor));
  const out = new Uint8ClampedArray(nw * nh * 4);
  const { width: w, height: h, data } = img;
  for (let y = 0; y < nh; y += 1) {
    const sy = Math.min(h - 1, Math.floor((y + 0.5) / factor));
    for (let x = 0; x < nw; x += 1) {
      const sx = Math.min(w - 1, Math.floor((x + 0.5) / factor));
      const src = (sy * w + sx) * 4;
      const dst = (y * nw + x) * 4;
      out[dst] = data[src];
      out[dst + 1] = data[src + 1];
      out[dst + 2] = data[src + 2];
      out[dst + 3] = data[src + 3];
    }
  }
  return { width: nw, height: nh, data: out };
}

// ---------------------------------------------------------------------------
// 统计
// ---------------------------------------------------------------------------
export interface Stats {
  mean: number;
  stdDev: number;
  min: number;
  max: number;
  count: number;
}

export function computeStats(img: RgbaImage, rect?: { x: number; y: number; w: number; h: number }): Stats {
  const x0 = Math.max(0, Math.floor(rect ? rect.x : 0));
  const y0 = Math.max(0, Math.floor(rect ? rect.y : 0));
  const x1 = Math.min(img.width, Math.ceil(rect ? rect.x + rect.w : img.width));
  const y1 = Math.min(img.height, Math.ceil(rect ? rect.y + rect.h : img.height));
  let sum = 0;
  let sumSq = 0;
  let min = 255;
  let max = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * img.width + x) * 4;
      const v = luminance(img.data[i], img.data[i + 1], img.data[i + 2]);
      sum += v;
      sumSq += v * v;
      if (v < min) min = v;
      if (v > max) max = v;
      count += 1;
    }
  }
  if (count === 0) return { mean: 0, stdDev: 0, min: 0, max: 0, count: 0 };
  const mean = sum / count;
  return { mean, stdDev: Math.sqrt(Math.max(0, sumSq / count - mean * mean)), min, max, count };
}

export const WINDOW_PRESETS: Array<{ name: string; width: number; level: number; hint: string }> = [
  { name: '肺窗', width: 1500, level: -600, hint: '1500 / -600' },
  { name: '软组织窗', width: 400, level: 40, hint: '400 / 40' },
  { name: '骨窗', width: 2000, level: 300, hint: '2000 / 300' },
  { name: '脑窗', width: 80, level: 40, hint: '80 / 40' },
  { name: '默认', width: 256, level: 128, hint: '256 / 128' },
];
