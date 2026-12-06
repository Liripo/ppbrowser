# 开发 ppBrowser

功能、数据格式和代码目录见[应用与数据参考](reference.md)。版本发布步骤见[构建与发布](releasing.md)。

## 启动桌面开发环境

安装 Node.js 24 LTS、Rust stable、CMake 和本机 C/C++ 编译器。

按系统安装依赖：

- Windows：安装 Visual Studio C++ Build Tools 和 WebView2。
- macOS：安装 Xcode Command Line Tools。
- Linux：安装 GTK、WebKitGTK 和打包依赖。依赖列表见[桌面构建工作流](../.github/workflows/desktop.yml)。

HDF5 和 zlib 使用静态编译，不需要另行安装 Python 或 HDF5。

在项目根目录运行：

```powershell
	npm ci
	npm run desktop
```

`npm run desktop` 启动 Vite 和 Tauri。

只预览网页时，运行：

```powershell
	npm run dev
```

网页预览支持合成演示。本地 h5ad 文件选择和读取需要桌面版。

## 运行验证

在项目根目录运行：

```powershell
	npm run build
	npm test
	cargo test -p ppbrowser-data
	cargo test -p ppbrowser --lib
	npm run test:e2e
```

E2E 默认使用本机 Chrome。CI 使用 Playwright Chromium。测试覆盖真实 WebGL 的十万点与百万点交互，包括 Hover、平移、滚轮和按钮缩放、Lasso、分群、基因着色、组织图像拖动及 JSON 导出。自动化使用软件 WebGL，验证功能，不代表目标显卡的性能结果。

Rust 测试创建 dense、CSR 和 CSC h5ad，验证表达读取、无效点行映射、缺失分类、矩阵与源文件不变。已完成的验证见[验证记录](validation.md)。

### 验证真实示例

运行默认忽略的公开数据测试：

```powershell
	cargo test -p ppbrowser --lib public_example_download_cache_and_real_reader -- --ignored
	cargo test -p ppbrowser --lib public_covid_download_cache_and_real_reader -- --ignored
	cargo test -p ppbrowser --lib public_visium_download_cache_and_real_reader -- --ignored
```

测试与应用共用[示例缓存](reference.md#示例数据)，缓存缺失时才下载。测试校验真实坐标、表达值、缓存复用和源文件内容不变。

### 验证 Windows 桌面链路

生成测试文件，并通过 WebView2 调试端口启动桌面版：

```powershell
	cargo run -p ppbrowser-data --example make_fixture -- .tools/test-data.h5ad
	$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9223'
	npm run desktop
```

在另一个终端运行：

```powershell
	node tests/desktop/smoke.mjs .tools/test-data.h5ad
```

验证打包后的 Windows 发行程序时，使用独立的 WebView2 调试端口运行 `tests/desktop/large-scatter.mjs`，并通过 `CDP_URL` 指定端口。该脚本验证百万点索引、Hover、缩放和路由历史。

浏览器截图保存在 Playwright 的独立测试输出路径，桌面截图写入 `test-results/desktop/`。运行输出不纳入源文件。

## 构建安装包

在目标操作系统上运行：

```powershell
	npm run package
```

指定安装包格式时，运行对应命令：

- Windows：`npm run package -- --bundles nsis`。
- macOS：`npm run package -- --bundles dmg`。
- Linux：`npm run package -- --bundles appimage`。

本机默认产物位于 `target/release/bundle/`。CI 构建目标、版本更新、标签发布和签名配置见[构建与发布](releasing.md)。
