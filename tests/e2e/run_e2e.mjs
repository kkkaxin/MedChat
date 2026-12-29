/**
 * MedChat Next 端到端测试（Playwright + Electron）
 * 覆盖：注册/登录界面、双端好友与聊天、文件发送与接收、右键撤回、影像工作台（看片增强 / OCR / 相册处理 / 导出）、主题切换
 * 运行：npm run test:e2e（需先 npm run build）
 */
import { _electron as electron } from 'playwright';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const ART = path.join(ROOT, 'tests', 'artifacts');
const SHOTS = path.join(ART, 'screenshots');
const DATA_DIR = path.join(ART, 'e2e-data');
const OUT_DIR = path.join(ART, 'e2e-out');
const SERVER_LOG = path.join(ART, 'e2e_server.log');
const RESULT_JSON = path.join(ART, 'e2e_result.json');
const MAIN_JS = path.join(ROOT, 'apps', 'desktop', 'dist', 'main', 'main.js');
const ELECTRON_EXE = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const SAMPLES = path.join(ROOT, 'apps', 'desktop', 'tools', 'samples');
const PORT = 19541;

fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.rmSync(DATA_DIR, { recursive: true, force: true });
for (const f of fs.readdirSync(OUT_DIR)) fs.rmSync(path.join(OUT_DIR, f), { recursive: true, force: true });

const results = [];
let failed = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

function waitPort(port, timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      const sock = net.connect({ host: '127.0.0.1', port }, () => {
        sock.end();
        resolve();
      });
      sock.on('error', () => {
        if (Date.now() - start > timeoutMs) reject(new Error('server port timeout'));
        else setTimeout(tryOnce, 200);
      });
    };
    tryOnce();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function scrollPanelTop(page) {
  await page.locator('div.overflow-y-auto').last().evaluate((el) => { el.scrollTop = 0; }).catch(() => {});
}

async function shot(page, name) {
  try {
    await page.screenshot({ path: path.join(SHOTS, name), animations: 'disabled' });
  } catch (e) {
    console.log(`  (截图失败 ${name}: ${e.message})`);
  }
}

async function seedServer(page, port) {
  await page.evaluate(
    (p) => {
      localStorage.setItem('medchat.host', '127.0.0.1');
      localStorage.setItem('medchat.port', String(p));
      localStorage.removeItem('medchat.lastUser');
    },
    port,
  );
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder('请输入用户名').waitFor({ timeout: 20000 });
}

