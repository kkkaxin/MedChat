/** 服务端日志：统一 `[yyyy-MM-dd HH:mm:ss] 内容` 行格式，写 stdout（UTF-8） */

function two(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function timestamp(d: Date = new Date()): string {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

export function log(msg: string): void {
  process.stdout.write(`[${timestamp()}] ${msg}\n`);
}
