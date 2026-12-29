import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { OcrItem, OcrResult } from '../shared/types';

/** 依次尝试的 Python 解释器（CPU 版 RapidOCR 运行环境） */
function pythonCandidates(appPath: string): string[] {
  const list: string[] = [];
  if (process.env.MEDCHAT_PYTHON) list.push(process.env.MEDCHAT_PYTHON);
  if (process.platform === 'win32') {
    list.push(join(appPath, 'tools', 'ocr_runtime', 'Scripts', 'python.exe'));
    list.push(join(homedir(), '.workbuddy', 'binaries', 'python', 'envs', 'default', 'Scripts', 'python.exe'));
    list.push('python.exe');
    list.push('python');
  } else {
    list.push(join(appPath, 'tools', 'ocr_runtime', 'bin', 'python3'));
    list.push('python3');
    list.push('python');
  }
  return list;
}

export function ocrScriptPath(appPath: string): string | null {
  const candidates: string[] = [];
  if (process.env.MEDCHAT_OCR_SCRIPT) candidates.push(process.env.MEDCHAT_OCR_SCRIPT);
  candidates.push(join(appPath, 'tools', 'ocr_cli.py'));
  candidates.push(join(__dirname, '..', '..', 'tools', 'ocr_cli.py'));
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function runOnce(python: string, script: string, imagePath: string): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(python, ['-X', 'utf8', script, '--image', imagePath], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        child.kill();
        resolve({ stdout: '', stderr: 'OCR 识别超时（超过 120 秒）', code: -1 });
      }
    }, 120000);
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => err.push(d));
    child.on('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ stdout: '', stderr: e.message, code: -1 });
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), code });
    });
  });
}

function parseOcrJson(stdout: string): OcrResult | null {
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(stdout.slice(start, end + 1)) as {
      ok?: boolean;
      elapsed_ms?: number;
      error?: string;
      results?: Array<{ ok?: boolean; error?: string; items?: OcrItem[]; text?: string; elapsed_ms?: number }>;
    };
    if (!parsed.ok) return { ok: false, text: '', items: [], error: parsed.error ?? 'OCR 识别失败' };
    const r = parsed.results?.[0];
    if (!r) return { ok: false, text: '', items: [], error: 'OCR 输出为空' };
    if (!r.ok) return { ok: false, text: '', items: [], error: r.error ?? 'OCR 识别失败', elapsed_ms: r.elapsed_ms };
    return {
      ok: true,
      text: r.text ?? '',
      items: Array.isArray(r.items) ? r.items : [],
      elapsed_ms: r.elapsed_ms ?? parsed.elapsed_ms,
    };
  } catch {
    return null;
  }
}

/** 调用本地 RapidOCR（PP-OCR ONNX，CPU）对单张图片做中英文识别 */
export async function runOcr(appPath: string, imagePath: string): Promise<OcrResult> {
  const script = ocrScriptPath(appPath);
  if (!script) return { ok: false, text: '', items: [], error: '未找到 tools/ocr_cli.py' };

  let lastErr = '';
  for (const python of pythonCandidates(appPath)) {
    // 对非绝对路径（依赖 PATH 的名称）直接尝试；绝对路径不存在的跳过
    if ((python.includes('/') || python.includes('\\')) && !existsSync(python)) continue;
    const res = await runOnce(python, script, imagePath);
    const parsed = parseOcrJson(res.stdout);
    if (parsed) return parsed;
    lastErr = (res.stderr || res.stdout || 'OCR 进程异常').trim().slice(-400);
    if (res.code === -1 && lastErr.includes('超时')) break;
    // 若该解释器不可用（未安装 rapidocr / 不是可执行文件），继续尝试下一个
  }
  return { ok: false, text: '', items: [], error: `OCR 失败：${lastErr || '请确认已安装 rapidocr_onnxruntime'}` };
}
