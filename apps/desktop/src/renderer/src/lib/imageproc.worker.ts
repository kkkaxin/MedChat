/// <reference lib="webworker" />
/**
 * 影像增强 Worker：把逐像素计算从渲染主线程移出，
 * 拖动窗宽窗位 / CLAHE / 中值滤波时界面保持可交互。
 */
import { applyEnhancements, type EnhanceState, type RgbaImage } from './imageproc';

interface EnhanceRequest {
  id: number;
  width: number;
  height: number;
  data: ArrayBuffer;
  enh: EnhanceState;
}

interface EnhanceResponse {
  id: number;
  width: number;
  height: number;
  data: ArrayBuffer;
}

self.onmessage = (e: MessageEvent<EnhanceRequest>): void => {
  const { id, width, height, data, enh } = e.data;
  const img: RgbaImage = { width, height, data: new Uint8ClampedArray(data) };
  const out = applyEnhancements(img, enh);
  const buffer = out.data.buffer as ArrayBuffer;
  const res: EnhanceResponse = { id, width: out.width, height: out.height, data: buffer };
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(res, [buffer]);
};
