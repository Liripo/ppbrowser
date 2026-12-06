"""Summarize recorded samples without dropping slow runs or outliers."""
import json
from pathlib import Path
import sys
from benchmark import summary

root = Path(sys.argv[1] if len(sys.argv) > 1 else "results/windows")
data = json.loads((root / "results.json").read_text(encoding="utf-8"))
hardware = json.loads((root / "hardware.json").read_text(encoding="utf-8")) if (root / "hardware.json").exists() else {}
combined = {}
for count in (100_000, 1_000_000):
    runs = [r for r in data["runs"] if r["points"] == count]
    if not runs:
        continue
    stages = {}
    for name in ("hover", "pan", "zoom"):
        samples = [x for r in runs for x in r["stages"][name]["latencies_ms"]]
        frames = [f for r in runs for f in r["stages"][name]["frames"] if "drawn on the GPU" in f["path"] and "unchanged" not in f["path"]]
        stages[name] = {"input_idle": summary(samples), "native_gpu_frames": summary([f["total_ms"] for f in frames]),
                        "native_paint": summary([f["paint_ms"] for f in frames])}
    memory = {}
    for phase in ("memory_loaded", "memory_after_interaction"):
        memory[phase] = {k: [round(r[phase]["memory"][k] / 1048576, 2) for r in runs]
                         for k in ("working_set_bytes", "private_bytes", "peak_working_set_bytes", "heap_alloc_bytes", "heap_sys_bytes")}
    combined[str(count)] = {"runs": len(runs), "stages": stages, "memory_mib": memory}
(root / "summary.json").write_text(json.dumps(combined, ensure_ascii=False, indent=2), encoding="utf-8")

positive_runs = [r for r in data["runs"] if r["points"]]
first = positive_runs[0]
capture = first["screenshots"]["hover"]
rounds = len([r for r in positive_runs if r["points"] == first["points"]])
samples = data["environment"]["samples"]
lines = ["# MyGo 散点图基准测试", "", f"测试日期：{data['environment']['date'][:10]}。原版 `mygo-native-ui/ui/scatter`，全部点位参与，无抽样、无绘图算法改动。", "",
         "## 测试环境", "", f"- CPU：{hardware.get('cpu', data['environment']['processor'])}，{hardware.get('physical_cores', '未知')} 核 / {data['environment']['logical_cpus']} 线程。",
         f"- GPU：{hardware.get('gpu', '见 hardware.json')}；驱动 {hardware.get('gpu_driver', '')}。",
         f"- {hardware.get('os', data['environment']['platform'])} {hardware.get('os_version', '')}；桌面 {hardware.get('desktop_pixels', '见硬件记录')}；{first['memory_loaded']['go']}；MyGo v0.11.1；mygo-native-ui v0.4.0。",
         f"- 请求窗口 1280×820 DIPs，实际内容尺寸保存在 results.json；截图 {capture['width']}×{capture['height']} 像素。",
         f"- GOMAXPROCS={first['memory_loaded']['gomaxprocs']}，默认帧同步，MYGO_FRAME_STATS=all；临时置顶确保可见。", "",
         "## 方法与限制", "",
         f"每个点数使用 {rounds} 个独立新进程，先预热，再对 Hover、平移、缩放各记录 {samples} 次输入，共每项 {rounds*samples} 次。数据由固定种子生成，100 万点的前 10 万点与小数据集一致。",
         "",
         "输入经 MyGo 官方 automation 插件送入真实原生窗口，计时从发送 input 到 idle 返回，包含本机 IPC、线程调度和帧同步；这是输入至窗口空闲的测试耗时，并非鼠标到屏幕发光的延迟。idle 内部以 5 ms 间隔检查。noop 空闲调用的原始样本也保留，未从结果中相减。",
         "",
         "原生帧耗时来自 MyGo 逐帧日志，包含 build/layout/paint/present。仅统计真正更新 GPU 呈现的帧，排除 unchanged；Hover 在最近点不变时可不重绘。它不是单独的 GPU 执行时间，也不是仅空间索引查询的耗时。截图捕获、按钮操作和初次编译/窗口初始化不计入交互样本。",
         "",
         "该 scatter 用 CPU 多核光栅化点位并缓存位图；MyGo 将位图、文本及 UI 交给 GPU 呈现。平移和缩放会重建位图。这里验证的是该现成组件的实现，不能推导出 MyGo 自定义 GPU 散点渲染器的上限。合成数据也不能覆盖所有真实 UMAP 分布或极端密集点的拾取成本。",
         "",
         "## 合并结果", "", "单位 ms；P50 为中位数，P95 保留慢样本。", "",
         "| 点数 | 操作 | 输入→空闲 P50 | P95 | 原生呈现帧 P50 | P95 |", "|---|---|---:|---:|---:|---:|"]
