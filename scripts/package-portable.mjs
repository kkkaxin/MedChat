/**
 * 制作 Windows 解压即用发行版（无需安装 Node / npm / 构建）
 *
 * 核心思路：Electron 45 内置 Node 24.24 且支持 node:sqlite，
 * 用同一份 electron.exe 既跑启动脚本与服务端（ELECTRON_RUN_AS_NODE=1），
 * 又跑桌面客户端（删除该变量），因此发行版只需带一份 Electron 运行时。
 *
 * 用法：node scripts/package-portable.mjs
 * 产物：release/MedChat-Portable-v2.0.0-win-x64.zip
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RELEASE = path.join(ROOT, 'release');
const NAME = 'MedChat-Portable';
const STAGE = path.join(RELEASE, NAME);
const ZIP = path.join(RELEASE, 'MedChat-Portable-v2.0.0-win-x64.zip');

const REQUIRED = [
  'packages/protocol/dist/index.js',
  'packages/server/dist/index.js',
  'apps/desktop/dist/main/main.js',
  'apps/desktop/dist/renderer/index.html',
  'node_modules/electron/dist/electron.exe',
];

for (const rel of REQUIRED) {
  if (!fs.existsSync(path.join(ROOT, rel))) {
    console.error(`[portable] 缺少 ${rel}，请先执行 npm run build 与 Electron 二进制下载`);
    process.exit(1);
  }
}

if (fs.existsSync(STAGE)) {
  console.error(`[portable] 暂存目录已存在：${STAGE}\n请先手动移走或删除后再打包（避免误删数据）。`);
  process.exit(1);
}
fs.mkdirSync(STAGE, { recursive: true });

function copy(relSrc, relDst = relSrc) {
  const src = path.join(ROOT, relSrc);
  const dst = path.join(STAGE, relDst);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true, dereference: false });
}

// 1. 预构建产物与工作台资源
for (const rel of [
  'packages/protocol/package.json',
  'packages/protocol/dist',
  'packages/server/package.json',
  'packages/server/dist',
  'apps/desktop/package.json',
  'apps/desktop/dist',
  'apps/desktop/tools',
  'scripts/dev-start.mjs',
]) {
  copy(rel);
}
const licenseSrc = fs.existsSync(path.join(ROOT, 'LICENSE'))
  ? 'LICENSE'
  : path.join(ROOT, '..', 'MedChat', 'LICENSE');
if (fs.existsSync(licenseSrc)) {
  fs.copyFileSync(licenseSrc, path.join(STAGE, 'LICENSE'));
}

// 2. 运行时依赖（不含 devDependencies 与源码）
for (const rel of [
  'node_modules/electron',
  'node_modules/sharp',
  'node_modules/@img/colour',
  'node_modules/@img/sharp-win32-x64',
  'node_modules/detect-libc',
  'node_modules/semver',
]) {
  copy(rel);
}
// workspace 包 @medchat/protocol 在开发环境是符号链接，发行版落为实体目录
copy('packages/protocol/package.json', 'node_modules/@medchat/protocol/package.json');
copy('packages/protocol/dist', 'node_modules/@medchat/protocol/dist');

// 3. 发行版启动脚本：直接调用内置 electron.exe，无需系统 Node
const batCommon = [
  '@echo off',
  'chcp 65001 >nul',
  'setlocal',
  'cd /d "%~dp0"',
  'set "ELECTRON_BIN=%~dp0node_modules\\electron\\dist\\electron.exe"',
  'if not exist "%ELECTRON_BIN%" (',
  '  echo [MedChat] 发行版文件不完整：缺少 %ELECTRON_BIN%',
  '  pause',
  '  exit /b 1',
  ')',
  // 以 Node 模式运行启动脚本，服务端继承该变量；桌面窗口启动时会显式删除它
  'set "ELECTRON_RUN_AS_NODE=1"',
].join('\r\n');

const startBat = `${batCommon}\r\n"%ELECTRON_BIN%" scripts\\dev-start.mjs %*\r\nif errorlevel 1 (\r\n  echo.\r\n  echo [MedChat] 启动失败，可用 START.bat --help 查看参数。\r\n  pause\r\n  exit /b 1\r\n)\r\n`;
const startTwoBat = `${batCommon}\r\n"%ELECTRON_BIN%" scripts\\dev-start.mjs --two %*\r\nif errorlevel 1 (\r\n  echo.\r\n  echo [MedChat] 启动失败，可用 START.bat --help 查看参数。\r\n  pause\r\n  exit /b 1\r\n)\r\n`;
fs.writeFileSync(path.join(STAGE, 'START.bat'), startBat, 'utf8');
fs.writeFileSync(path.join(STAGE, 'START-TWO.bat'), startTwoBat, 'utf8');

const readme = `MedChat Next · Windows 解压即用版 (v2.0.0)
================================================

【怎么运行】
1. 把整个 MedChat-Portable 文件夹解压到任意目录（路径不要带特殊权限限制）。
2. 双击 START-TWO.bat：同时打开两个客户端窗口，方便一台电脑测试双端聊天 / 发文件 / 撤回。
   或双击 START.bat：只打开一个客户端窗口。
3. 两个窗口都在登录页，分别注册两个账号（例如 doctorA / patientB），
   用一个账号搜索另一个账号加好友，即可开始聊天。

无需安装 Node.js、无需 npm install、无需构建；服务端和客户端均由自带 Electron 驱动。
所有数据保存在本文件夹下的 data/，删除 data/ 即可重置。
关闭所有客户端窗口后服务端会自动退出。

【常用参数】
START.bat --fresh             清空 data/ 后以单实例启动
START.bat -p 9600             指定服务端端口（默认 9527）
START.bat --server-only       只启动服务端
START.bat --help              查看全部参数

【影像工作台】
点击标题栏右侧「影像工作台」按钮（双箭头图标）进入：
- 看片增强：窗宽窗位（肺窗/软组织/骨窗/脑窗）、CLAHE、直方图均衡、伪彩、边缘检测等
- 相册处理：旋转、翻转、裁剪、另存为、批量导出
- OCR 识别：本地 CPU 识别图片文字并叠加文本框

OCR 为可选功能，需要本机 Python 3 且安装 rapidocr_onnxruntime：
  pip install rapidocr_onnxruntime
缺失时仅 OCR 面板提示错误，聊天与影像增强功能不受影响。

【目录说明】
node_modules/electron/   自带 Electron 45（内置 Node 24，支持 node:sqlite）
packages/server/dist/    Node 服务端预编译产物
apps/desktop/dist/       桌面端主进程与前端预构建产物
apps/desktop/tools/      OCR 调用脚本与示例图片
scripts/dev-start.mjs    一键启动与进程管理
data/                    运行时数据（首次启动自动创建）
`;
fs.writeFileSync(path.join(STAGE, 'README.txt'), readme.replace(/\n/g, '\r\n'), 'utf8');

// 4. 压缩为 zip（保留根目录 MedChat-Portable/）
const py = `
import os, sys, zipfile
stage, out, root_name = sys.argv[1], sys.argv[2], sys.argv[3]
with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=1, allowZip64=True) as zf:
    n = 0
    for base, dirs, files in os.walk(stage):
        for f in files:
            p = os.path.join(base, f)
            arc = os.path.join(root_name, os.path.relpath(p, stage))
            zf.write(p, arc)
            n += 1
print('zip entries:', n)
`;
const r = spawnSync('python', ['-c', py, STAGE, ZIP, NAME], { stdio: 'inherit' });
if (r.status !== 0) process.exit(r.status || 1);

const sizeMb = (fs.statSync(ZIP).size / 1024 / 1024).toFixed(1);
console.log(`[portable] 发行版已生成：${ZIP}  (${sizeMb} MB)`);
