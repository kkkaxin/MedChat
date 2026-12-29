#!/usr/bin/env node
import { join, resolve } from 'node:path';
import { Constants } from '@medchat/protocol';
import { log, timestamp } from './log';
import { ChatServer } from './server';

interface CliArgs {
  server: boolean;
  port: number;
  dataDir: string;
}

function parseArgs(argv: string[]): CliArgs {
  let server = false;
  let port: number = Constants.DEFAULT_PORT;
  let dataDir = process.env.MEDCHAT_DATA_DIR || join(process.cwd(), Constants.DB_FOLDER_NAME);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--server' || arg === '-s') {
      server = true;
    } else if ((arg === '--port' || arg === '-p') && i + 1 < argv.length) {
      const parsed = Number(argv[++i]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) port = parsed;
    } else if (arg === '--data-dir' && i + 1 < argv.length) {
      dataDir = resolve(argv[++i]);
    }
  }
  return { server, port, dataDir };
}

function printUsage(): void {
  process.stdout.write(
    [
      'MedChat Server (Node.js / TypeScript)',
      '用法:',
      '  node dist/index.js --server [-p 端口] [--data-dir 数据目录]',
      '',
      '说明:',
      '  桌面客户端已迁移至 Electron（apps/desktop），服务端仅保留 --server 模式。',
      '',
    ].join('\n'),
  );
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args.server) {
    printUsage();
    process.exit(0);
  }

  log('================================================');
  log('   MedChat Server v3.2  -  远程问诊服务器');
  log('================================================');
  log(`   监听端口: ${args.port}`);
  log(`   启动时间: ${timestamp()}`);
  log('------------------------------------------------');
  log('   终端日志: 实时显示用户上线/消息/文件/下线');
  log('   按 Ctrl+C 停止服务器');
  log('================================================');

  const server = new ChatServer({ port: args.port, dataDir: args.dataDir });
  try {
    await server.start();
  } catch (e) {
    log(`[错误] 无法启动服务器，端口 ${args.port} 可能被占用! (${(e as Error).message})`);
    process.exitCode = 1;
    return;
  }
  log('[系统] 服务器已就绪，等待客户端连接...');
  log('');

  const shutdown = (): void => {
    log('[系统] 服务器正在停止...');
    server.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGBREAK', shutdown);
}

main().catch((e) => {
  log(`[错误] 未捕获异常: ${(e as Error).stack ?? String(e)}`);
  process.exit(1);
});
