# 应用与数据参考

ppBrowser 是面向单细胞与空间转录组数据的本地桌面浏览器。桌面应用使用 Tauri 2、React、TypeScript、shadcn/ui 和 regl-scatterplot。Rust 的 `anndata` 和 `anndata-hdf5` 读取 h5ad，分类标注支持显式保存。

开发命令见[开发 ppBrowser](development.md)。

## 功能

应用使用 React Router 的哈希路由。首页、细胞探索和空间对齐分别对应 `/`、`/explore` 和 `/alignment`。打包后刷新不需要服务器路径回退。数据说明位于工具面板。

应用支持以下功能：

- 首页在桌面窗口的同一屏内提供工作区入口、示例数据和最近文件。右侧预览可在 Visium 3D UMAP 与 H&E 切片点阵之间切换。预览支持拖动、分区悬停和系统减少动态效果设置。
- 首页、细胞探索和空间对齐共用日夜模式。首次打开默认白天，切换偏好保存在本机。
- 应用自动发现二维数值 `obsm`、分类和数值型 `obs`。默认优先显示空间坐标，其次是 UMAP。细胞探索支持分群过滤、自定义分群颜色、连续色阶、Hover、平移缩放和显示设置。
- 基因面板支持单基因表达、自定义基因集、粘贴，以及 CSV、TSV 和 TXT 导入。Mean 按细胞计算已匹配基因在 `X` 中的算术平均值。
- Lasso 和矩形选区可添加到新的 `obs` 分类列。编辑先保存在草稿中，离开时会提示。桌面版可另存新 h5ad，或确认后更新当前本地文件。公开示例通过另存保存标注。
- 基因搜索按需读取 `X` 的单列表达值着色，支持 dense、CSR 和 CSC。应用保留原始存储值，不执行归一化或差异表达分析。
- 空间对齐页支持组织图像导入、分组或数值着色、点径和透明度调整、平移、等比缩放、顺时针旋转和水平翻转。**重置**恢复初始点位和视图。对齐后的坐标可保存为新的 h5ad，也可导出 JSON 变换参数。

## 示例数据

首页提供以下公开 h5ad 示例，并显示各自的缓存状态、下载进度和来源：

