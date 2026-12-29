# -*- coding: utf-8 -*-
"""PBKDF2 同步/异步事件循环阻塞基准：并发注册期间测量 ping→pong 延迟。"""
import os
import sys
import time
import socket
import subprocess
import concurrent.futures

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
sys.path.insert(0, os.path.abspath(os.path.join(ROOT, '..', 'MedChat_Test')))
from proto_probe import MedChatProbe  # noqa: E402

PORT = 19631
NODE = r'C:\Users\kkkaxin\.workbuddy\binaries\node\versions\22.23.4-6\node.exe'
TAG = sys.argv[1] if len(sys.argv) > 1 else 'run'


def start_server(data_dir):
    os.makedirs(data_dir, exist_ok=True)
    log = open(os.path.join(data_dir, 'server.log'), 'w', encoding='utf-8')
    p = subprocess.Popen(
        [NODE, '--disable-warning=ExperimentalWarning',
         os.path.join(ROOT, 'packages', 'server', 'dist', 'index.js'),
         '--server', '-p', str(PORT), '--data-dir', data_dir],
        cwd=ROOT, stdout=log, stderr=subprocess.STDOUT,
    )
    for _ in range(60):
        try:
            s = socket.create_connection(('127.0.0.1', PORT), timeout=0.3)
            s.close()
            return p, log
        except OSError:
            time.sleep(0.15)
    raise RuntimeError('server did not start')


def register_worker(i):
    p = MedChatProbe(port=PORT, timeout=15)
    t0 = time.time()
    try:
        ok = p.register(f'bench_{TAG}_u{i}', 'Pass@12345', role='patient', sec_answer='ans')
        return (bool(ok and ok.get('success')), time.time() - t0)
    finally:
        p.close()


def ping_watcher(stop_flag, latencies):
    p = MedChatProbe(port=PORT, timeout=3)
    try:
        while not stop_flag.is_set():
            t0 = time.time()
            p.send({'type': 'ping'})
            m, _ = p.recv_until(lambda x: x.get('type') == 'pong', timeout=2.0)
            if m:
                latencies.append((time.time() - t0) * 1000)
            else:
                latencies.append(2000.0)
    finally:
        p.close()


def main():
    data_dir = os.path.join(ROOT, 'tests', 'artifacts', f'bench_{TAG}')
    import shutil
    shutil.rmtree(data_dir, ignore_errors=True)
    srv, log = start_server(data_dir)
    stop_flag = concurrent.futures.Event() if hasattr(concurrent.futures, 'Event') else __import__('threading').Event()
    latencies = []
    try:
        import threading
        watcher = threading.Thread(target=ping_watcher, args=(stop_flag, latencies), daemon=True)
        watcher.start()
        time.sleep(0.2)

        t0 = time.time()
        with concurrent.futures.ThreadPoolExecutor(max_workers=15) as ex:
            results = list(ex.map(register_worker, range(15)))
        elapsed = time.time() - t0
        stop_flag.set()
        watcher.join(timeout=3)

        ok = sum(1 for r in results if r[0])
        latencies.sort()
        p95 = latencies[int(len(latencies) * 0.95)] if latencies else -1
        print(f'[{TAG}] 15 concurrent register: {ok}/15 OK, wall={elapsed*1000:.0f}ms, '
              f'ping p95={p95:.1f}ms, ping max={max(latencies):.1f}ms, samples={len(latencies)}')
    finally:
        srv.terminate()
        try:
            srv.wait(timeout=5)
        except Exception:
            srv.kill()
        log.close()
        shutil.rmtree(data_dir, ignore_errors=True)


if __name__ == '__main__':
    main()