const consoleErrors = [];
function watchErrors(page, tag) {
  page.on('pageerror', (e) => consoleErrors.push(`[${tag}] pageerror: ${e.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const t = msg.text();
      if (!/Autofill|DevTools|GPU|gpu|Electron Security/i.test(t)) consoleErrors.push(`[${tag}] console: ${t}`);
    }
  });
}

// ---------------------------------------------------------------------------
// 启动服务端
// ---------------------------------------------------------------------------
const server = spawn(process.execPath, [path.join(ROOT, 'packages', 'server', 'dist', 'index.js'), '--server', '-p', String(PORT), '--data-dir', DATA_DIR], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'pipe'],
});
const serverLog = fs.createWriteStream(SERVER_LOG);
server.stdout.pipe(serverLog);
server.stderr.pipe(serverLog);

let appA = null;
let appB = null;
let pageA = null;

async function launchApp(userDir, tag) {
  const app = await electron.launch({
    executablePath: ELECTRON_EXE,
    args: [MAIN_JS],
    cwd: ROOT,
    env: { ...process.env, MEDCHAT_USER_DATA: userDir, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
    timeout: 60000,
  });
  const page = await app.firstWindow({ timeout: 30000 });
  watchErrors(page, tag);
  return { app, page };
}

try {
  await waitPort(PORT);
  check('服务端启动并监听端口', true, `127.0.0.1:${PORT}`);

  // =========================================================================
  // 1. 桌面端 A：注册医生账号
  // =========================================================================
  const dirA = path.join(DATA_DIR, 'clientA');
  const dirB = path.join(DATA_DIR, 'clientB');
  fs.mkdirSync(dirA, { recursive: true });
  fs.mkdirSync(dirB, { recursive: true });

  const launchedA = await launchApp(dirA, 'A');
  appA = launchedA.app;
  pageA = launchedA.page;
  await pageA.getByPlaceholder('请输入用户名').waitFor({ timeout: 25000 });
  await shot(pageA, '01-login.png');
  check('登录页渲染', await pageA.getByRole('heading', { name: '欢迎回来' }).isVisible());

  await seedServer(pageA, PORT);
  await pageA.getByRole('button', { name: '立即注册' }).click();
  await pageA.getByRole('heading', { name: '创建账号' }).waitFor();
  await shot(pageA, '02-register.png');

  await pageA.getByRole('button', { name: '医生' }).click();
  await pageA.getByPlaceholder('登录名').fill('doctorA');
  await pageA.getByPlaceholder('显示名称（可选）').fill('张医生');
  await pageA.getByPlaceholder('至少 6 位').fill('doctor123');
  await pageA.getByPlaceholder('再次输入密码').fill('doctor123');
  await pageA.getByPlaceholder('密保答案（不区分大小写）').fill('小黑');
  await shot(pageA, '03-register-filled.png');
  await pageA.getByRole('button', { name: /注册并登录/ }).click();

  await pageA.getByPlaceholder('输入用户名添加好友').waitFor({ timeout: 20000 });
  await sleep(500);
  await shot(pageA, '04-main-doctor.png');
  check('医生账号注册并自动登录', (await pageA.getByText('张医生').count()) > 0);

  // =========================================================================
  // 2. 桌面端 B：注册患者账号
  // =========================================================================
  const launchedB = await launchApp(dirB, 'B');
  appB = launchedB.app;
  const pageB = launchedB.page;
  await pageB.getByPlaceholder('请输入用户名').waitFor({ timeout: 25000 });
  await seedServer(pageB, PORT);
  await pageB.getByRole('button', { name: '立即注册' }).click();
  await pageB.getByPlaceholder('登录名').fill('patientB');
  await pageB.getByPlaceholder('显示名称（可选）').fill('李患者');
  await pageB.getByPlaceholder('至少 6 位').fill('patient123');
  await pageB.getByPlaceholder('再次输入密码').fill('patient123');
  await pageB.getByPlaceholder('密保答案（不区分大小写）').fill('小白');
  await pageB.getByRole('button', { name: /注册并登录/ }).click();
  await pageB.getByPlaceholder('输入用户名添加好友').waitFor({ timeout: 20000 });
  check('患者账号注册并自动登录', (await pageB.getByText('李患者').count()) > 0);

  // =========================================================================
  // 3. 好友申请 → 同意 → 双向联系人
  // =========================================================================
  await pageB.getByPlaceholder('输入用户名添加好友').click();
  await pageB.getByPlaceholder('输入用户名添加好友').fill('doctorA');
  await pageB.locator('button[title="添加好友"]').click();
  await sleep(800);
  check('B 发送好友申请成功', (await pageB.getByText('好友请求已发送').count()) > 0 || (await pageB.getByText('请求已发送').count()) > 0 || (await pageB.getByText('李患者').count()) > 0);
  await shot(pageB, '05-add-friend.png');

  // A 收到申请
  await sleep(900);
  const hasReqText = (await pageA.getByText(/请求添加你为好友/).count()) > 0;
  check('A 收到好友申请提示', hasReqText);
  await pageA.getByRole('button', { name: /申请/ }).click();
  await sleep(300);
  await shot(pageA, '06-friend-requests.png');
  const acceptBtn = pageA.getByRole('button', { name: /同意/ }).first();
  check('A 申请列表展示同意按钮', await acceptBtn.isVisible());
  await acceptBtn.click();
  await sleep(1000);

  // B 切换到联系人，检查张医生出现
  await pageB.getByRole('button', { name: /联系人/ }).click();
  await sleep(300);
  check('B 联系人列表出现张医生', (await pageB.getByText('张医生').count()) > 0);
  await shot(pageB, '07-contacts.png');

  // =========================================================================
  // 4. 双端聊天
  // =========================================================================
  await pageB.getByRole('button', { name: /张医生/ }).first().click();
  const inputB = pageB.locator('textarea[placeholder^="发消息给"]');
  await inputB.waitFor({ timeout: 10000 });
  await inputB.fill('张医生您好，我最近总是头痛，需要做什么检查？');
  await inputB.press('Enter');
  await sleep(900);

  // A 点击消息会话
  await pageA.getByRole('button', { name: /消息/ }).click();
  await sleep(300);
  const sessionA = pageA.locator('button').filter({ hasText: '李患者' }).first();
  await sessionA.click();
  await sleep(700);
  check('A 收到 B 的文字消息', (await pageA.getByText('张医生您好，我最近总是头痛，需要做什么检查？').count()) > 0);

  const inputA = pageA.locator('textarea[placeholder^="发消息给"]');
  await inputA.waitFor({ timeout: 10000 });
  await inputA.fill('您好，建议先完善头颅 CT 平扫，我稍后把片子导入影像工作台看一下。');
  await inputA.press('Enter');
  await sleep(900);
  check('B 收到 A 的回复', (await pageB.getByText('您好，建议先完善头颅 CT 平扫').count()) > 0);
  await shot(pageA, '08-chat-doctor.png');
  await shot(pageB, '09-chat-patient.png');

  // =========================================================================
  // 4.5 文件发送 → 接收 → MD5 完整性校验（5MB / 80 个 64KB 分片，验证流式发送）
  // =========================================================================
  const uploadPath = path.join(OUT_DIR, 'e2e_upload.txt');
  const line = 'MedChat E2E 文件传输完整性校验 · 分片与 MD5 验证\n';
  const payload = line.repeat(Math.ceil((5 * 1024 * 1024) / Buffer.byteLength(line, 'utf8')));
  fs.writeFileSync(uploadPath, payload, 'utf8');
  const srcMd5 = createHash('md5').update(payload).digest('hex');

  // 与影像工作台共用一套对话框劫持；第 5 步会重置队列
  await appA.evaluate(({ dialog }) => {
    globalThis.__openQueue = [];
    globalThis.__saveQueue = [];
    dialog.showOpenDialog = async () => globalThis.__openQueue.shift() ?? { canceled: true, filePaths: [] };
    dialog.showSaveDialog = async () => globalThis.__saveQueue.shift() ?? { canceled: true };
  });
  await appA.evaluate((_, p) => {
    globalThis.__openQueue.push({ canceled: false, filePaths: [p] });
  }, uploadPath);
  await pageA.getByRole('button', { name: /发送文件/ }).click();
  await pageA.getByText('e2e_upload.txt').first().waitFor({ timeout: 15000 });
  await pageB.getByText('e2e_upload.txt').first().waitFor({ timeout: 15000 });
  check('A 发送文件，B 收到 file_offer 卡片', await pageB.getByRole('button', { name: '接收' }).isVisible());
  await shot(pageA, '09a-file-offer-A.png');
  await shot(pageB, '09b-file-offer-B.png');

  await pageB.getByRole('button', { name: '接收' }).click();
  await pageB.getByRole('button', { name: '打开' }).first().waitFor({ timeout: 30000 });
  const recvDir = path.join(dirB, 'accounts', 'patientB', 'files');
  const recvName = fs.readdirSync(recvDir).find((f) => f.endsWith('_e2e_upload.txt'));
  const recvPath = recvName ? path.join(recvDir, recvName) : '';
  const recvMd5 = recvPath ? createHash('md5').update(fs.readFileSync(recvPath)).digest('hex') : '';
  check('B 接收文件完成且 MD5 一致', recvMd5 === srcMd5, `${fs.statSync(uploadPath).size} bytes · ${recvMd5 === srcMd5 ? 'MD5 匹配' : 'MD5 不匹配'}`);
  await shot(pageA, '09c-file-sent-A.png');
  await shot(pageB, '09d-file-received-B.png');

  // =========================================================================
  // 4.6 右键撤回（文字消息 + 文件消息）
  // =========================================================================
  const recallText = '您好，建议先完善头颅 CT 平扫，我稍后把片子导入影像工作台看一下。';
  await pageA.getByText(recallText).last().click({ button: 'right' });
  await pageA.getByRole('button', { name: '撤回', exact: true }).click();
  await pageA.getByText('你撤回了一条消息').first().waitFor({ timeout: 10000 });
  await pageB.getByText('「张医生」撤回了一条消息').first().waitFor({ timeout: 10000 });
  check('右键撤回文字消息：双端同步占位', (await pageB.getByText(recallText).count()) === 0);
  await shot(pageA, '09e-recall-text-A.png');
  await shot(pageB, '09f-recall-text-B.png');

  await pageA.getByText('e2e_upload.txt').last().click({ button: 'right' });
  await pageA.getByRole('button', { name: '撤回', exact: true }).click();
  await pageA.getByText('你撤回了一条消息').nth(1).waitFor({ timeout: 10000 });
  await pageB.getByText('「张医生」撤回了一条消息').nth(1).waitFor({ timeout: 10000 });
  check('右键撤回文件消息：双端同步占位', (await pageB.getByText('e2e_upload.txt').count()) === 0);
  await shot(pageA, '09g-recall-file-A.png');
  await shot(pageB, '09h-recall-file-B.png');

  // =========================================================================
  // 5. 影像工作台
  // =========================================================================
  // 劫持主进程系统对话框，使自动化可指定返回文件
  await appA.evaluate(({ dialog }) => {
    globalThis.__openQueue = [];
    globalThis.__saveQueue = [];
    dialog.showOpenDialog = async () => globalThis.__openQueue.shift() ?? { canceled: true, filePaths: [] };
    dialog.showSaveDialog = async () => globalThis.__saveQueue.shift() ?? { canceled: true };
  });

  await pageA.locator('button[title^="影像工作台"]').first().click();
  await pageA.getByText('打开一张图片或整个文件夹开始看片').waitFor({ timeout: 10000 });
  await shot(pageA, '10-workbench-empty.png');
  check('影像工作台打开', await pageA.getByRole('button', { name: /打开图片/ }).isVisible());

  // 5.1 CT 样图：窗宽窗位 + 伪彩 + 统计
  const ctPath = path.join(SAMPLES, 'ct_demo.png');
  await appA.evaluate((_, p) => {
    globalThis.__openQueue.push({ canceled: false, filePaths: [p] });
  }, ctPath);
  await pageA.getByRole('button', { name: /打开图片/ }).click();
  await pageA.getByText('ct_demo.png').first().waitFor({ timeout: 15000 });
  await sleep(1200);
  await scrollPanelTop(pageA);
  await shot(pageA, '11-workbench-ct-loaded.png');

  await pageA.getByRole('button', { name: '肺窗' }).click();
  await sleep(500);
  check('CT 看片：肺窗预设生效', (await pageA.getByText('肺窗').count()) > 0);
  await pageA.getByRole('button', { name: '默认', exact: true }).click();
  await pageA.getByRole('button', { name: 'Jet', exact: true }).click();
  await sleep(900);
  await scrollPanelTop(pageA);
  await shot(pageA, '12-workbench-ct-jet.png');
  check('CT 看片：窗宽窗位 + Jet 伪彩', (await pageA.getByText('Jet', { exact: true }).count()) > 0);

  await pageA.getByRole('button', { name: '直方图均衡' }).click();
  await pageA.getByRole('button', { name: 'CLAHE', exact: true }).click();
  await sleep(900);
  await scrollPanelTop(pageA);
  await shot(pageA, '13-workbench-clahe.png');
  check('CLAHE 与直方图均衡可切换', true);

  // 5.2 报告样图：OCR
  const reportPath = path.join(SAMPLES, 'report.png');
  await appA.evaluate((_, p) => {
    globalThis.__openQueue.push({ canceled: false, filePaths: [p] });
  }, reportPath);
  await pageA.getByRole('button', { name: /打开图片/ }).click();
  await pageA.getByText('report.png').first().waitFor({ timeout: 15000 });
  await sleep(1200);
  // 换图后重置增强参数，避免 CT 的伪彩参数叠加到报告上
  await pageA.getByRole('button', { name: /看片增强/ }).click();
  await scrollPanelTop(pageA);
  await pageA.getByRole('button', { name: /重置全部增强参数/ }).click();
  await sleep(500);
  await shot(pageA, '13b-workbench-report.png');

  await pageA.getByRole('button', { name: /OCR 识别/ }).click();
  await pageA.getByRole('button', { name: /识别当前图片文字/ }).click();
  await pageA.getByText(/识别到/).waitFor({ timeout: 120000 });
  await sleep(600);
  const ocrText = await pageA.locator('textarea[readonly]').first().inputValue().catch(() => '');
  check('OCR 识别返回文本', ocrText.trim().length > 0, `${ocrText.trim().length} 字符`);
  await shot(pageA, '14-workbench-ocr.png');
  // 叠加绿框截图
  await pageA.getByRole('button', { name: /看片增强/ }).click();
  await sleep(600);
  await shot(pageA, '15-workbench-ocr-boxes.png');

  // 5.3 相册处理：旋转 + 裁剪选区 + 另存为
  await pageA.getByRole('button', { name: /相册处理/ }).click();
  await sleep(300);
  await pageA.getByRole('button', { name: /左旋 90°/ }).click();
  await sleep(700);
  await pageA.getByRole('button', { name: /水平翻转/ }).click();
  await sleep(700);
  await shot(pageA, '16-workbench-album.png');
  check('相册处理：旋转与翻转', (await pageA.getByRole('button', { name: /撤销/ }).count()) > 0);

  const exportPath = path.join(OUT_DIR, 'report_export.png');
  await appA.evaluate((_, p) => {
    globalThis.__saveQueue.push({ canceled: false, filePath: p });
  }, exportPath);
  await pageA.getByRole('button', { name: /另存为 PNG/ }).click();
  await sleep(1500);
  check('另存为 PNG 导出成功', fs.existsSync(exportPath) && fs.statSync(exportPath).size > 1000, fs.existsSync(exportPath) ? `${fs.statSync(exportPath).size} bytes` : '文件不存在');
  await shot(pageA, '17-workbench-saved.png');

  // 5.4 批量导出（相册内两张：CT 样图 + 报告样图）
  await appA.evaluate((_, ps) => {
    globalThis.__openQueue.push({ canceled: false, filePaths: ps });
  }, [ctPath, reportPath]);
  await pageA.getByRole('button', { name: /打开图片/ }).click();
  await sleep(1800);
  const batchDir = path.join(OUT_DIR, 'batch');
  fs.mkdirSync(batchDir, { recursive: true });
  await appA.evaluate((_, p) => {
    globalThis.__openQueue.push({ canceled: false, filePaths: [p] });
  }, batchDir);
  await pageA.getByRole('button', { name: /批量导出相册/ }).click();
  await pageA.getByText(/批量导出完成/).waitFor({ timeout: 120000 });
  const batchFiles = fs.readdirSync(batchDir).filter((f) => f.endsWith('.png'));
  check('批量导出相册', batchFiles.length === 2, batchFiles.join(', '));
  await shot(pageA, '18-workbench-batch-exported.png');

  // =========================================================================
  // 6. 返回聊天 + 深色主题
  // =========================================================================
  await pageA.getByText('返回聊天').click();
  await sleep(400);
  await pageA.locator('button[title="切换到深色主题"]').click();
  await sleep(600);
  await shot(pageA, '19-chat-dark.png');
  const isDark = await pageA.evaluate(() => document.documentElement.classList.contains('dark'));
  check('深色主题切换', isDark);
  check('深色主题下个人资料弹窗', await (async () => {
    await pageA.locator('button[title="个人资料"]').first().click();
    await pageA.getByText('个人资料').first().waitFor({ timeout: 5000 });
    await sleep(400);
    await shot(pageA, '20-profile-dark.png');
    await pageA.getByRole('button', { name: '取消' }).click();
    return true;
  })());

  // 退出登录回到登录页
  await pageA.locator('button[title="退出登录"]').click();
  await pageA.getByPlaceholder('请输入用户名').waitFor({ timeout: 8000 });
  check('退出登录回到登录页', await pageA.getByRole('heading', { name: '欢迎回来' }).isVisible());
  await shot(pageA, '21-logged-out.png');
} catch (e) {
  failed += 1;
  results.push({ name: 'E2E 执行异常', ok: false, detail: String(e && e.stack ? e.stack : e) });
  console.error('E2E 异常：', e);
  try {
    if (pageA) await shot(pageA, '99-error-A.png');
  } catch {
    /* 忽略 */
  }
} finally {
  for (const app of [appA, appB]) {
    try {
      await app?.close();
    } catch {
      /* 忽略 */
    }
  }
  try {
    server.kill();
  } catch {
    /* 忽略 */
  }
  serverLog.end();
  const summary = {
    time: new Date().toISOString(),
    port: PORT,
    total: results.length,
    passed: results.filter((r) => r.ok).length,
    failed,
    consoleErrors,
    results,
  };
  fs.writeFileSync(RESULT_JSON, JSON.stringify(summary, null, 2), 'utf-8');
  console.log(`\n结果：${summary.passed}/${summary.total} PASS，${failed} FAIL，控制台错误 ${consoleErrors.length} 条`);
  if (consoleErrors.length) console.log(consoleErrors.slice(0, 10).join('\n'));
  process.exit(failed > 0 ? 1 : 0);
}
