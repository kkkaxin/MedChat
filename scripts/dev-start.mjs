#!/usr/bin/env node
/**
 * MedChat Next 一键启动脚本（跨平台：Windows / macOS / Linux）
 *
 * 用法：
 *   node scripts/dev-start.mjs [选项]
 *
 * 选项：
 *   -p, --port <n>      服务端监听端口（默认 9527）
 *   -c, --clients <n>   启动的桌面端实例数（默认 1；测试双端时传 2）
 *       --two           等价于 --clients 2
 *       --server-only   只启动服务端（配合另一个终端 / 已编译的客户端）
 *       --reuse         不启动服务端，桌面端直接连接已运行的服务端
 *       --fresh         启动前清空 data/（服务端数据 + 桌面端本地数据）
 *       --build         忽略增量检测，强制重新构建
 *       --no-build      跳过构建（确定产物已是最新时加速启动）
 *   -h, --help          显示本帮助
 *
 * 目录约定（全部在工程内，不污染系统 AppData）：
 *   data/server         服务端数据（medchat_data）
 *   data/desktop        单实例桌面端 userData
 *   data/desktop-1..N   多实例桌面端 userData
 *
 * Node 版本：服务端依赖内置 node:sqlite，需要 Node.js 22+。
 * 若当前 PATH 里的 node 低于 22，脚本会自动在常见安装位置（含 WorkBuddy 自带的
 * %USERPROFILE%\.workbuddy\binaries\node\versions\*、nvm、Program Files）寻找 22+ 并切换执行；
 * 也可用环境变量 MEDCHAT_NODE 强制指定 node.exe 路径。
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATA_ROOT = path.join(ROOT, 'data');
const SERVER_ENTRY = path.join(ROOT, 'packages', 'server', 'dist', 'index.js');
const DESKTOP_ENTRY = path.join(ROOT, 'apps', 'desktop', 'dist', 'main', 'main.js');
// 解压即用发行版不含 TypeScript 源码与 devDependencies，由 Electron 内置 Node 驱动服务端与启动脚本
const PORTABLE = !fs.existsSync(path.join(ROOT, 'apps', 'desktop', 'src'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function printHelp() {
  console.log(`MedChat Next 一键启动脚本

用法：node scripts/dev-start.mjs [选项]

选项：
  -p, --port <n>      服务端监听端口（默认 9527）
  -c, --clients <n>   启动的桌面端实例数（默认 1；测试双端时传 2）
      --two           等价于 --clients 2
      --server-only   只启动服务端
      --reuse         不启动服务端，桌面端直接连接已运行的服务端
      --fresh         启动前清空 data/（服务端数据 + 桌面端本地数据）
      --build         忽略增量检测，强制重新构建
      --no-build      跳过构建
  -h, --help          显示本帮助

示例：
  node scripts/dev-start.mjs                 # 构建（如有更新）→ 起服务端 → 起 1 个桌面端
  node scripts/dev-start.mjs --two --fresh   # 清空数据后同时起 2 个桌面端，测试双端互发
  node scripts/dev-start.mjs -p 9600 -c 2    # 指定端口与实例数
  node scripts/dev-start.mjs --server-only   # 只起服务端（如配合 npm run dev:renderer 调试前端）`);
}

// ---------------------------------------------------------------------------
// 参数解析
// ---------------------------------------------------------------------------
const opts = {
  port: 9527,
  clients: 1,
  serverOnly: false,
  reuse: false,
  fresh: false,
  forceBuild: false,
  noBuild: false,
};

function parseArgs(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      printHelp();
      process.exit(0);
    } else if (a === '-p' || a === '--port') {
      opts.port = Number(argv[++i]);
    } else if (a === '-c' || a === '--clients') {
      opts.clients = Number(argv[++i]);
    } else if (a === '--two') {
      opts.clients = 2;
    } else if (a === '--server-only') {
      opts.serverOnly = true;
    } else if (a === '--reuse') {
      opts.reuse = true;
    } else if (a === '--fresh') {
      opts.fresh = true;
    } else if (a === '--build') {
      opts.forceBuild = true;
    } else if (a === '--no-build') {
      opts.noBuild = true;
    } else {
      console.error(`未知选项：${a}（使用 --help 查看用法）`);
      process.exit(2);
    }
  }
  if (!Number.isInteger(opts.port) || opts.port < 1 || opts.port > 65535) {
    console.error('端口必须是 1~65535 的整数');
    process.exit(2);
  }
  if (!Number.isInteger(opts.clients) || opts.clients < 1 || opts.clients > 5) {
    console.error('桌面端实例数必须是 1~5 的整数');
    process.exit(2);
  }
}

// ---------------------------------------------------------------------------
// 增量构建检测
// ---------------------------------------------------------------------------
const BUILD_GROUPS = [
  {
    name: '@medchat/protocol',
    out: 'packages/protocol/dist/index.js',
    src: ['packages/protocol/src', 'packages/protocol/tsconfig.json', 'tsconfig.base.json'],
  },
  {
    name: '@medchat/server',
    out: 'packages/server/dist/index.js',
    src: ['packages/server/src', 'packages/server/tsconfig.json', 'packages/server/package.json', 'packages/protocol/dist/index.js'],
  },
  {
    name: '桌面端主进程/preload',
    out: 'apps/desktop/dist/main/main.js',
    src: ['apps/desktop/src/main', 'apps/desktop/src/preload', 'apps/desktop/src/shared', 'apps/desktop/tsconfig.node.json'],
  },
  {
    name: '桌面端渲染进程',
    out: 'apps/desktop/dist/renderer/index.html',
    src: [
      'apps/desktop/src/renderer',
      'apps/desktop/src/shared',
      'apps/desktop/vite.config.ts',
      'apps/desktop/package.json',
    ],
  },
];

function newestMtime(absPath) {
  let st;
  try {
    st = fs.statSync(absPath);
  } catch {
    return 0;
  }
  if (st.isFile()) return st.mtimeMs;
  let newest = 0;
  for (const name of fs.readdirSync(absPath)) {
    newest = Math.max(newest, newestMtime(path.join(absPath, name)));
  }
  return newest;
}

function staleGroups() {
  const stale = [];
  for (const g of BUILD_GROUPS) {
    const outPath = path.join(ROOT, g.out);
    const outTime = newestMtime(outPath);
    const srcTime = Math.max(...g.src.map((p) => newestMtime(path.join(ROOT, p))));
    if (outTime === 0 || srcTime > outTime) stale.push(g.name);
  }
  return stale;
}

function runNpm(args) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const r = spawnSync(npmCmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
  return r.status === 0;
}

function ensureBuild() {
  if (PORTABLE) {
    if (!fs.existsSync(SERVER_ENTRY) || !fs.existsSync(DESKTOP_ENTRY)) {
      console.error('[build] 发行版缺少预构建产物，请重新下载完整压缩包');
      return false;
    }
    console.log('[build] 解压即用发行版，跳过构建');
    return true;
  }
  if (opts.noBuild || opts.reuse) return true;
  if (!opts.forceBuild) {
    const stale = staleGroups();
    if (stale.length === 0 && fs.existsSync(SERVER_ENTRY) && fs.existsSync(DESKTOP_ENTRY)) {
      console.log('[build] 产物已是最新，跳过构建（--build 可强制重建）');
      return true;
    }
    if (stale.length > 0) console.log(`[build] 以下产物过期或缺失，开始重新构建：${stale.join('、')}`);
  } else {
    console.log('[build] 强制重新构建全部产物…');
  }
  const ok = runNpm(['run', 'build']);
  if (!ok) console.error('[build] 构建失败，请检查上方 TypeScript / Vite 报错');
  return ok;
}

// ---------------------------------------------------------------------------
// 端口工具
// ---------------------------------------------------------------------------
function portOpen(port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    const done = (v) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

async function waitPort(port, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await portOpen(port)) return true;
    await sleep(150);
  }
  return false;
}

// ---------------------------------------------------------------------------
// 子进程管理
// ---------------------------------------------------------------------------
let serverChild = null;
const clientChildren = [];

function killTree(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill(signal);
    }
  } catch {
    /* 忽略清理失败 */
  }
}

