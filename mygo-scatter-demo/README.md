# MyGo Scatter Lab

独立的原生散点性能 demo，与主项目的 Tauri 代码分开存放。固定依赖 MyGo v0.11.1、mygo-native-ui v0.4.0，使用原版 `ui/scatter`，保留全部 10 万 / 100 万点。

## 运行

```powershell
./run.ps1
./run.ps1 -Points 1000000
```

需要 Go 1.27.3+。脚本优先使用项目 `.tools` 里的便携 Go 1.27.4，也可使用 PATH 中的 Go。已构建可执行文件在 `bin/scatter-lab.exe`，它没有链接自动化接口。

macOS 可在本目录 `go run . -points 1000000`；当前进程工作集和私有提交的采集仅实现了 Windows，其他平台仍显示 Go 堆指标。macOS 尚未实测。

## 操作

- Hover 查看细胞编号、分群和坐标。
- 中键拖动或 Space + 拖动平移，滚轮围绕鼠标缩放。
- 左键框选，Alt + 拖动套索，Shift 追加，Esc 清除。
- 顶部切换数据规模；“适应画布”重置状态，“刷新内存”读取当前快照。

使用固定随机种子的合成坐标与细胞标签；100 万点的前 10 万点与小数据集相同。没有 h5ad 加载和生物学分析。

## 基准测试

```powershell
./bench.ps1 -Samples 80 -Rounds 2
```

另需 Python 3.10+，无第三方 Python 依赖。测试二进制通过 `e2e` build tag 链接官方 MyGo automation 插件，每次测试仅在 `127.0.0.1` 的临时端口监听，退出即关闭。测试窗口临时置顶，避免测到被完全遮挡后的后台呈现路径。仅用于本机开发测试。

记录输入至窗口空闲的耗时、原生 GPU 呈现帧的各阶段耗时、工作集、私有提交和 Go 堆。该输入耗时包括 IPC 与帧同步，不是鼠标到屏幕发光的延迟；不将它换算成实测屏幕 FPS。GPU 显存未单独计入。

完整结果见 [Windows 测试报告](results/windows/REPORT.md)，包含两轮各 80 个样本、原始逐帧日志、JSON 数据与截图。

## 实现与验证

`go test ./...` 检查数据前缀可重复、点数切换与内存按钮。UI 验证另由真实窗口基准完成，截图与变换检查保存在结果中。

原版 scatter 在 CPU 多核光栅化散点并缓存位图，Hover 使用网格索引；窗口由 MyGo GPU 渲染。平移、缩放会重建位图，本 demo 没有修改或掩盖这个实现。
