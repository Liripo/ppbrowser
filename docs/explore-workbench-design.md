# 细胞探索工作台设计

ppBrowser 已从 `obsm` 读取坐标并用 regl-scatterplot 绘图。`Projection.rows` 记录每个绘图点在 h5ad 中的原始行号。新增的颜色编辑、基因集均值和人工分类分别挂在探索侧栏、工具栏和保存流程上。相关代码见 [探索页](../src/components/explore.tsx)、[绘图组件](../src/components/scatter-plot.tsx)、[分类草稿](../src/hooks/use-explore-annotations.ts)、[h5ad 写入](../crates/anndata-reader/src/annotation.rs)与[均值读取](../crates/anndata-reader/src/expression_mean.rs)。

这次需求里有三件事。切换 h5ad 已有坐标属于**嵌入浏览**。给圈出的细胞命名并保存属于**人工分类标注**。把若干基因汇成每个细胞一个值属于**按行聚合**。其中人工分类标注最影响实现，因为选区必须对应原始细胞，并且草稿需要跨操作保护和明确提交。

## 术语，按对实现的影响排序

1. **`obs` 分类列（categorical observation column）**。它用类别表和每行整数编码记录每个细胞的标签。它对应圈选后新建的分类列，多个选区可以陆续写入同一列。可以让 agent 实现「为新列写入 `categories` 和 `codes`，未分类行用 `-1`，保存时校验列名和行数」。[AnnData 分类数组规范](https://anndata.scverse.org/en/stable/fileformat-prose.html#categorical-arrays)
2. **观测行身份（observation identity）**。观测索引表示原数据中的细胞身份。它对应过滤、跳过无效坐标后仍要修改正确的细胞。可以让 agent 实现「用 `Projection.rows` 把选中点映射回 `obs` 行，提交时核对源行顺序」。[AnnData `obs_names`](https://anndata.scverse.org/en/stable/generated/anndata.AnnData.obs_names.html)
3. **编辑缓冲区（edit buffer）**。它把尚未提交的修改保存在内存中。它对应为当前数据集逐批赋类、即时预览和稍后保存。可以让 agent 实现「每个打开的数据集维护一个新分类列草稿，支持多次追加类别或重新赋类」。[QGIS 保存图层编辑](https://docs.qgis.org/3.44/en/docs/user_manual/working_with_vector/editing_geometry_attributes.html#saving-edited-layers)
4. **原子替换（atomic replacement）**。准备完整的新文件后，用一次文件系统操作替换旧文件。它对应「更新当前 h5ad」的确认操作。可以让 agent 实现「在目标目录创建临时 h5ad，检查原文件状态和行顺序，写入并同步后替换。另存为要求新路径」。[tempfile `persist` 和 `persist_noclobber`](https://docs.rs/tempfile/latest/tempfile/struct.NamedTempFile.html#method.persist)
5. **未保存变更保护（dirty-state guard）**。草稿存在时，离开操作先交给用户决定。它对应返回首页、浏览器历史、切换数据、关闭数据和窗口。可以让 agent 实现「提供继续编辑、放弃并离开和另存并离开。取消或保存失败后保留草稿」。[React Router `useBlocker`](https://reactrouter.com/api/hooks/useBlocker)
6. **套索与矩形选刷（lasso and rectangular brushing）**。用拖出的自由轮廓或矩形选中落在区域内的点。它对应细胞探索工具栏的矩形选择与 Lasso。可以让 agent 实现「同一绘图画布切换平移、自由套索和矩形选区，两种选区共用细胞选择、取消和分类流程」。[regl-scatterplot `lassoType`](https://github.com/flekschas/regl-scatterplot#properties)
7. **颜色尺度（color scale）**。它把分类标签映射到离散颜色，或把数值映射到连续色带。它对应分群逐色编辑和数值 `obs` 的范围、渐变调整。可以让 agent 实现「让图例、点颜色和 Hover 使用同一套颜色映射，更新配色时保留当前视口」。[Vega-Lite Scale](https://vega.github.io/vega-lite/docs/scale.html)
8. **嵌入坐标（embedding coordinates）**。它为每个高维观测提供用于绘图的少数坐标分量。它对应在已有 UMAP、t-SNE、PCA 之间切换。可以让 agent 实现「从 `obsm` 读取已有坐标，将坐标来源、着色来源和视口分别管理」。[Scanpy `pl.umap`](https://scanpy.scverse.org/en/stable/api/generated/scanpy.pl.umap.html)
9. **基因集（gene set）**。它是一组有名称的基因。它对应通过粘贴或文件导入指定一组标记基因。可以让 agent 实现「支持逗号或换行分隔和具有基因列的 CSV，显示匹配与未匹配数量，按当前 `var_names` 去重，对歧义名称保留未匹配状态」。[MSigDB](https://www.gsea-msigdb.org/gsea/msigdb)
10. **逐细胞算术平均（per-cell arithmetic mean）**。它沿基因轴求和再除以匹配的基因数，每个细胞得到一个值。它对应基因集的 Mean 着色。可以让 agent 实现「在 `X` 已存储的值上求 Mean，稀疏零计入分母，返回按原始行顺序排列的 Float32 值并标出计算方法」。[NumPy `mean`](https://numpy.org/doc/stable/reference/generated/numpy.mean.html)

## 可借用的设计

- **交互式统计图**可借用矩形选刷和由数据域到颜色的尺度定义。Vega-Lite 的区间选择是视觉查询。ppBrowser 将查询结果接到有明确提交动作的分类编辑。可直接借用的术语是选刷、选择集合和颜色尺度。[Vega-Lite Selection Parameters](https://vega.github.io/vega-lite/docs/selection.html)
- **GIS 属性编辑**可借用「选择要素、批量改属性、预览、提交或放弃」。QGIS 支持编辑真实空间要素和几何。ppBrowser 的操作限于嵌入画布中的细胞身份及 `obs` 属性，空间配准另有工作区。可借用的术语是属性列、编辑缓冲区和提交。[QGIS Editing](https://docs.qgis.org/3.44/en/docs/user_manual/working_with_vector/editing_geometry_attributes.html#saving-edited-layers)
- **信号汇总与基因集分析**可借用命名集合、成员匹配和沿轴汇总。MSigDB 的集合可用于 GSEA，这里的色值定义限于匹配成员在 `X` 中的等权平均。可借用的术语是基因集、匹配覆盖率和逐细胞聚合。[MSigDB](https://www.gsea-msigdb.org/gsea/msigdb) · [NumPy `mean`](https://numpy.org/doc/stable/reference/generated/numpy.mean.html)

## 需要明确的边界

- **选择的对象与范围**。按投影中的原始行号取细胞，优先验证筛选、无效坐标、切换视图及空选区。重叠选区再次赋类时显示结果。缺失标签在界面显示为「未分类」，写文件时仍为缺失编码。
- **保存的对象与失败状态**。一次提交一列新字段。已有同名列提示改名。托管示例只能另存。取消保存时回到草稿，权限不足、文件布局不适用、目标冲突或源文件发生外部修改时保留草稿并给出具体错误。原子替换描述文件切换的行为，断电后的持久性还取决于文件系统与同步语义。[tempfile `persist`](https://docs.rs/tempfile/latest/tempfile/struct.NamedTempFile.html#method.persist)
- **数值的含义**。`X` 保留文件里的预处理状态。着色图例写明数据来源、匹配基因数和 Mean，区分稀疏零、未匹配基因、非有限值与恒定值。需验证极值裁剪只影响显示颜色，Hover 仍可读到计算值。[AnnData 文件格式](https://anndata.scverse.org/en/stable/fileformat-prose.html) · [Vega-Lite Scale](https://vega.github.io/vega-lite/docs/scale.html)
- **状态与性能**。切换文件后忽略旧请求结果。保留 TypedArray 与 WebGL 绘图路径，批量基因读取按矩阵存储结构执行。分类保存需要临时副本，界面应让用户看到保存进度或等待状态。验收以已知小矩阵和读回的 h5ad 为准，也用大数据检查画布交互和待保存提示。

## 改写后的实现需求

在 ppBrowser 的细胞探索页，把投影、颜色映射、选择和保存分开管理。投影切换读取 h5ad 已有的 `obsm` 坐标。分群用离散颜色，连续 `obs`、单基因和基因集均值用连续色带。保留当前画布的 Hover、缩放和平移。工具栏提供 Lasso 和矩形选刷，两种手势都输出原始 `obs` 行号。

用户为选区输入类别名并应用到当前数据集的一个新分类列草稿。继续选择后可加入其他类别，也可重分现有草稿标签。预览按分类草稿着色。提交前检查字段、新旧行顺序和源文件状态。保存可另存带新列的 h5ad，或经用户明确确认后原子替换本地源文件。托管示例只能另存到新文件。离开、换文件、关窗口时提示处理未保存草稿。

基因集可命名，并通过粘贴或 CSV、TSV、TXT 导入。显示匹配情况，使用当前数据集唯一匹配的基因。Mean 是每个细胞在 `X` 这些列上的等权算术平均，稀疏零计入分母。按行返回数值用于着色和 Hover，并验证 dense、CSR、CSC 结果一致。验收覆盖两种选刷、过滤后标注正确、分类保存后可重新打开、取消或保存失败保留草稿，以及浏览器与桌面各自的离开提示。