function stopAll(code = 0) {
  for (const c of clientChildren) killTree(c);
  if (serverChild) killTree(serverChild);
  process.exit(code);
}

function electronBinary() {
  const require = createRequire(import.meta.url);
  return require('electron');
}

function launchClient(index, total, port) {
  const userDataDir =
    total === 1 ? path.join(DATA_ROOT, 'desktop') : path.join(DATA_ROOT, `desktop-${index + 1}`);
  fs.mkdirSync(userDataDir, { recursive: true });
  let bin;
  try {
    bin = electronBinary();
  } catch {
    console.error('[desktop] 未找到 Electron，请先执行 npm install 并确认 node_modules/electron/dist 已下载');
    return null;
  }
  if (!fs.existsSync(bin)) {
    console.error(`[desktop] Electron 可执行文件不存在：${bin}`);
    return null;
  }
  console.log(`[desktop] 启动实例 ${index + 1}/${total}  数据目录：${path.relative(ROOT, userDataDir)}`);
  const env = { ...process.env, MEDCHAT_USER_DATA: userDataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' };
  // 某些 IDE / 自动化环境会带 ELECTRON_RUN_AS_NODE=1，会让 Electron 以纯 Node 模式运行并立即报错
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(bin, [DESKTOP_ENTRY], {
    cwd: ROOT,
    stdio: 'inherit',
    env,
  });
  child.on('error', (e) => console.error(`[desktop] 实例 ${index + 1} 启动失败：${e.message}`));
  return child;
}

// ---------------------------------------------------------------------------
// Node 版本兜底：当前 node 低于 22 时自动寻找本机已安装的 Node 22+ 并重新执行
// ---------------------------------------------------------------------------
const MIN_NODE_MAJOR = 22;

function majorOf(version) {
  return Number(String(version).split('.')[0]) || 0;
}

function probeNodeVersion(bin) {
  try {
    const out = execFileSync(bin, ['-p', 'process.versions.node'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const v = out.trim().split(/\r?\n/).pop() || '';
    return /^\d+\.\d+\.\d+/.test(v) ? v : '';
  } catch {
    return '';
  }
}

function byVersionDesc(a, b) {
  return b.localeCompare(a, undefined, { numeric: true });
}

function modernNodeCandidates() {
  const list = [];
  const seen = new Set();
  const push = (p) => {
    if (!p) return;
    const clean = String(p).trim().replace(/^"|"$/g, '');
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push(clean);
  };

  if (process.env.MEDCHAT_NODE) push(process.env.MEDCHAT_NODE);

  const exeNames = process.platform === 'win32' ? ['node.exe'] : ['node'];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const name of exeNames) push(path.join(dir, name));
  }

  const home = os.homedir();
  if (process.platform === 'win32') {
    // WorkBuddy 自带的 Node：%USERPROFILE%\.workbuddy\binaries\node\versions\<ver>\node.exe
    const wbRoot = path.join(home, '.workbuddy', 'binaries', 'node', 'versions');
    try {
      for (const d of fs.readdirSync(wbRoot).filter((n) => /^\d+\./.test(n)).sort(byVersionDesc)) {
        push(path.join(wbRoot, d, 'node.exe'));
      }
    } catch {
      /* 目录不存在则忽略 */
    }
    // 常规安装位置
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], path.join(process.env.LOCALAPPDATA || '', 'Programs')]) {
      if (base) push(path.join(base, 'nodejs', 'node.exe'));
    }
    // nvm-windows / nvm4w
    for (const base of [process.env.NVM_HOME, process.env.NVM_SYMLINK, process.env.APPDATA ? path.join(process.env.APPDATA, 'nvm') : '']) {
      if (!base) continue;
      push(path.join(base, 'node.exe'));
      try {
        for (const d of fs.readdirSync(base).filter((n) => /^v?\d+\./.test(n)).sort(byVersionDesc)) {
          push(path.join(base, d, 'node.exe'));
        }
      } catch {
        /* 忽略 */
      }
    }
  } else {
    for (const p of ['/usr/local/bin/node', '/opt/homebrew/bin/node', '/usr/bin/node']) push(p);
    try {
      for (const d of fs.readdirSync(path.join(home, '.nvm', 'versions', 'node')).sort(byVersionDesc)) {
        push(path.join(home, '.nvm', 'versions', 'node', d, 'bin', 'node'));
      }
    } catch {
      /* 忽略 */
    }
  }
  return list;
}