- [PBMC68K](https://scvelo.readthedocs.io/en/stable/scvelo.datasets.pbmc68k.html) 是 scVelo 发布的全量处理版。文件包含 65,877 个质控后细胞、33,939 个基因、t-SNE 和细胞类型注释，约 123.7 MB。示例直接进入细胞探索，保留文件中的全部细胞。原始实验见 [Zheng et al., 2017](https://www.nature.com/articles/ncomms14049)。数据与许可见 [10x Genomics PBMC68K 数据集](https://www.10xgenomics.com/datasets/fresh-68-k-pbm-cs-donor-a-1-standard-1-1-0)。
- [COVID-19 人肺组织](https://cellxgene.cziscience.com/collections/e4c9ed14-e560-4900-a3bf-b0f8d2ce6a10) 来自 [Melms et al., Nature, 2021](https://www.nature.com/articles/s41586-021-03569-1)。CELLxGENE 处理版包含 116,313 个细胞核、33,523 个基因和 `X_UMAP`，约 501.9 MB。示例进入细胞探索，默认按 `cell_type` 着色。`obs` 保留多级细胞类型、疾病、供体、年龄和性别注释，没有 `leiden`、`n_genes`。基因索引使用 Ensembl ID。数据按 [CC BY 4.0](https://cellxgene.cziscience.com/docs/032__Contribute%20and%20Publish%20Data) 发布。
- [Visium 小鼠脑 H&E 切片](https://squidpy.scverse.org/en/latest/notebooks/tutorials/tutorial_visium_hne.html) 包含 2,688 个空间测序点、18,078 个基因和内嵌组织切片，约 329.3 MB。示例直接进入空间对齐并自动叠加点位。原始样本与许可见 [10x Genomics 小鼠脑数据集](https://www.10xgenomics.com/datasets/mouse-brain-section-coronal-1-standard-1-1-0)。

下载完成时，应用校验文件长度与 SHA-256。已有缓存只检查文件存在及大小，显示缓存状态和打开示例时不再计算 SHA-256，离线可用。细胞探索和空间对齐的空工作区入口分别使用 PBMC68K 和 Visium。数据内容与缓存复用由[真实示例测试](development.md#验证真实示例)验证。

应用与真实示例测试共用系统缓存下的 `ppbrowser/examples/`。Visium 文件的缓存路径如下：

| 系统 | 路径 |
|---|---|
| Windows | `%LOCALAPPDATA%\ppbrowser\examples\visium-hne-mouse-brain.h5ad` |
| macOS | `~/Library/Caches/ppbrowser/examples/visium-hne-mouse-brain.h5ad` |

已下载的完整文件可复制到对应路径。文件大小符合发布版本时，首页显示**打开示例**，不会再次下载。PBMC68K 使用同一目录中的 `pbmc68k.h5ad`，COVID-19 使用 `covid19-lung.h5ad`。

缓存目录不使用 bundle identifier。项目 `.tools/visium-example/` 中的历史测试下载不作为独立缓存使用。应用包名和应用 identifier 均为 `ppbrowser`，数据读取 crate 为 `ppbrowser-data`。

## 大数据处理

Rust 返回 `Float32` 坐标、分类编码和原始行索引。Tauri 通过原始二进制响应传输，前端使用 TypedArray 视图。应用不通过百万条 JSON 对象传点。regl-scatterplot 接收全部有效坐标，不静默抽样。应用跳过非有限坐标并报告数量。

regl-scatterplot 内部会创建自己的点数组、GPU 纹理和 KDBush 索引。二进制 IPC 不代表全流程零拷贝。Worker 构建空间索引，Hover 通过索引找点，再查询对应条码。基因读取不会将整个表达矩阵搬入 JavaScript。CSR 单基因查询需要扫描稀疏矩阵，按受限批次读取以控制内存。

空间拖动和滑块操作期间，相对图层矩阵提供即时预览。松手后，应用更新点坐标和索引。大规模点位重建仍有等待时间。图片预览最长边缩至 4096 px，但所有参数使用原始图片尺寸。

## 空间对齐数据

桌面版的**保存 h5ad**将对齐后的 X、Y 写入新文件的 `obsm["spatial"]`。图像原点为左上角，X 向右，Y 向下。手动导入的底图使用原始图片像素，内嵌 Visium 底图保留源文件的全分辨率坐标单位和缩放系数。

空间对齐保存需要尚未使用的文件名，源文件保持只读。保存成功后的**打开细胞探索**显示新文件中的空间坐标。

**更多对齐操作**中的 JSON 导出记录源数据、图像尺寸、平移、等比缩放、顺时针旋转和 3×3 矩阵。坐标变换定义如下：

```text
	[x_image, y_image, 1]ᵀ = matrix × [x_spatial, y_spatial, 1]ᵀ
	matrix = [[f s cosθ, -s sinθ, tx], [f s sinθ, s cosθ, ty], [0, 0, 1]]
	f = -1 when flipped, otherwise +1
```

**拖动点位**模式下，滚轮以鼠标所在位置为中心缩放点位层，切片保持固定。**浏览画布**模式平移或缩放视口，保存时只记录点位变换。

Visium 默认点径由 `spot_diameter_fullres`、组织图像缩放系数和画布适配比例计算。没有点位尺寸元数据时，默认点径为 6 px。两种模式的缩放都会按比例改变屏幕上的点径。

## 代码目录

| 路径 | 内容 |
|---|---|
| `src/` | React 页面、shadcn 组件、绘图与对齐 |
| `src-tauri/` | Tauri 命令、桌面配置与图标 |
| `crates/anndata-reader/` | Rust h5ad 读取、分类写入及真实文件测试 |
| `tests/e2e/` | WebGL 交互测试 |
| `tests/desktop/` | 实际 Tauri IPC 与细胞 Hover 验证 |
| `docs/` | 开发文档与验证记录 |
| `mygo-scatter-demo/` | 独立的 MyGo 性能对照实验 |

上述目录的文件列表命令为：

```sh
	rg --files src src-tauri crates tests docs mygo-scatter-demo
```

## 限制

ppBrowser 不提供差异表达分析、重聚类、自动配准、非等比缩放或剪切。分群菜单列出不超过 512 类的分类列和字符串列。

分类保存支持现代和旧版分组式 `obs`。复合表 `obs` 需先转换成分组式格式。特殊压缩过滤器取决于静态 HDF5 构建。

Windows 和 macOS 使用不同 WebView。百万点帧率、内存和超大切片的峰值解码内存需在目标设备测量。