names = {"hover":"Hover", "pan":"平移", "zoom":"缩放"}
for count, v in combined.items():
    for name, stage in v["stages"].items():
        rpc, frame = stage["input_idle"], stage["native_gpu_frames"]
        lines.append(f"| {int(count):,} | {names[name]} | {rpc['p50_ms']:.1f} | {rpc['p95_ms']:.1f} | {frame['p50_ms']:.1f} | {frame['p95_ms']:.1f} |")
lines += ["", "## 每轮结果", "", "10 万点第二轮波动较大，以下完整保留，未剔除或用最好一轮代替。当前桌面不是专用基准环境。", "",
          "| 点数 | 轮次 | Hover P50 / P95 | 平移 P50 / P95 | 缩放 P50 / P95 |", "|---|---:|---:|---:|---:|"]
for r in data["runs"]:
    if not r["points"]: continue
    row = [f"{r['points']:,}", str(r["repeat"])]
    for name in names:
        s=r["stages"][name]["input_idle"]
        row.append(f"{s['p50_ms']:.1f} / {s['p95_ms']:.1f}")
    lines.append("| " + " | ".join(row) + " |")
lines += ["", "## 内存", "", "单位 MiB，每格为两轮快照范围。进程工作集包括当前驻留内存；私有提交包括尚未驻留的提交，不能把两项相加。Go 堆是其中一部分。未单独测量 GPU 显存。未强制 GC。", "",
          "| 点数 | 加载后工作集 | 交互后工作集 | 交互后私有提交 | 交互后 Go 堆已分配 |", "|---|---:|---:|---:|---:|"]
def span(values):
    return f"{min(values):.1f}–{max(values):.1f}"
for count,v in combined.items():
    before=v["memory_mib"]["memory_loaded"]
    after=v["memory_mib"]["memory_after_interaction"]
    lines.append(f"| {int(count):,} | {span(before['working_set_bytes'])} | {span(after['working_set_bytes'])} | {span(after['private_bytes'])} | {span(after['heap_alloc_bytes'])} |")
baseline=next((r for r in data["runs"] if r["points"]==0),None)
if baseline:
    lines += ["", f"空数据窗口加载后工作集：{baseline['memory_loaded']['memory']['working_set_bytes']/1048576:.1f} MiB。初次窗口与字体/渲染器启动可能有更高瞬时峰值，峰值和每轮快照在 JSON 中保留。"]
lines += ["", "## 观察与技术判断", "",
          "- 两个规模的 Hover 均显示真实细胞标签、分类和坐标；截图见 hover-100000.png 与 hover-1000000.png。百万点 Hover 的中位数接近 17 ms，缓存与网格索引有效。",
          "- 两个规模的中键平移、滚轮缩放均更新画布；原始 fit/pan/zoom 截图和哈希验证保留。百万点的平移/缩放主要耗时在 paint（包含 CPU 散点位图重绘），多数更新约 70–80 ms，尚不适合流畅连续探索。",
          "- 现成组件适合原型及较小数据；要把百万点作为正式体验，应另做 GPU 点实例化，或在拖动过程中复用/变换位图并在停止后重绘，再以同一协议复测。此 demo 没有把这些后续优化混入基线。",
          "- 当前结论只来自 Windows 本机；没有 macOS 实测结果。", "",
          "## 复现", "", "在 demo 目录执行 `./bench.ps1`；需要 Go 1.27.3+ 与 Python 3.10+。脚本优先使用上层 .tools 中已校验的便携 Go，也可使用 PATH 中的 Go。运行时将短暂显示置顶测试窗口，测试完成后退出。", "",
          "- results.json：环境、逐次延迟、逐帧分段和每轮快照。",
          "- frames-*.log：未裁剪 MyGo 逐帧日志。",
          "- summary.json：由 scripts/report.py 从完整样本生成。",
          "- hardware.json：硬件与操作系统记录。", "",
          "![百万点 Hover](hover-1000000.png)", ""]
(root / "REPORT.md").write_text("\n".join(lines), encoding="utf-8")
print(json.dumps(combined, ensure_ascii=False, indent=2))