function findModernNode() {
  for (const bin of modernNodeCandidates()) {
    let exists = false;
    try {
      exists = fs.statSync(bin).isFile();
    } catch {
      /* ignore */
    }
    if (!exists) continue;
    const version = probeNodeVersion(bin);
    if (majorOf(version) >= MIN_NODE_MAJOR) return { bin, version };
  }
  return null;
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
parseArgs(process.argv.slice(2));

if (majorOf(process.versions.node) < MIN_NODE_MAJOR) {
  const found = process.env.MEDCHAT_REEXEC === '1' ? null : findModernNode();
  if (found) {
    console.log(`[node] 当前 Node.js v${process.versions.node} 低于 v${MIN_NODE_MAJOR}，自动切换到 v${found.version}`);
    console.log(`[node] 解释器：${found.bin}`);
    const env = { ...process.env, MEDCHAT_REEXEC: '1' };
    env.PATH = `${path.dirname(found.bin)}${path.delimiter}${process.env.PATH || ''}`;
    const r = spawnSync(found.bin, [fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: 'inherit', env });
    process.exit(r.status === null ? 1 : r.status);
  }
  console.error(`需要 Node.js ${MIN_NODE_MAJOR}+（当前 v${process.versions.node}，服务端依赖内置 node:sqlite）。`);
  console.error('未在本机找到 Node.js 22 或更高版本，请任选其一：');
  console.error('  1) 安装 Node.js 22 LTS：https://nodejs.org/zh-cn/download（Windows 下载 .msi 双击安装）');
  console.error('  2) 已安装但不在 PATH：设置 MEDCHAT_NODE 指向 node.exe 后重试，例如：');
  console.error('     set MEDCHAT_NODE=C:\\Program Files\\nodejs22\\node.exe');
  console.error('  3) WorkBuddy 自带 Node 22 位于 %USERPROFILE%\\.workbuddy\\binaries\\node\\versions\\，脚本会自动探测');
  process.exit(1);
}

if (opts.fresh) {
  fs.rmSync(DATA_ROOT, { recursive: true, force: true });
  console.log('[data] 已清空 data/ 目录');
}
fs.mkdirSync(path.join(DATA_ROOT, 'server'), { recursive: true });

if (!ensureBuild()) process.exit(1);

console.log('');

// 1) 服务端
if (opts.reuse) {
  const ok = await waitPort(opts.port, 5000);
  if (!ok) {
    console.error(`[server] 未检测到 127.0.0.1:${opts.port} 上运行的服务端，请去掉 --reuse 或确认端口`);
    process.exit(1);
  }
  console.log(`[server] 复用已运行的服务端 127.0.0.1:${opts.port}`);
} else {
  if (await portOpen(opts.port)) {
    console.error(`[server] 端口 ${opts.port} 已被占用，可能已有服务端在运行；换端口用 -p，复用现有服务用 --reuse`);
    process.exit(1);
  }
  const serverDataDir = path.join(DATA_ROOT, 'server');
  console.log(`[server] 启动服务端 127.0.0.1:${opts.port}  数据目录：${path.relative(ROOT, serverDataDir)}`);
  const [nodeMaj, nodeMin] = process.versions.node.split('.').map(Number);
  const serverArgs = [];
  // --disable-warning 在 Node 22.13+ 才支持（低版本会报 bad option，直接不传即可）
  const runningUnderElectron = process.execPath.toLowerCase().includes('electron.exe');
  if (!runningUnderElectron && (nodeMaj > MIN_NODE_MAJOR || (nodeMaj === MIN_NODE_MAJOR && nodeMin >= 13))) {
    serverArgs.push('--disable-warning=ExperimentalWarning');
  }
  serverArgs.push(SERVER_ENTRY, '--server', '-p', String(opts.port), '--data-dir', serverDataDir);
  serverChild = spawn(process.execPath, serverArgs, { cwd: ROOT, stdio: 'inherit' });
  serverChild.on('exit', (code) => {
    if (code !== null && code !== 0 && !opts.serverOnly) {
      console.error(`[server] 服务端异常退出（code=${code}）`);
    }
  });
  const ready = await waitPort(opts.port, 20000);
  if (!ready) {
    console.error('[server] 等待服务端就绪超时，请查看上方日志');
    if (serverChild) killTree(serverChild);
    process.exit(1);
  }
  console.log('[server] 服务端已就绪');
}

if (opts.serverOnly) {
  console.log('\n服务端运行中。按 Ctrl+C 退出。');
  process.on('SIGINT', () => stopAll(0));
  process.on('SIGTERM', () => stopAll(0));
  await new Promise(() => {});
}

// 2) 桌面端
console.log('');
for (let i = 0; i < opts.clients; i += 1) {
  const child = launchClient(i, opts.clients, opts.port);
  if (child) clientChildren.push(child);
}
if (clientChildren.length === 0) {
  console.error('[desktop] 没有成功启动任何桌面端实例');
  stopAll(1);
}

console.log(
  `\n已启动。桌面端账号数据在 ${path.relative(ROOT, DATA_ROOT)}/desktop*；服务器地址 127.0.0.1:${opts.port}。` +
    '\n登录页默认就是 127.0.0.1:9527，若改了端口请在登录页「服务器设置」里同步修改。' +
    '\n关闭所有桌面窗口后，脚本会自动关闭服务端；Ctrl+C 可随时全部退出。',
);

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));

// 等待所有桌面端实例退出后收尾
let exited = 0;
clientChildren.forEach((child, idx) => {
  child.on('exit', (code) => {
    exited += 1;
    console.log(`[desktop] 实例 ${idx + 1} 已退出（code=${code}）`);
    if (exited >= clientChildren.length) {
      console.log('[server] 所有桌面端已关闭，正在停止服务端…');
      stopAll(0);
    }
  });
});
