import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Check,
  Contrast,
  Copy,
  Crop,
  Download,
  FileImage,
  FlipHorizontal2,
  FlipVertical2,
  FolderOpen,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Move,
  Palette,
  RotateCcw,
  RotateCw,
  Ruler,
  Save,
  ScanText,
  SlidersHorizontal,
  SquareDashed,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '../api';
import type { ImageFile, OcrResult } from '../../../shared/types';
import {
  WINDOW_PRESETS,
  computeStats,
  cropImage,
  defaultEnhanceState,
  flipImage,
  luminance,
  luminanceHistogram,
  rotate180,
  rotate90,
  scaleImage,
  type EnhanceState,
  type RgbaImage,
} from '../lib/imageproc';

type Toast = (level: 'success' | 'error' | 'info', text: string) => void;
type Tool = 'pan' | 'window' | 'roi' | 'measure';
type RightTab = 'view' | 'album' | 'ocr';

const MAX_SIDE = 1400;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function toCanvas(img: RgbaImage): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  c.getContext('2d')!.putImageData(new ImageData(img.data as unknown as Uint8ClampedArray<ArrayBuffer>, img.width, img.height), 0, 0);
  return c;
}

async function decodeImage(path: string): Promise<{ img: RgbaImage; origW: number; origH: number }> {
  const res = await fetch(api.image.urlFor(path));
  if (!res.ok) throw new Error(`读取失败 (${res.status})`);
  const blob = await res.blob();
  const bmp = await createImageBitmap(blob);
  const origW = bmp.width;
  const origH = bmp.height;
  const scale = Math.min(1, MAX_SIDE / Math.max(origW, origH));
  const w = Math.max(1, Math.round(origW * scale));
  const h = Math.max(1, Math.round(origH * scale));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const id = ctx.getImageData(0, 0, w, h);
  return { img: { width: w, height: h, data: id.data }, origW, origH };
}

/** 批量导出等独立场景：在临时 Worker 中做增强，不阻塞界面 */
function enhanceOffThread(img: RgbaImage, params: EnhanceState): Promise<RgbaImage> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../lib/imageproc.worker.ts', import.meta.url), { type: 'module' });
    const copy = new Uint8ClampedArray(img.data);
    worker.onmessage = (e: MessageEvent<{ width: number; height: number; data: ArrayBuffer }>) => {
      worker.terminate();
      resolve({ width: e.data.width, height: e.data.height, data: new Uint8ClampedArray(e.data.data) });
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message));
    };
    worker.postMessage({ id: 1, width: img.width, height: img.height, data: copy.buffer, enh: params }, [copy.buffer]);
  });
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 回退到 execCommand */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 小组件
// ---------------------------------------------------------------------------

