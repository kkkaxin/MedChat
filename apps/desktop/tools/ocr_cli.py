#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MedChat 影像工作台 OCR 命令行（CPU 推理）

依赖：
    pip install rapidocr_onnxruntime
    （自动携带 onnxruntime / opencv-python，纯 CPU 可运行，无需 GPU）

用法：
    python ocr_cli.py --image report.png [--image slice2.png ...]

输出（UTF-8 JSON，写入 stdout）：
    {
      "ok": true,
      "engine": "RapidOCR(onnxruntime, CPU)",
      "elapsed_ms": 1234,
      "results": [
        {
          "file": "D:/.../report.png",
          "ok": true,
          "width": 760, "height": 320,
          "elapsed_ms": 800,
          "items": [{"text": "...", "score": 0.92, "box": [[x,y],...4点]}],
          "text": "按行合并后的全文"
        }
      ]
    }
异常时输出 {"ok": false, "error": "..."}，进程退出码仍为 0，便于调用方统一解析。
"""
import argparse
import json
import os
import sys
import time


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))
    sys.stdout.flush()


def _is_ascii_word(ch):
    return bool(ch) and (ch.isascii() and (ch.isalnum() or ch in "+-./:%"))


def group_lines(items):
    """把检测框按阅读顺序合并为多行文本：先按行聚类（y 中心接近），行内按 x 排序。"""
    if not items:
        return ""
    boxes = []
    for idx, it in enumerate(items):
        pts = it.get("box") or []
        if len(pts) < 4:
            continue
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        x0, x1 = min(xs), max(xs)
        y0, y1 = min(ys), max(ys)
        boxes.append({
            "idx": idx,
            "text": it.get("text", ""),
            "x0": x0, "x1": x1, "y0": y0, "y1": y1,
            "yc": (y0 + y1) / 2.0,
            "h": max(1.0, y1 - y0),
        })
    if not boxes:
        return "\n".join(it.get("text", "") for it in items)

    # 按 y 中心排序后聚类成行
    boxes.sort(key=lambda b: (b["yc"], b["x0"]))
    lines = []
    for b in boxes:
        placed = False
        for line in lines:
            # 与行的平均高度比较，中心距小于 0.6 倍行高视为同一行
            ref_h = max(line["h"], b["h"])
            if abs(b["yc"] - line["yc"]) <= 0.6 * ref_h:
                line["items"].append(b)
                line["yc"] = sum(i["yc"] for i in line["items"]) / len(line["items"])
                line["h"] = max(line["h"], b["h"])
                placed = True
                break
        if not placed:
            lines.append({"yc": b["yc"], "h": b["h"], "items": [b]})

    lines.sort(key=lambda ln: ln["yc"])
    out_lines = []
    for line in lines:
        row = sorted(line["items"], key=lambda b: b["x0"])
        text = ""
        prev = None
        for b in row:
            cur = b["text"].strip()
            if not cur:
                continue
            if prev is not None:
                # 两个文本框间距较大时补空格；英文/数字相邻时也补空格
                gap = b["x0"] - prev["x1"]
                if gap > 0.45 * max(prev["h"], b["h"]) or (
                        _is_ascii_word(prev["text"][-1]) and _is_ascii_word(cur[0])):
                    text += " "
            text += cur
            prev = b
        if text:
            out_lines.append(text)
    return "\n".join(out_lines)


def main():
    ap = argparse.ArgumentParser(description="MedChat OCR CLI (CPU)")
    ap.add_argument("--image", action="append", required=True, help="待识别图片路径，可重复传入")
    args = ap.parse_args()

    files = [os.path.abspath(p) for p in args.image]

    try:
        import rapidocr_onnxruntime  # noqa: F401
        from rapidocr_onnxruntime import RapidOCR
    except Exception as exc:  # 依赖缺失
        emit({
            "ok": False,
            "error": "未安装 rapidocr_onnxruntime：%s（请执行 pip install rapidocr_onnxruntime）" % exc,
            "results": [],
        })
        return 0

    t_all = time.time()
    try:
        engine = RapidOCR()
    except Exception as exc:
        emit({"ok": False, "error": "OCR 模型加载失败：%s" % exc, "results": []})
        return 0

    results = []
    for path in files:
        item = {"file": path, "ok": False}
        if not os.path.isfile(path):
            item["error"] = "文件不存在"
            results.append(item)
            continue
        t0 = time.time()
        try:
            raw, _elapse = engine(path)
        except Exception as exc:
            item["error"] = "识别失败：%s" % exc
            results.append(item)
            continue

        items = []
        for r in (raw or []):
            try:
                box, text, score = r[0], r[1], r[2]
                score = float(score)
            except Exception:
                continue
            if not text:
                continue
            pts = []
            for p in box:
                try:
                    pts.append([round(float(p[0]), 1), round(float(p[1]), 1)])
                except Exception:
                    pass
            if len(pts) < 4:
                continue
            items.append({"text": str(text), "score": round(score, 4), "box": pts})

        item["ok"] = True
        item["items"] = items
        item["text"] = group_lines(items)
        item["elapsed_ms"] = int((time.time() - t0) * 1000)
        results.append(item)

    emit({
        "ok": True,
        "engine": "RapidOCR(onnxruntime, CPU)",
        "elapsed_ms": int((time.time() - t_all) * 1000),
        "results": results,
    })
    return 0


if __name__ == "__main__":
    sys.exit(main())
