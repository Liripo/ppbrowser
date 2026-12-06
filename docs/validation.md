# Validation — 2026-12-05

## 0.1.0 发布前验证（2026-12-06）

`npm run build`、19 项前端单元测试、28 项 Rust 测试和 27 项 Chromium 交互回归通过。Rust 的三项真实公开数据测试默认忽略，已分别完成缓存与读取验证。发布版本检查确认 npm、Tauri 和 Rust 应用版本均为 `0.1.0`；两个 GitHub Actions 工作流通过 actionlint 检查。

## 缓存打开不重复计算 SHA-256（2026-12-06）

缓存状态查询和打开示例改为只读取文件元数据，检查文件存在、类型和大小。新下载的临时文件仍校验长度与 SHA-256，通过后才保存到缓存。

回归测试 `existing_cache_does_not_require_download_checksum` 在修改前因重新校验已有缓存而失败，修改后通过。缓存测试继续覆盖重复打开、下载中断、截断文件和同长度错误下载，确保首次下载仍校验内容。PBMC68K、COVID-19 和 Visium 三项真实示例读取与缓存复用测试均通过。

## COVID-19 肺图谱接入（2026-12-06）

新增 [Melms et al., Nature, 2021](https://www.nature.com/articles/s41586-021-03569-1) 的 [CELLxGENE H5AD](https://cellxgene.cziscience.com/collections/e4c9ed14-e560-4900-a3bf-b0f8d2ce6a10)。固定版本 `1792df55-7cfe-4564-afcf-4bb3ffb73bc0`，501,862,578 bytes，SHA-256 为 `9069f88efdd4d01c968d3b599330ae38f31b6a0647c44dfc38eccc7c3955e244`。文件保留 116,313 个细胞核、33,523 个基因与 `X_UMAP`。分类包含 `cell_type`、`cell_type_fine`、`disease`、`donor_id`、`sex`，数值列包含 `age`。基因索引是 Ensembl ID，例如 SFTPC 对应 `ENSG00000168484`。文件没有 `leiden`、`n_genes`。

首页保留 PBMC68K 和 Visium，新增 COVID-19 卡片及独立缓存状态，打开后进入细胞探索并按 `cell_type` 着色。缓存文件使用同一系统目录中的 `ppbrowser/examples/covid19-lung.h5ad`。下载超时设为 30 分钟以支持较大的文件。

`npm run build`、14 项前端单元测试、27 项 Rust 测试和受影响的 3 项浏览器回归通过。真实数据测试确认 UMAP、分类、年龄、单基因表达读取及缓存复用。Windows 桌面验证通过真实 IPC 打开缓存文件，读取 116,313 个 UMAP 点位，确认示例被识别为应用管理的缓存。截图位于 `test-results/desktop/covid19-lung.png`。1080 × 720 下日夜模式的三个示例均完整可见。

## ppBrowser 页面改版

按后续反馈精简首页：取消首页顶栏、状态栏、词义页脚与介绍段落。标识改为小写 p 形细胞膜与浅绿细胞核，保留钴蓝配色。页面称为“细胞探索”，工具统一称为 Lasso。

| 检查 | 本次结果 |
|---|---|
| `npm run build` | TypeScript 与 Vite 生产构建通过 |
| `npm test` | 12 项单元测试通过 |
| 浏览器 E2E | 8 项流程通过：预览动效与拖动、双示例与来源链接、独立缓存状态与对应工作区、最近文件与空间属性探测、路由与历史、对齐保存后打开、10 万点交互与导出、100 万点交互 |
| `cargo test --workspace --offline` | 16 项测试通过，覆盖 dense / CSR / CSC、旧版数据、数值分组、空间属性探测、只读保存、切片与缓存；真实公开数据测试默认忽略 |
| 真实示例与缓存复用 | PBMC68K 的 65,877 × 33,939 元数据、t-SNE / celltype / CD3D 表达，以及 Visium 的 2,688 × 18,078 元数据、空间点位与切片均通过；两份缓存的长度、SHA-256 与重复打开不重新下载均验证通过 |
| 空间参数栏调整后回归 | 重跑受影响的 10 万点与空间导出流程通过；1080 × 760 下断言导出按钮在可见视口内 |
| 图像与图标 | 已检查 1440px 和 1080px 首页、细胞探索及空间对齐截图；通过 Tauri CLI 生成新的 PNG / ICO / ICNS 图标 |

页面截图按测试名称分别保存在 `test-results/` 下，包括首页、双示例、细胞探索、空间对齐与百万点验证；桌面截图使用 `test-results/desktop/`。运行输出不纳入源文件。自动化截图启用减少动效设置。包名、应用 identifier、最近文件存储键与对齐导出格式统一使用 ppbrowser 命名。

PBMC68K 使用 scVelo 公开文件 `https://ndownloader.figshare.com/files/27686886`，123,707,283 bytes，SHA-256 为 `c93b1ccad909b6a41539a57975737bd946ea1becce066c250aca129d8dfa26fb`；Visium 为 329,316,778 bytes，SHA-256 为 `3571e6b84dd32c73ece8ae0bebbd4758e77c6fdd321b2bbe0d4ffa8ed56e1cbe`。应用与真实数据测试共用系统缓存下的 `ppbrowser/examples/`。下载写入临时 `.part` 文件，校验后原子保存；错误、截断或损坏下载不会成为可用缓存。PBMC 不带 spatial，用于细胞探索。CSR 基因读取直接切取每行对应范围，避免反复跳过前面的数据；旧版复合表的单列内存读取上限为 128 MB。

## SpatialScape 文档检查

已阅读 [交互](https://mictott.github.io/spatialscape/docs/guide/viewer)、[架构](https://mictott.github.io/spatialscape/docs/reference/architecture) 与 [示例复现](https://mictott.github.io/spatialscape/docs/guide/examples)。值得借鉴空间 / UMAP 联动、共享图例、ROI 与选择导出。SpatialScape 先构建静态 Zarr bundle；其处理后示例下载的 Zenodo 记录仍为占位，ppBrowser 本次没有改用该数据链路。

本次验证为 Chrome / SwiftShader 浏览器预览；桌面安装包未重新生成，以下桌面验证记录属于改版前基线。

## 改版前桌面基线

当前主项目：Tauri 2 + React 19 + shadcn/ui + regl-scatterplot 1.16.0，三个 React Router 路由：`/`、`/explore`、`/alignment`。

| 检查 | 结果 |
|---|---|
| `npm run build` | TypeScript 与生产构建通过，页面分包 |
| `npm test` | 4 项几何、变换预览、二进制数据校验测试通过 |
| `cargo test -p ppbrowser-data` | 2 项测试通过，覆盖真实 dense / CSR / CSC h5ad、行映射、分类缺失、表达、只读与导出矩阵 |
| `npm run test:e2e` | 3 项流程通过：三个路由 / 刷新 / 前进后退，10 万点 Hover / 过滤 / 基因 / 空间导出，100 万点 Hover / 平移 / 滚轮和按钮缩放 / 套索 |
| `tests/desktop/smoke.mjs` | 开发版与 Windows 发行版均通过真实 h5ad → Rust → 二进制 IPC → WebGL → 细胞条码 Hover；表达和 spatial 可用；源文件 SHA-256 不变 |
| `tests/desktop/large-scatter.mjs` | Windows 发行版 WebView2 中百万点 Worker 索引、Hover、缩放、空间路由和历史通过，无 JS / CSP 错误 |
| `npm run package -- --bundles nsis` | 成功生成 Windows x64 安装包 |
| macOS | 配置 Apple Silicon / Intel CI 构建，当前机器未执行 macOS 构建或验证 |

安装包路径为 `target/release/bundle/nsis/ppbrowser_0.1.0_x64-setup.exe`。新版首页已在 1440 和 1080 像素宽度下检查，Windows 发行版已验证应用标题、本地切片图、演示页签和最近 h5ad 文件的读取。

浏览器 E2E 使用 Chrome + SwiftShader 验证功能；Windows 发行版使用本机 WebView2。上述结果不代表不同显卡、macOS WebView 或真实超大数据的帧率及内存基准。当前没有给出 FPS 或内存性能承诺。

截图包含白色首页、1080px 首页、细胞探索、空间对齐、百万点和实际桌面 h5ad。首页的组织图为 10x Genomics 公开 Visium 小鼠脑切片（CC BY 4.0）；探索页的 PBMC 与空间对齐测试中的组织参考图为明确标记的合成数据。桌面 h5ad 截图来自测试生成的真实 HDF5 文件。