function Section({ title, icon, children, extra }: { title: string; icon?: ReactNode; children: ReactNode; extra?: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-panel2/50 p-3">
      <div className="mb-2.5 flex items-center gap-1.5">
        {icon}
        <span className="text-[12px] font-bold tracking-wide text-ink">{title}</span>
        {extra && <span className="ml-auto">{extra}</span>}
      </div>
      {children}
    </section>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  suffix = '',
  disabled = false,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  return (
    <label className={`block ${disabled ? 'opacity-45' : ''}`}>
      <div className="mb-1 flex items-center justify-between text-[11.5px]">
        <span className="text-ink2">{label}</span>
        <span className="font-mono text-[11px] text-brand">
          {Number.isInteger(step) ? Math.round(value) : value.toFixed(2)}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        className="slider w-full"
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

function Chip({
  active,
  onClick,
  children,
  title,
  disabled = false,
}: {
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex h-7.5 items-center justify-center gap-1 rounded-lg border px-2.5 text-[11.5px] font-medium transition disabled:opacity-40 ${
        active
          ? 'border-brand/50 bg-brandsoft text-brand shadow-sm'
          : 'border-line bg-panel text-ink2 hover:border-brand/30 hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}

function Histogram({ img }: { img: RgbaImage }) {
  const hist = useMemo(() => luminanceHistogram(img), [img]);
  const max = useMemo(() => Math.max(1, ...Array.from(hist)), [hist]);
  return (
    <div className="mt-1 h-14 w-full overflow-hidden rounded-lg border border-line bg-panel">
      <svg viewBox="0 0 256 56" preserveAspectRatio="none" className="h-full w-full">
        {Array.from(hist).map((v, i) =>
          v > 0 ? <rect key={i} x={i} y={56 - (v / max) * 54} width={1.02} height={(v / max) * 54} fill="currentColor" className="text-brand/70" /> : null,
        )}
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 主组件
// ---------------------------------------------------------------------------

interface Props {
  onBack: () => void;
  toast: Toast;
}

export function ImageWorkbench({ onBack, toast }: Props) {
  const [files, setFiles] = useState<ImageFile[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [base, setBase] = useState<RgbaImage | null>(null);
  const [origSize, setOrigSize] = useState<{ w: number; h: number } | null>(null);
  const [undoStack, setUndoStack] = useState<RgbaImage[]>([]);
  const [enh, setEnh] = useState<EnhanceState>(() => defaultEnhanceState());
  const [tool, setTool] = useState<Tool>('pan');
  const [tab, setTab] = useState<RightTab>('view');
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [loading, setLoading] = useState(false);
  const [computing, setComputing] = useState(false);
  const [roi, setRoi] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [measure, setMeasure] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number; r: number; g: number; b: number } | null>(null);
  const [ocr, setOcr] = useState<{ result: OcrResult | null; busy: boolean; showBoxes: boolean }>({ result: null, busy: false, showBoxes: true });
  const [saving, setSaving] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [, setTick] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<
    | { mode: 'pan'; sx: number; sy: number; ox: number; oy: number }
    | { mode: 'window'; sx: number; sy: number; sw: number; sl: number }
    | { mode: 'roi'; sx: number; sy: number }
    | { mode: 'measure'; sx: number; sy: number }
    | null
  >(null);
  const loadSeq = useRef(0);
  const zoomRef = useRef(zoom);
  const offsetRef = useRef(offset);
  const enhRef = useRef(enh);
  zoomRef.current = zoom;
  offsetRef.current = offset;
  enhRef.current = enh;

  // 增强计算在 Worker 中异步执行；连续拖动滑块时只采纳最后一次请求的结果
  const [processed, setProcessed] = useState<RgbaImage | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const enhanceSeq = useRef(0);

  useEffect(() => {
    const worker = new Worker(new URL('../lib/imageproc.worker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;
    worker.onmessage = (e: MessageEvent<{ id: number; width: number; height: number; data: ArrayBuffer }>) => {
      if (e.data.id !== enhanceSeq.current) return;
      setProcessed({ width: e.data.width, height: e.data.height, data: new Uint8ClampedArray(e.data.data) });
      setComputing(false);
    };
    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const worker = workerRef.current;
    if (!worker) return;
    if (!base) {
      enhanceSeq.current += 1;
      setProcessed(null);
      setComputing(false);
      return;
    }
    const id = ++enhanceSeq.current;
    setComputing(true);
    const copy = new Uint8ClampedArray(base.data);
    worker.postMessage({ id, width: base.width, height: base.height, data: copy.buffer, enh }, [copy.buffer]);
  }, [base, enh]);

  const offscreen = useMemo(() => (processed ? toCanvas(processed) : null), [processed]);
  const stats = useMemo(() => {
    if (!processed) return null;
    if (roi && roi.w >= 1 && roi.h >= 1) return computeStats(processed, roi);
    return computeStats(processed);
  }, [processed, roi]);

  const activeFile = files.find((f) => f.path === activePath) ?? null;

  // -------------------------------------------------------------------------
  // 文件加载
  // -------------------------------------------------------------------------
  const openFile = useCallback(
    async (path: string) => {
      const seq = ++loadSeq.current;
      setActivePath(path);
      setLoading(true);
      try {
        const { img, origW, origH } = await decodeImage(path);
        if (seq !== loadSeq.current) return;
        setBase(img);
        setOrigSize({ w: origW, h: origH });
        setUndoStack([]);
        setRoi(null);
        setMeasure(null);
        setOcr({ result: null, busy: false, showBoxes: true });
      } catch (e) {
        if (seq === loadSeq.current) toast('error', `打开图片失败：${(e as Error).message}`);
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [toast],
  );

  async function pickImages(): Promise<void> {
    const list = await api.image.chooseImages();
    if (!list.length) return;
    setFiles(list);
    void openFile(list[0].path);
  }

  async function pickFolder(): Promise<void> {
    const list = await api.image.chooseFolder();
    if (!list.length) return;
    setFiles(list);
    void openFile(list[0].path);
  }

  // 适配窗口
  const fitView = useCallback(() => {
    const cv = canvasRef.current;
    if (!cv || !base) return;
    const cw = cv.clientWidth || 800;
    const ch = cv.clientHeight || 600;
    const z = Math.min(cw / base.width, ch / base.height) * 0.96;
    setZoom(z);
    setOffset({ x: (cw - base.width * z) / 2, y: (ch - base.height * z) / 2 });
  }, [base]);

  useEffect(() => {
    fitView();
  }, [fitView]);

  // 容器尺寸变化时重绘
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ro = new ResizeObserver(() => setTick((t) => t + 1));
    ro.observe(cv);
    return () => ro.disconnect();
  }, []);

  // 滚轮缩放（非 passive 监听）
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!offscreen) return;
      const r = cv.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      const z = zoomRef.current;
      const o = offsetRef.current;
      const nz = clamp(z * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 0.05, 24);
      setZoom(nz);
      setOffset({ x: px - (px - o.x) * (nz / z), y: py - (py - o.y) * (nz / z) });
    };
    cv.addEventListener('wheel', onWheel, { passive: false });
    return () => cv.removeEventListener('wheel', onWheel);
  }, [offscreen]);

  // -------------------------------------------------------------------------
  // 绘制
  // -------------------------------------------------------------------------
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = cv.clientWidth;
    const ch = cv.clientHeight;
    if (cw === 0 || ch === 0) return;
    if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) {
      cv.width = Math.round(cw * dpr);
      cv.height = Math.round(ch * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    if (processed && offscreen) {
      const dw = processed.width * zoom;
      const dh = processed.height * zoom;
      ctx.imageSmoothingEnabled = zoom < 2.5;
      ctx.drawImage(offscreen, offset.x, offset.y, dw, dh);
      ctx.strokeStyle = 'rgba(148,163,184,0.35)';
      ctx.lineWidth = 1;
      ctx.strokeRect(offset.x - 0.5, offset.y - 0.5, dw + 1, dh + 1);

      // OCR 绿框叠加
      if (ocr.showBoxes && ocr.result?.ok && ocr.result.items.length > 0 && origSize) {
        const kx = processed.width / origSize.w;
        const ky = processed.height / origSize.h;
        ctx.lineWidth = 1.6;
        ctx.font = '600 11px "Segoe UI", sans-serif';
        for (const item of ocr.result.items) {
          if (!item.box || item.box.length < 4) continue;
          ctx.strokeStyle = '#22c55e';
          ctx.beginPath();
          item.box.forEach((pt, i) => {
            const x = offset.x + pt[0] * kx * zoom;
            const y = offset.y + pt[1] * ky * zoom;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.closePath();
          ctx.stroke();
          ctx.fillStyle = 'rgba(34,197,94,0.14)';
          ctx.fill();
        }
      }

      // ROI 矩形
      if (roi) {
        const x = offset.x + roi.x * zoom;
        const y = offset.y + roi.y * zoom;
        const w = roi.w * zoom;
        const h = roi.h * zoom;
        ctx.fillStyle = 'rgba(20,184,166,0.14)';
        ctx.strokeStyle = '#14b8a6';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 4]);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
        ctx.setLineDash([]);
        if (roi.w > 6 && roi.h > 6) {
          ctx.font = '600 11px "Segoe UI", sans-serif';
          const label = `${Math.round(roi.w)} × ${Math.round(roi.h)}`;
          const tw = ctx.measureText(label).width + 10;
          ctx.fillStyle = 'rgba(13,148,136,0.92)';
          ctx.fillRect(x, Math.max(0, y - 18), tw, 17);
          ctx.fillStyle = '#fff';
          ctx.fillText(label, x + 5, Math.max(12, y - 5));
        }
      }

      // 测距线
      if (measure) {
        const x1 = offset.x + measure.x1 * zoom;
        const y1 = offset.y + measure.y1 * zoom;
        const x2 = offset.x + measure.x2 * zoom;
        const y2 = offset.y + measure.y2 * zoom;
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.fillStyle = '#fbbf24';
        for (const [px, py] of [
          [x1, y1],
          [x2, y2],
        ]) {
          ctx.beginPath();
          ctx.arc(px, py, 3, 0, Math.PI * 2);
          ctx.fill();
        }
        const dx = measure.x2 - measure.x1;
        const dy = measure.y2 - measure.y1;
        const dist = Math.hypot(dx, dy);
        const label = `${dist.toFixed(1)} px`;
        ctx.font = '600 11.5px "Segoe UI", sans-serif';
        const tw = ctx.measureText(label).width + 10;
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        ctx.fillStyle = 'rgba(180,83,9,0.92)';
        ctx.fillRect(mx + 8, my - 20, tw, 18);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, mx + 13, my - 7);
      }
    }
  });

  // -------------------------------------------------------------------------
  // 坐标换算与指针事件
  // -------------------------------------------------------------------------
  function canvasPoint(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function imagePoint(p: { x: number; y: number }): { x: number; y: number } {
    return { x: (p.x - offset.x) / zoom, y: (p.y - offset.y) / zoom };
  }

  function updateCursor(ip: { x: number; y: number }): void {
    if (!processed) return;
    const ix = Math.floor(ip.x);
    const iy = Math.floor(ip.y);
    if (ix < 0 || iy < 0 || ix >= processed.width || iy >= processed.height) {
      setCursor(null);
      return;
    }
    const i = (iy * processed.width + ix) * 4;
    const d = processed.data;
    setCursor({ x: ix, y: iy, r: d[i], g: d[i + 1], b: d[i + 2] });
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>): void {
    if (!processed || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = canvasPoint(e);
    const ip = imagePoint(p);
    if (tool === 'pan') {
      dragRef.current = { mode: 'pan', sx: p.x, sy: p.y, ox: offset.x, oy: offset.y };
    } else if (tool === 'window') {
      dragRef.current = { mode: 'window', sx: p.x, sy: p.y, sw: enh.windowWidth, sl: enh.windowLevel };
      setEnh((s) => ({ ...s, winLevelEnabled: true }));
      setTab('view');
    } else if (tool === 'roi') {
      const sx = clamp(ip.x, 0, processed.width);
      const sy = clamp(ip.y, 0, processed.height);
      dragRef.current = { mode: 'roi', sx, sy };
      setRoi({ x: sx, y: sy, w: 0, h: 0 });
      setTab('album');
    } else {
      const sx = clamp(ip.x, 0, processed.width);
      const sy = clamp(ip.y, 0, processed.height);
      dragRef.current = { mode: 'measure', sx, sy };
      setMeasure({ x1: sx, y1: sy, x2: sx, y2: sy });
    }
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>): void {
    const p = canvasPoint(e);
    const ip = imagePoint(p);
    updateCursor(ip);
    const d = dragRef.current;
    if (!d || !processed) return;
    if (d.mode === 'pan') {
      setOffset({ x: d.ox + (p.x - d.sx), y: d.oy + (p.y - d.sy) });
    } else if (d.mode === 'window') {
      const dx = p.x - d.sx;
      const dy = p.y - d.sy;
      setEnh((s) => ({
        ...s,
        winLevelEnabled: true,
        windowWidth: clamp(d.sw + dx * (1 + d.sw / 320), 1, 4096),
        windowLevel: clamp(d.sl + dy * (1 + d.sw / 640), -2048, 4095),
      }));
    } else if (d.mode === 'roi') {
      const x0 = clamp(Math.min(d.sx, ip.x), 0, processed.width);
      const y0 = clamp(Math.min(d.sy, ip.y), 0, processed.height);
      const x1 = clamp(Math.max(d.sx, ip.x), 0, processed.width);
      const y1 = clamp(Math.max(d.sy, ip.y), 0, processed.height);
      setRoi({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    } else {
      setMeasure({
        x1: d.sx,
        y1: d.sy,
        x2: clamp(ip.x, 0, processed.width),
        y2: clamp(ip.y, 0, processed.height),
      });
    }
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>): void {
    if (dragRef.current) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* 已释放 */
      }
      dragRef.current = null;
    }
  }

  // -------------------------------------------------------------------------
  // 几何处理（作用于底图，可撤销）
  // -------------------------------------------------------------------------
  function invalidateOcr(): void {
    // 几何变换后原 OCR 坐标框不再对应当前底图，清空识别结果避免错位叠加
    setOcr((s) => (s.result ? { result: null, busy: s.busy, showBoxes: s.showBoxes } : s));
  }

  function pushBase(next: RgbaImage): void {
    if (!base) return;
    setUndoStack((s) => [...s.slice(-9), base]);
    setBase(next);
    invalidateOcr();
  }

  function undo(): void {
    if (!undoStack.length) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setBase(prev);
    invalidateOcr();
  }

  function doCrop(): void {
    if (!base || !roi) return;
    if (roi.w < 2 || roi.h < 2) {
      toast('error', '请先在图像上拖拽框选一个裁剪区域');
      return;
    }
    pushBase(cropImage(base, roi.x, roi.y, roi.w, roi.h));
    setRoi(null);
    toast('info', `已裁剪为 ${Math.round(roi.w)} × ${Math.round(roi.h)}`);
  }

  async function reloadOriginal(): Promise<void> {
    if (activePath) await openFile(activePath);
  }

  // -------------------------------------------------------------------------
  // 导出
  // -------------------------------------------------------------------------
  function outputPngDataUrl(img: RgbaImage): string {
    return toCanvas(img).toDataURL('image/png');
  }

  async function saveAs(): Promise<void> {
    if (!processed || saving) return;
    setSaving(true);
    try {
      const stem = (activeFile?.name ?? 'image').replace(/\.[^.]+$/, '');
      const res = await api.image.saveAs(`${stem}_enhanced.png`, outputPngDataUrl(processed));
      if (res.saved) toast('success', `已导出：${res.path ?? ''}`);
      else if (res.error) toast('error', `导出失败：${res.error}`);
    } finally {
      setSaving(false);
    }
  }

  async function batchExport(): Promise<void> {
    if (!files.length || batchBusy) return;
    const dir = await api.image.chooseDirectory();
    if (!dir) return;
    setBatchBusy(true);
    let ok = 0;
    let fail = 0;
    const cur = enhRef.current;
    for (const f of files) {
      try {
        const { img } = await decodeImage(f.path);
        const out = await enhanceOffThread(img, cur);
        const stem = f.name.replace(/\.[^.]+$/, '');
        const res = await api.image.writeFile(`${dir}/${stem}_enhanced.png`, outputPngDataUrl(out));
        if (res.ok) ok += 1;
        else fail += 1;
      } catch {
        fail += 1;
      }
    }
    setBatchBusy(false);
    toast(fail === 0 ? 'success' : 'info', `批量导出完成：成功 ${ok} 张${fail ? `，失败 ${fail} 张` : ''}`);
  }

  // -------------------------------------------------------------------------
  // OCR
  // -------------------------------------------------------------------------
  async function runOcrNow(): Promise<void> {
    if (!activePath || ocr.busy) return;
    setOcr((s) => ({ ...s, busy: true }));
    try {
      const result = await api.ocr.run(activePath);
      setOcr((s) => ({ ...s, result, busy: false, showBoxes: true }));
      if (result.ok) {
        toast('success', `OCR 完成：识别 ${result.items.length} 处文本${result.elapsed_ms ? `（${Math.round(result.elapsed_ms)} ms）` : ''}`);
      } else {
        toast('error', result.error || 'OCR 识别失败');
      }
    } catch (e) {
      setOcr((s) => ({ ...s, busy: false }));
      toast('error', `OCR 调用失败：${(e as Error).message}`);
    }
  }

  async function copyOcrText(text: string): Promise<void> {
    const ok = await copyText(text);
    toast(ok ? 'success' : 'error', ok ? '已复制识别文本' : '复制失败');
  }

  const patchEnh = (patch: Partial<EnhanceState>): void => setEnh((s) => ({ ...s, ...patch }));

  const cursorStyle = tool === 'pan' ? (dragRef.current ? 'grabbing' : 'grab') : 'crosshair';
  const measureLen = measure ? Math.hypot(measure.x2 - measure.x1, measure.y2 - measure.y1) : 0;

  const tools: Array<{ key: Tool; icon: ReactNode; label: string; tip: string }> = [
    { key: 'pan', icon: <Move size={16} />, label: '移动', tip: '拖拽平移 · 滚轮缩放' },
    { key: 'window', icon: <Contrast size={16} />, label: '窗宽窗位', tip: '左右拖动调窗宽，上下拖动调窗位' },
    { key: 'roi', icon: <SquareDashed size={16} />, label: '选区', tip: '框选区域用于统计与裁剪' },
    { key: 'measure', icon: <Ruler size={16} />, label: '测距', tip: '拖拽测量像素距离' },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-app">
      {/* 顶部工具栏 */}
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <button
          onClick={onBack}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel2 px-3 text-[12.5px] font-semibold text-ink transition hover:border-brand/40 hover:text-brand"
        >
          <ArrowLeft size={14} /> 返回聊天
        </button>
        <span className="mx-0.5 h-5 w-px bg-line" />
        <button onClick={() => void pickImages()} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-[12.5px] font-semibold text-white transition hover:bg-brand2">
          <ImageIcon size={14} /> 打开图片
        </button>
        <button
          onClick={() => void pickFolder()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel2 px-3 text-[12.5px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand"
        >
          <FolderOpen size={14} /> 打开文件夹
        </button>
        <button
          onClick={() => void batchExport()}
          disabled={!files.length || batchBusy}
          title="按当前增强参数处理相册内所有图片并导出到指定目录"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-panel2 px-3 text-[12.5px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
        >
          {batchBusy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} 批量导出
        </button>

        <div className="ml-2 min-w-0 flex-1 truncate text-[12px] text-ink3">
          {activeFile ? (
            <>
              <span className="font-medium text-ink">{activeFile.name}</span>
              {base && (
                <span className="ml-2 font-mono">
                  {base.width}×{base.height}
                  {origSize && (origSize.w !== base.width || origSize.h !== base.height) ? `（原图 ${origSize.w}×${origSize.h}，已缩放载入）` : ''}
                </span>
              )}
            </>
          ) : (
            '打开一张图片或整个文件夹开始看片（支持 png / jpg / bmp / webp / gif）'
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button onClick={fitView} disabled={!base} title="适应窗口" className="grid h-8 w-8 place-items-center rounded-lg text-ink2 transition hover:bg-panel2 hover:text-brand disabled:opacity-40">
            <Maximize2 size={15} />
          </button>
          <button
            onClick={() => setZoom((z) => clamp(z / 1.25, 0.05, 24))}
            disabled={!base}
            title="缩小"
            className="grid h-8 w-8 place-items-center rounded-lg text-ink2 transition hover:bg-panel2 hover:text-brand disabled:opacity-40"
          >
            <ZoomOut size={15} />
          </button>
          <span className="w-12 text-center font-mono text-[11.5px] text-ink2">{Math.round(zoom * 100)}%</span>
          <button
            onClick={() => setZoom((z) => clamp(z * 1.25, 0.05, 24))}
            disabled={!base}
            title="放大"
            className="grid h-8 w-8 place-items-center rounded-lg text-ink2 transition hover:bg-panel2 hover:text-brand disabled:opacity-40"
          >
            <ZoomIn size={15} />
          </button>
          <button
            onClick={() => {
              setZoom(1);
              if (base && canvasRef.current) {
                setOffset({ x: (canvasRef.current.clientWidth - base.width) / 2, y: (canvasRef.current.clientHeight - base.height) / 2 });
              }
            }}
            disabled={!base}
            title="原始像素 1:1"
            className="inline-flex h-8 items-center rounded-lg px-2 font-mono text-[11.5px] text-ink2 transition hover:bg-panel2 hover:text-brand disabled:opacity-40"
          >
            1:1
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* 左侧相册 */}
        <aside className="flex w-48 shrink-0 flex-col border-r border-line bg-panel">
          <div className="flex items-center justify-between px-3 pt-3 pb-2 text-[11.5px] font-semibold text-ink2">
            <span>相册</span>
            <span className="font-mono text-[11px] text-ink3">{files.length} 张</span>
          </div>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2 pb-2">
            {files.length === 0 && (
              <div className="flex flex-col items-center gap-2 px-3 pt-10 text-center text-ink3">
                <FileImage size={26} strokeWidth={1.5} />
                <p className="text-[11.5px] leading-relaxed">还没有图片，点击上方「打开图片」或「打开文件夹」</p>
              </div>
            )}
            {files.map((f) => {
              const active = f.path === activePath;
              return (
                <button
                  key={f.path}
                  onClick={() => void openFile(f.path)}
                  title={f.name}
                  className={`group block w-full overflow-hidden rounded-xl border text-left transition ${
                    active ? 'border-brand/60 bg-brandsoft ring-2 ring-brand/20' : 'border-line bg-panel2 hover:border-brand/30'
                  }`}
                >
                  <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#0b1412]">
                    <img src={api.image.urlFor(f.path)} alt={f.name} draggable={false} className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]" />
                    {active && (
                      <span className="absolute top-1 right-1 grid h-4.5 w-4.5 place-items-center rounded-full bg-brand text-white">
                        <Check size={11} strokeWidth={3} />
                      </span>
                    )}
                  </div>
                  <div className="truncate px-2 py-1.5 text-[11px] font-medium text-ink2">{f.name}</div>
                </button>
              );
            })}
          </div>
        </aside>

        {/* 中央视口 */}
        <div className="relative min-w-0 flex-1 overflow-hidden bg-[#0b1412]">
          <canvas
            ref={canvasRef}
            className="h-full w-full touch-none"
            style={{ cursor: cursorStyle }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onPointerLeave={() => {
              if (!dragRef.current) setCursor(null);
            }}
          />

          {!base && !loading && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
              <span className="grid h-16 w-16 place-items-center rounded-[20px] border border-white/10 bg-white/5 text-emerald-300">
                <ScanText size={28} />
              </span>
              <div>
                <p className="text-[15px] font-semibold text-emerald-50/90">影像工作台</p>
                <p className="mt-1 text-[12px] text-emerald-100/50">CT 看片（窗宽窗位 / 伪彩 / CLAHE）· RapidOCR 文本识别 · 相册级图像处理</p>
              </div>
            </div>
          )}

          {loading && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/45 backdrop-blur-sm">
              <div className="flex items-center gap-2 rounded-full border border-white/10 bg-black/60 px-4 py-2 text-[12.5px] text-emerald-100">
                <Loader2 size={15} className="animate-spin" /> 正在载入图片…
              </div>
            </div>
          )}

          {computing && !loading && (
            <div className="pointer-events-none absolute top-3 right-3 flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-black/60 px-3 py-1 text-[11px] text-emerald-200 backdrop-blur">
              <Loader2 size={12} className="animate-spin" /> 增强计算中
            </div>
          )}

          {/* 浮动工具栏 */}
          <div className="absolute top-3 left-3 flex flex-col gap-1.5 rounded-2xl border border-white/10 bg-black/55 p-1.5 backdrop-blur">
            {tools.map((t) => (
              <button
                key={t.key}
                onClick={() => setTool(t.key)}
                title={`${t.label} · ${t.tip}`}
                className={`grid h-9 w-9 place-items-center rounded-xl transition ${
                  tool === t.key ? 'bg-brand text-white shadow' : 'text-emerald-100/70 hover:bg-white/10 hover:text-white'
                }`}
              >
                {t.icon}
              </button>
            ))}
          </div>

          {/* 当前工具提示 */}
          <div className="pointer-events-none absolute top-3 right-3 rounded-full border border-white/10 bg-black/50 px-3 py-1.5 text-[11px] text-emerald-100/80 backdrop-blur">
            {tool === 'pan' && '移动：拖拽平移 · 滚轮缩放'}
            {tool === 'window' && '窗宽窗位：左右拖动调窗宽 · 上下拖动调窗位'}
            {tool === 'roi' && '选区：在图像上拖拽框选矩形（右键/清除选区按钮可取消）'}
            {tool === 'measure' && '测距：拖拽两点测量像素距离'}
          </div>

          {/* 底部读数 */}
          <div className="pointer-events-none absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-4 rounded-full border border-white/10 bg-black/60 px-4 py-1.5 font-mono text-[11.5px] whitespace-nowrap text-emerald-100/90 backdrop-blur">
            {cursor ? (
              <>
                <span>X {cursor.x}</span>
                <span>Y {cursor.y}</span>
                <span>
                  RGB {cursor.r},{cursor.g},{cursor.b}
                </span>
                <span>L {Math.round(luminance(cursor.r, cursor.g, cursor.b))}</span>
              </>
            ) : (
              <span className="text-emerald-100/55">移动鼠标读取像素灰度</span>
            )}
            {measure && <span className="text-amber-300">距离 {measureLen.toFixed(1)} px</span>}
            {processed && (
              <span className="text-emerald-100/55">
                {processed.width}×{processed.height} · {Math.round(zoom * 100)}%
              </span>
            )}
          </div>
        </div>

        {/* 右侧面板 */}
        <aside className="flex w-[330px] shrink-0 flex-col border-l border-line bg-panel">
          <div className="grid grid-cols-3 gap-1 p-2.5 pb-2">
            {(
              [
                { key: 'view', label: '看片增强', icon: <SlidersHorizontal size={13} /> },
                { key: 'album', label: '相册处理', icon: <Palette size={13} /> },
                { key: 'ocr', label: 'OCR 识别', icon: <ScanText size={13} /> },
              ] as Array<{ key: RightTab; label: string; icon: ReactNode }>
            ).map((t) => (
              <button
                key={t.key}
                onClick={() => setTab(t.key)}
                className={`flex h-8 items-center justify-center gap-1 rounded-lg text-[12px] font-semibold transition ${
                  tab === t.key ? 'bg-brandsoft text-brand ring-1 ring-brand/30' : 'text-ink3 hover:bg-panel2 hover:text-ink'
                }`}
              >
                {t.icon}
                {t.label}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-4">
            {tab === 'view' && (
              <>
                <Section title="窗宽 / 窗位（CT 阅片）" icon={<Contrast size={13} className="text-brand" />}>
                  <div className="mb-2.5 flex flex-wrap gap-1.5">
                    {WINDOW_PRESETS.map((p) => (
                      <Chip
                        key={p.name}
                        active={enh.winLevelEnabled && Math.abs(enh.windowWidth - p.width) < 0.5 && Math.abs(enh.windowLevel - p.level) < 0.5}
                        title={`窗宽 ${p.width} / 窗位 ${p.level}（${p.hint}）`}
                        onClick={() => patchEnh({ winLevelEnabled: true, windowWidth: p.width, windowLevel: p.level })}
                      >
                        {p.name}
                      </Chip>
                    ))}
                  </div>
                  <div className="space-y-2.5">
                    <Slider
                      label="窗宽 WW"
                      value={enh.windowWidth}
                      min={1}
                      max={4096}
                      disabled={!enh.winLevelEnabled}
                      onChange={(v) => patchEnh({ windowWidth: v, winLevelEnabled: true })}
                    />
                    <Slider
                      label="窗位 WL"
                      value={enh.windowLevel}
                      min={-1024}
                      max={3071}
                      disabled={!enh.winLevelEnabled}
                      onChange={(v) => patchEnh({ windowLevel: v, winLevelEnabled: true })}
                    />
                  </div>
                  <div className="mt-2.5 flex items-center justify-between">
                    <span className="text-[11px] text-ink3">灰度值范围 0–255 映射到显示域</span>
                    <Chip active={enh.winLevelEnabled} onClick={() => patchEnh({ winLevelEnabled: !enh.winLevelEnabled })}>
                      {enh.winLevelEnabled ? '已启用' : '启用'}
                    </Chip>
                  </div>
                </Section>

                <Section title="亮度 / 对比度 / Gamma" icon={<SlidersHorizontal size={13} className="text-brand" />}>
                  <div className="space-y-2.5">
                    <Slider label="亮度" value={enh.brightness} min={-100} max={100} onChange={(v) => patchEnh({ brightness: v })} />
                    <Slider label="对比度" value={enh.contrast} min={-100} max={100} onChange={(v) => patchEnh({ contrast: v })} />
                    <Slider label="Gamma" value={enh.gamma} min={0.1} max={3} step={0.05} onChange={(v) => patchEnh({ gamma: v })} />
                  </div>
                </Section>

                <Section title="直方图与增强" icon={<Palette size={13} className="text-brand" />}>
                  <div className="flex flex-wrap gap-1.5">
                    <Chip active={enh.gray} onClick={() => patchEnh({ gray: !enh.gray })}>
                      灰度
                    </Chip>
                    <Chip active={enh.invert} onClick={() => patchEnh({ invert: !enh.invert })}>
                      反相
                    </Chip>
                    <Chip active={enh.equalize} onClick={() => patchEnh({ equalize: !enh.equalize })}>
                      直方图均衡
                    </Chip>
                    <Chip active={enh.clahe} onClick={() => patchEnh({ clahe: !enh.clahe })}>
                      CLAHE
                    </Chip>
                    <Chip active={enh.gaussian} onClick={() => patchEnh({ gaussian: !enh.gaussian })}>
                      高斯降噪
                    </Chip>
                    <Chip active={enh.median} onClick={() => patchEnh({ median: !enh.median })}>
                      中值滤波
                    </Chip>
                  </div>
                  {enh.clahe && (
                    <div className="mt-2.5 space-y-2.5 rounded-lg border border-line bg-panel p-2.5">
                      <Slider label="CLAHE 裁剪限" value={enh.claheClip} min={1} max={8} step={0.5} onChange={(v) => patchEnh({ claheClip: v })} />
                      <Slider label="分块数（tiles）" value={enh.claheTiles} min={2} max={16} onChange={(v) => patchEnh({ claheTiles: v })} />
                    </div>
                  )}
                  <div className="mt-2.5">
                    <Slider label="锐化（非锐化掩蔽）" value={enh.sharpen} min={0} max={100} onChange={(v) => patchEnh({ sharpen: v })} />
                  </div>
                  <div className="mt-2.5 flex items-center gap-2">
                    <span className="text-[11.5px] text-ink2">边缘 / 伪彩</span>
                    <Chip active={enh.sobel} onClick={() => patchEnh({ sobel: !enh.sobel })}>
                      Sobel 边缘
                    </Chip>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {(
                      [
                        { v: 'none', t: '无' },
                        { v: 'jet', t: 'Jet' },
                        { v: 'hot', t: 'Hot' },
                        { v: 'bone', t: 'Bone' },
                      ] as Array<{ v: EnhanceState['pseudo']; t: string }>
                    ).map((p) => (
                      <Chip key={p.v} active={enh.pseudo === p.v} onClick={() => patchEnh({ pseudo: p.v })} title="伪彩色表">
                        {p.t}
                      </Chip>
                    ))}
                  </div>
                </Section>

                {processed && (
                  <Section title="直方图与统计" icon={<Contrast size={13} className="text-brand" />}>
                    <Histogram img={processed} />
                    {stats && (
                      <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-[11.5px]">
                        <div className="rounded-lg bg-panel px-2.5 py-1.5">
                          <span className="text-ink3">均值</span>
                          <span className="float-right font-mono font-semibold text-ink">{stats.mean.toFixed(1)}</span>
                        </div>
                        <div className="rounded-lg bg-panel px-2.5 py-1.5">
                          <span className="text-ink3">标准差</span>
                          <span className="float-right font-mono font-semibold text-ink">{stats.stdDev.toFixed(1)}</span>
                        </div>
                        <div className="rounded-lg bg-panel px-2.5 py-1.5">
                          <span className="text-ink3">最小 / 最大</span>
                          <span className="float-right font-mono font-semibold text-ink">
                            {stats.min.toFixed(0)} / {stats.max.toFixed(0)}
                          </span>
                        </div>
                        <div className="rounded-lg bg-panel px-2.5 py-1.5">
                          <span className="text-ink3">{roi && roi.w >= 1 ? '选区内像素' : '像素数'}</span>
                          <span className="float-right font-mono font-semibold text-ink">{stats.count}</span>
                        </div>
                      </div>
                    )}
                    <p className="mt-2 text-[11px] leading-relaxed text-ink3">
                      {roi && roi.w >= 1
                        ? `统计范围：选区 (${Math.round(roi.x)}, ${Math.round(roi.y)}) ${Math.round(roi.w)}×${Math.round(roi.h)})`
                        : '未框选时为全图统计；使用「选区」工具框选可查看局部统计。'}
                    </p>
                  </Section>
                )}

                <button
                  onClick={() => setEnh(defaultEnhanceState())}
                  className="flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-line bg-panel2 text-[12.5px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand"
                >
                  <RotateCcw size={14} /> 重置全部增强参数
                </button>
              </>
            )}

            {tab === 'album' && (
              <>
                <Section title="旋转与翻转" icon={<RotateCw size={13} className="text-brand" />}>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onClick={() => base && pushBase(rotate90(base, false))}
                      disabled={!base}
                      className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel text-[12px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                    >
                      <RotateCcw size={14} /> 左旋 90°
                    </button>
                    <button
                      onClick={() => base && pushBase(rotate90(base, true))}
                      disabled={!base}
                      className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel text-[12px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                    >
                      <RotateCw size={14} /> 右旋 90°
                    </button>
                    <button
                      onClick={() => base && pushBase(rotate180(base))}
                      disabled={!base}
                      className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel text-[12px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                    >
                      <RotateCw size={14} className="rotate-90" /> 旋转 180°
                    </button>
                    <button
                      onClick={() => {
                        setRoi(null);
                        setMeasure(null);
                      }}
                      disabled={!roi && !measure}
                      className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel text-[12px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                    >
                      <X size={14} /> 清除选区/测距
                    </button>
                    <button
                      onClick={() => base && pushBase(flipImage(base, true))}
                      disabled={!base}
                      className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel text-[12px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                    >
                      <FlipHorizontal2 size={14} /> 水平翻转
                    </button>
                    <button
                      onClick={() => base && pushBase(flipImage(base, false))}
                      disabled={!base}
                      className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel text-[12px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                    >
                      <FlipVertical2 size={14} /> 垂直翻转
                    </button>
                  </div>
                </Section>

                <Section title="裁剪（框选后裁剪）" icon={<Crop size={13} className="text-brand" />}>
                  <div className="rounded-lg border border-dashed border-line bg-panel px-3 py-2 font-mono text-[11.5px] text-ink2">
                    {roi && roi.w >= 1 && roi.h >= 1
                      ? `x ${Math.round(roi.x)}  y ${Math.round(roi.y)}  w ${Math.round(roi.w)}  h ${Math.round(roi.h)}`
                      : '未框选区域'}
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-1.5">
                    <button
                      onClick={doCrop}
                      disabled={!base || !roi || roi.w < 2 || roi.h < 2}
                      className="flex h-9 items-center justify-center gap-1.5 rounded-lg bg-brand text-[12px] font-semibold text-white transition hover:bg-brand2 disabled:opacity-40"
                    >
                      <Crop size={14} /> 裁剪到选区
                    </button>
                    <button
                      onClick={() => setRoi(null)}
                      disabled={!roi}
                      className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel text-[12px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                    >
                      <SquareDashed size={14} /> 清除选区
                    </button>
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-ink3">切换左侧「选区」工具（虚线方框图标）后在图像上拖拽即可框选。</p>
                </Section>

                <Section title="缩放" icon={<ZoomIn size={13} className="text-brand" />}>
                  <div className="grid grid-cols-5 gap-1.5">
                    {[0.5, 0.75, 1.25, 1.5, 2].map((f) => (
                      <button
                        key={f}
                        onClick={() => base && pushBase(scaleImage(base, f))}
                        disabled={!base}
                        className="h-8 rounded-lg border border-line bg-panel font-mono text-[11.5px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                      >
                        {f}×
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-ink3">缩放采用最近邻采样作用于底图，可撤销；窗宽窗位等增强参数实时叠加在底图之上。</p>
                </Section>

                <Section title="撤销与重置" icon={<Undo2 size={13} className="text-brand" />}>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onClick={undo}
                      disabled={!undoStack.length}
                      className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel text-[12px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                    >
                      <Undo2 size={14} /> 撤销（{undoStack.length}）
                    </button>
                    <button
                      onClick={() => void reloadOriginal()}
                      disabled={!activePath}
                      className="flex h-9 items-center justify-center gap-1.5 rounded-lg border border-line bg-panel text-[12px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                    >
                      <RotateCcw size={14} /> 恢复原图
                    </button>
                  </div>
                </Section>

                <Section title="导出" icon={<Save size={13} className="text-brand" />}>
                  <button
                    onClick={() => void saveAs()}
                    disabled={!processed || saving}
                    className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-brand text-[13px] font-semibold text-white transition hover:bg-brand2 disabled:opacity-40"
                  >
                    {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />} 另存为 PNG（应用当前增强）
                  </button>
                  <button
                    onClick={() => void batchExport()}
                    disabled={!files.length || batchBusy}
                    className="mt-2 flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-line bg-panel2 text-[12.5px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                  >
                    {batchBusy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} 批量导出相册（{files.length} 张）
                  </button>
                  <p className="mt-2 text-[11px] leading-relaxed text-ink3">导出的 PNG 尺寸为当前底图尺寸 × 100%（已包含旋转 / 裁剪 / 缩放与全部增强效果）。</p>
                </Section>
              </>
            )}

            {tab === 'ocr' && (
              <>
                <Section
                  title="RapidOCR（本地 CPU）"
                  icon={<ScanText size={13} className="text-brand" />}
                  extra={<span className="rounded bg-brandsoft px-1.5 py-0.5 text-[10px] font-semibold text-brand">离线</span>}
                >
                  <button
                    onClick={() => void runOcrNow()}
                    disabled={!activePath || ocr.busy}
                    className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-brand text-[13px] font-semibold text-white transition hover:bg-brand2 disabled:opacity-40"
                  >
                    {ocr.busy ? <Loader2 size={15} className="animate-spin" /> : <ScanText size={15} />}
                    {ocr.busy ? '识别中，请稍候…' : '识别当前图片文字'}
                  </button>
                  {!activePath && <p className="mt-2 text-[11.5px] text-ink3">请先在左侧打开一张图片（如检查报告、病历截图）。</p>}
                  {ocr.result && (
                    <div className="mt-2.5 flex items-center justify-between rounded-lg bg-panel px-2.5 py-2 text-[11.5px]">
                      <span className="text-ink2">
                        识别到 <b className="text-brand">{ocr.result.items.length}</b> 处文本
                        {ocr.result.elapsed_ms != null && ` · 耗时 ${Math.round(ocr.result.elapsed_ms)} ms`}
                      </span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-ink2">
                        <input type="checkbox" className="chk" checked={ocr.showBoxes} onChange={(e) => setOcr((s) => ({ ...s, showBoxes: e.target.checked }))} />
                        叠加绿框
                      </label>
                    </div>
                  )}
                </Section>

                {ocr.result?.ok && (
                  <>
                    <Section title="合并文本" icon={<FileImage size={13} className="text-brand" />} extra={
                      <button
                        onClick={() => void copyOcrText(ocr.result?.text ?? '')}
                        disabled={!ocr.result.text}
                        className="inline-flex h-6 items-center gap-1 rounded-md border border-line bg-panel px-2 text-[11px] font-medium text-ink2 transition hover:border-brand/40 hover:text-brand disabled:opacity-40"
                      >
                        <Copy size={11} /> 复制
                      </button>
                    }>
                      <textarea
                        readOnly
                        value={ocr.result.text}
                        rows={7}
                        placeholder="未识别到文本"
                        className="field select-text h-auto w-full resize-y py-2 font-mono text-[12px] leading-relaxed"
                      />
                    </Section>

                    <Section title={`文本块（${ocr.result.items.length}）`}>
                      <div className="max-h-64 space-y-1.5 overflow-y-auto pr-0.5">
                        {ocr.result.items.length === 0 && <p className="text-[11.5px] text-ink3">未识别到文本内容</p>}
                        {ocr.result.items.map((it, i) => (
                          <button
                            key={i}
                            onClick={() => void copyOcrText(it.text)}
                            title="点击复制该行文本"
                            className="block w-full rounded-lg border border-line bg-panel px-2.5 py-1.5 text-left transition hover:border-brand/40"
                          >
                            <div className="flex items-start gap-1.5">
                              <span className="mt-0.5 shrink-0 rounded bg-brandsoft px-1 font-mono text-[10px] font-bold text-brand">{i + 1}</span>
                              <span className="min-w-0 flex-1 text-[12px] break-all text-ink">{it.text}</span>
                              <span className="shrink-0 font-mono text-[10.5px] text-ink3">{Math.round(it.score * 100)}%</span>
                            </div>
                          </button>
                        ))}
                      </div>
                    </Section>
                  </>
                )}

                {ocr.result && !ocr.result.ok && (
                  <div className="rounded-xl border border-danger/30 bg-danger/8 px-3 py-2.5 text-[12px] text-danger">{ocr.result.error || 'OCR 识别失败'}</div>
                )}

                <div className="rounded-xl border border-line bg-panel2/50 p-3 text-[11px] leading-relaxed text-ink3">
                  识别由本地 Python + RapidOCR（ONNX Runtime，CPU）完成，不联网上传图片。支持中文 / 英文混排，适合检查报告、处方、病历截图等。
                </div>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
