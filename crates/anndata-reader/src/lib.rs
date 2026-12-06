//! AnnData queries and copy export shared by the desktop host and integration tests.
mod aligned;
mod annotation;
mod expression_mean;
mod obs_grouping;
mod obs_numeric;
mod spatial_reference;
use anndata::{AnnData, AnnDataOp, backend::Backend};
use anndata_hdf5::H5;
pub use annotation::{ObsAnnotation, ObsAnnotationEdit};
use anyhow::{Context, Result, bail, ensure};
use hdf5::types::{VarLenAscii, VarLenUnicode};
use ndarray::s;
use serde::{Deserialize, Serialize};
use std::{
    ops::{Deref, DerefMut},
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetInfo {
    pub name: String,
    pub path: String,
    pub bytes: u64,
    pub cells: usize,
    pub genes: usize,
    pub gene_names: Vec<String>,
    pub projections: Vec<String>,
    pub groupings: Vec<String>,
    pub numeric_groupings: Vec<String>,
    pub has_spatial: bool,
}

pub struct Dataset {
    pub info: DatasetInfo,
    path: PathBuf,
    barcodes: Vec<String>,
    source_stamp: annotation::SourceStamp,
}

#[derive(Clone, Debug, Serialize)]
pub struct Category {
    pub name: String,
    pub count: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectionMeta {
    categories: Vec<Category>,
    total: usize,
    invalid: usize,
    bounds: [f64; 4],
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transform {
    pub tx: f64,
    pub ty: f64,
    pub scale: f64,
    pub rotation: f64,
    #[serde(default)]
    pub flip_x: bool,
}

pub fn transform_matrix(t: Transform) -> Result<[[f64; 3]; 3]> {
    ensure!(
        [t.tx, t.ty, t.scale, t.rotation]
            .iter()
            .all(|v| v.is_finite())
            && t.scale > 0.0,
        "变换参数必须有限，缩放必须大于零"
    );
    let r = t.rotation.to_radians();
    let a = t.scale * r.cos();
    let b = t.scale * r.sin();
    let x_direction = if t.flip_x { -1.0 } else { 1.0 };
    Ok([
        [a * x_direction, -b, t.tx],
        [b * x_direction, a, t.ty],
        [0.0, 0.0, 1.0],
    ])
}

fn h5ad_path(path: &Path) -> Result<PathBuf> {
    let resolved = path
        .canonicalize()
        .context("文件不存在或无法访问，请重新选择")?;
    ensure!(
        resolved
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("h5ad")),
        "请选择 .h5ad 文件"
    );
    Ok(resolved)
}

/// Check whether a file has a usable spatial coordinate matrix without reading the data arrays.
pub fn has_spatial_coordinates(path: impl AsRef<Path>) -> Result<bool> {
    hdf5::silence_errors(true);
    let file = hdf5::File::open(h5ad_path(path.as_ref())?)?;
    let shape = match file.dataset("obs") {
        Ok(table) => table.shape(),
        Err(_) => axis_index(&file, "obs")?.shape(),
    };
    let [cells] = shape.as_slice() else {
        bail!("AnnData 索引必须是一维");
    };
    ensure!(*cells <= u32::MAX as usize, "细胞数量超过当前索引范围");
    Ok(coordinate_keys(&file, *cells)?
        .iter()
        .any(|key| key == "spatial"))
}

fn coordinate_keys(file: &hdf5::File, cells: usize) -> Result<Vec<String>> {
    use hdf5::types::TypeDescriptor;

    let mut keys = Vec::new();
    if let Ok(group) = file.group("obsm") {
        for key in group.member_names()? {
            if let Ok(dataset) = group.dataset(&key) {
                let shape = dataset.shape();
                if matches!(shape.as_slice(), [rows, columns] if *rows == cells && *columns >= 2) {
                    if key == "spatial"
                        && !dataset.dtype()?.to_descriptor().is_ok_and(|dtype| {
                            matches!(
                                dtype,
                                TypeDescriptor::Integer(_)
                                    | TypeDescriptor::Unsigned(_)
                                    | TypeDescriptor::Float(_)
                            )
                        })
                    {
                        continue;
                    }
                    keys.push(key);
                }
            }
        }
    } else if let Ok(table) = file.dataset("obsm")
        && table.shape() == [cells]
    {
        for field in compound_fields(&table)? {
            if matches!(&field.ty, TypeDescriptor::FixedArray(element, width) if *width >= 2 && matches!(**element, TypeDescriptor::Float(_)))
            {
                keys.push(field.name);
            }
        }
    }
    Ok(keys)
}

impl Dataset {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        hdf5::silence_errors(true);
        let path = h5ad_path(path.as_ref())?;
        let source_stamp = annotation::SourceStamp::read(&path)?;
        let file = hdf5::File::open(&path)?;
        let (n, genes, barcodes, gene_names) = if file.attr("encoding-type").is_err() {
            // Legacy files can lack array encoding attributes, which causes AnnData to
            // panic while opening obsm. The required axes can be read directly.
            legacy_axes(&file).context("无法读取旧版 AnnData")?
        } else {
            match AnnData::<H5>::open(H5::open(&path)?) {
                Ok(ad) => (
                    ad.n_obs(),
                    ad.n_vars(),
                    ad.obs_names().into_vec(),
                    ad.var_names().into_vec(),
                ),
                Err(error) => {
                    legacy_axes(&file).with_context(|| format!("无法读取 AnnData：{error:#}"))?
                }
            }
        };
        ensure!(n <= u32::MAX as usize, "细胞数量超过当前索引范围");
        ensure!(barcodes.len() == n, "obs 索引长度与细胞数量不一致");
        let mut projections = coordinate_keys(&file, n)?;
        let has_spatial = projections.iter().any(|key| key == "spatial");
        projections.retain(|key| key != "spatial");
        projections.sort_by_key(|s| match s.as_str() {
            "X_umap" => 0,
            "X_tsne" => 1,
            "X_pca" => 2,
            _ => 3,
        });
        let mut groupings = obs_grouping::available(&file, n)?;
        groupings.sort_by_key(|s| match s.as_str() {
            "cell_type" | "celltype" | "bulk_labels" => 0,
            "leiden" => 1,
            "louvain" => 2,
            _ => 3,
        });
        let info = DatasetInfo {
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            path: path.to_string_lossy().into_owned(),
            bytes: std::fs::metadata(&path)?.len(),
            cells: n,
            genes,
            gene_names,
            projections,
            groupings,
            numeric_groupings: obs_numeric::available(&file, n)?,
            has_spatial,
        };
        Ok(Self {
            info,
            path,
            barcodes,
            source_stamp,
        })
    }

    pub fn barcode(&self, row: usize) -> Result<&str> {
        self.barcodes
            .get(row)
            .map(String::as_str)
            .context("细胞索引越界")
    }

    /// PPB1: 16-byte header; JSON metadata padded to 4; x/y float32, codes/rows u32 columns.
    pub fn projection(&self, key: &str, group: &str) -> Result<Vec<u8>> {
        ensure!(
            key == "spatial" && self.info.has_spatial
                || self.info.projections.iter().any(|s| s == key),
            "文件中没有这个坐标矩阵"
        );
        let file = hdf5::File::open(&self.path)?;
        let matrix = if let Ok(ds) = file.dataset(&format!("obsm/{key}")) {
            ds.read_slice_2d::<f64, _>(s![.., 0..2])?
        } else {
            let (ty, bytes) = compound_column(&file.dataset("obsm")?, key)?;
            let hdf5::types::TypeDescriptor::FixedArray(element, width) = ty else {
                bail!("旧版坐标列不是数组")
            };
            let stride = element.size();
            let mut values = Vec::with_capacity(self.info.cells * 2);
            for row in bytes.chunks_exact(stride * width) {
                for col in 0..2 {
                    let b = &row[col * stride..(col + 1) * stride];
                    values.push(match stride {
                        4 => f32::from_ne_bytes(b.try_into()?) as f64,
                        8 => f64::from_ne_bytes(b.try_into()?),
                        _ => bail!("不支持的旧版坐标数值类型"),
                    });
                }
            }
            ndarray::Array2::from_shape_vec((self.info.cells, 2), values)?
        };
        let (codes, mut categories) = obs_grouping::read(&file, group, &self.info)?;
        let missing_code = categories.len() as u32;
        let missing = codes.iter().filter(|&&code| code < 0).count();
        if missing > 0 {
            categories.push(Category {
                name: obs_grouping::MISSING.into(),
                count: missing,
            });
        }
        let mut x = Vec::with_capacity(matrix.nrows());
        let mut y = Vec::with_capacity(matrix.nrows());
        let mut indices = Vec::with_capacity(matrix.nrows());
        let mut display_codes = Vec::with_capacity(matrix.nrows());
        let mut bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for (i, row) in matrix.outer_iter().enumerate() {
            let (px, py) = (row[0] as f32, row[1] as f32);
            if !px.is_finite() || !py.is_finite() {
                continue;
            }
            x.push(px);
            y.push(py);
            indices.push(i as u32);
            display_codes.push(u32::try_from(codes[i]).unwrap_or(missing_code));
            bounds[0] = bounds[0].min(px as f64);
            bounds[1] = bounds[1].min(py as f64);
            bounds[2] = bounds[2].max(px as f64);
            bounds[3] = bounds[3].max(py as f64);
        }
        if x.is_empty() {
            bounds = [0.0, 0.0, 1.0, 1.0];
        }
        let meta = serde_json::to_vec(&ProjectionMeta {
            categories,
            total: self.info.cells,
            invalid: self.info.cells - x.len(),
            bounds,
        })?;
        let pad = (4 - meta.len() % 4) % 4;
        let mut packet = Vec::with_capacity(16 + meta.len() + pad + x.len() * 16);
        packet.extend_from_slice(b"PPB1");
        packet.extend_from_slice(&1_u32.to_le_bytes());
        packet.extend_from_slice(&(meta.len() as u32).to_le_bytes());
        packet.extend_from_slice(&(x.len() as u32).to_le_bytes());
        packet.extend_from_slice(&meta);
        packet.resize(packet.len() + pad, 0);
        for column in [x, y] {
            for value in column {
                packet.extend_from_slice(&value.to_le_bytes());
            }
        }
        for column in [display_codes, indices] {
            for value in column {
                packet.extend_from_slice(&value.to_le_bytes());
            }
        }
        Ok(packet)
    }

    /// Read one column of X. CSR is streamed in bounded row blocks.
    pub fn expression(&self, gene: &str) -> Result<Vec<u8>> {
        let col = self
            .info
            .gene_names
            .iter()
            .position(|s| s == gene)
            .context("var_names 中找不到该基因")?;
        let file = hdf5::File::open(&self.path)?;
        let n = self.info.cells;
        let mut values = vec![0_f32; n];
        if let Ok(ds) = file.dataset("X") {
            let matrix = ds.read_slice_2d::<f32, _>(s![.., col..col + 1])?;
            ensure!(matrix.nrows() == n, "表达矩阵长度不一致");
            for (out, row) in values.iter_mut().zip(matrix.outer_iter()) {
                *out = row[0];
            }
        } else {
            let x = file.group("X").context("文件缺少表达矩阵 X")?;
            let encoding = string_attr(&x, "encoding-type")?;
            let ptr = x.dataset("indptr")?;
            let indices = x.dataset("indices")?;
            let data = x.dataset("data")?;
            if encoding == "csc_matrix" {
                let p = ptr.read_slice_1d::<u64, _>(s![col..col + 2])?;
                let a = p[0] as usize;
                let b = p[1] as usize;
                let rows = indices.read_slice_1d::<u64, _>(s![a..b])?;
                let v = data.read_slice_1d::<f32, _>(s![a..b])?;
                for (&row, &v) in rows.iter().zip(v.iter()) {
                    let out = values.get_mut(row as usize).context("CSC 行索引越界")?;
                    *out += v;
                }
            } else if encoding == "csr_matrix" {
                let p = ptr.read_raw::<u64>()?;
                ensure!(p.len() == n + 1, "CSR indptr 长度不一致");
                let mut first = 0;
                while first < n {
                    let mut end = first + 1;
                    while end < n
                        && end - first < 4096
                        && p[end + 1].saturating_sub(p[first]) < 2_000_000
                    {
                        end += 1;
                    }
                    let a = usize::try_from(p[first])?;
                    let b = usize::try_from(p[end])?;
                    ensure!(
                        b >= a && b <= indices.size() && b <= data.size(),
                        "CSR 索引损坏"
                    );
                    let ix = indices.read_slice_1d::<u64, _>(s![a..b])?;
                    let v = data.read_slice_1d::<f32, _>(s![a..b])?;
                    for row in first..end {
                        ensure!(
                            p[row + 1] >= p[row] && p[row] >= p[first] && p[row + 1] <= p[end],
                            "CSR indptr 未递增"
                        );
                        let lo = (p[row] - p[first]) as usize;
                        let hi = (p[row + 1] - p[first]) as usize;
                        values[row] = ix
                            .slice(s![lo..hi])
                            .iter()
                            .zip(v.slice(s![lo..hi]).iter())
                            .filter(|(j, _)| **j == col as u64)
                            .map(|(_, v)| *v)
                            .sum();
                    }
                    first = end;
                }
            } else {
                bail!("暂不支持的 X 编码：{encoding}");
            }
        }
        ensure!(
            values.iter().all(|v| v.is_finite()),
            "表达值包含 NaN 或 Infinity"
        );
        let mut out = Vec::with_capacity(n * 4);
        for value in values {
            out.extend_from_slice(&value.to_le_bytes());
        }
        Ok(out)
    }
}

fn strings(ds: &hdf5::Dataset) -> Result<Vec<String>> {
    if let Ok(v) = ds.read_raw::<VarLenUnicode>() {
        return Ok(v.iter().map(ToString::to_string).collect());
    }
    if let Ok(v) = ds.read_raw::<VarLenAscii>() {
        return Ok(v.iter().map(ToString::to_string).collect());
    }
    let ty = ds.dtype()?.to_descriptor()?;
    if matches!(
        ty,
        hdf5::types::TypeDescriptor::FixedAscii(_) | hdf5::types::TypeDescriptor::FixedUnicode(_)
    ) {
        return fixed_strings(
            &read_bytes(
                ds,
                &ds.dtype()?,
                ds.size().checked_mul(ty.size()).context("字符串数据过大")?,
            )?,
            ty.size(),
        );
    }
    bail!("不支持的字符串编码")
}
type Axes = (usize, usize, Vec<String>, Vec<String>);
fn axis_index(file: &hdf5::File, name: &str) -> Result<hdf5::Dataset> {
    let group = file.group(name)?;
    let key = string_attr(&group, "_index").unwrap_or_else(|_| "_index".into());
    Ok(group.dataset(&key).or_else(|_| group.dataset("index"))?)
}

fn legacy_axes(file: &hdf5::File) -> Result<Axes> {
    let read_index = |name: &str| -> Result<Vec<String>> {
        if let Ok(table) = file.dataset(name) {
            let (ty, bytes) = compound_column(&table, "index")?;
            ensure!(
                matches!(
                    ty,
                    hdf5::types::TypeDescriptor::FixedAscii(_)
                        | hdf5::types::TypeDescriptor::FixedUnicode(_)
                ),
                "不支持的旧版索引类型"
            );
            return fixed_strings(&bytes, ty.size());
        }
        let ds = axis_index(file, name)?;
        ensure!(ds.ndim() == 1, "AnnData 索引必须是一维");
        strings(&ds)
    };
    let obs = read_index("obs")?;
    let var = read_index("var")?;
    let shape = if let Ok(x) = file.dataset("X") {
        x.shape()
    } else {
        file.group("X")?
            .attr("shape")?
            .read_raw::<u64>()?
            .into_iter()
            .map(|v| v as usize)
            .collect()
    };
    ensure!(
        shape == [obs.len(), var.len()],
        "表达矩阵与 obs / var 索引形状不一致"
    );
    Ok((obs.len(), var.len(), obs, var))
}

fn compound_fields(ds: &hdf5::Dataset) -> Result<Vec<hdf5::types::CompoundField>> {
    let hdf5::types::TypeDescriptor::Compound(c) = ds.dtype()?.to_descriptor()? else {
        bail!("不是旧版复合表")
    };
    Ok(c.fields)
}
fn compound_column(
    ds: &hdf5::Dataset,
    key: &str,
) -> Result<(hdf5::types::TypeDescriptor, FixedBytes)> {
    use hdf5::types::TypeDescriptor;
    let field = compound_fields(ds)?
        .into_iter()
        .find(|f| f.name == key)
        .context("旧版复合表缺少所选列")?;
    let ty = field.ty;
    let fixed = |t: &TypeDescriptor| {
        matches!(
            t,
            TypeDescriptor::Integer(_)
                | TypeDescriptor::Unsigned(_)
                | TypeDescriptor::Float(_)
                | TypeDescriptor::FixedAscii(_)
                | TypeDescriptor::FixedUnicode(_)
        )
    };
    ensure!(
        fixed(&ty) || matches!(&ty,TypeDescriptor::FixedArray(t,_) if fixed(t)),
        "旧版复合表列必须是定长数据"
    );
    let size = ty.size();
    let memory = compound_column_type(key, &ty)?;
    let bytes = ds.size().checked_mul(size).context("旧版复合表过大")?;
    Ok((ty, read_bytes(ds, &memory, bytes)?))
}
fn compound_column_type(key: &str, ty: &hdf5::types::TypeDescriptor) -> Result<hdf5::Datatype> {
    use hdf5::types::{CompoundField, CompoundType, TypeDescriptor};
    Ok(hdf5::Datatype::from_descriptor(&TypeDescriptor::Compound(
        CompoundType {
            fields: vec![CompoundField {
                name: key.into(),
                ty: ty.clone(),
                offset: 0,
                index: 0,
            }],
            size: ty.size(),
        },
    ))?)
}
struct FixedBytes {
    storage: Vec<u64>,
    len: usize,
}

impl Deref for FixedBytes {
    type Target = [u8];

    fn deref(&self) -> &Self::Target {
        // SAFETY: all storage is initialized and contains at least len bytes.
        unsafe { std::slice::from_raw_parts(self.storage.as_ptr().cast(), self.len) }
    }
}

impl DerefMut for FixedBytes {
    fn deref_mut(&mut self) -> &mut Self::Target {
        // SAFETY: len fits in the storage and the mutable borrow is exclusive.
        unsafe { std::slice::from_raw_parts_mut(self.storage.as_mut_ptr().cast(), self.len) }
    }
}

fn read_bytes(ds: &hdf5::Dataset, memory: &hdf5::Datatype, bytes: usize) -> Result<FixedBytes> {
    ensure!(
        memory.size().checked_mul(ds.size()) == Some(bytes),
        "旧版复合表读取大小不一致"
    );
    read_fixed_bytes(ds, memory, bytes, None)
}

fn read_fixed_rows(
    ds: &hdf5::Dataset,
    memory: &hdf5::Datatype,
    rows: std::ops::Range<usize>,
) -> Result<FixedBytes> {
    let count = rows.len();
    let bytes = count.checked_mul(memory.size()).context("字节数据过大")?;
    let file_space = ds.space()?.select(rows)?;
    let memory_space = hdf5::Dataspace::try_new([count])?;
    read_fixed_bytes(ds, memory, bytes, Some((memory_space, file_space)))
}

fn read_fixed_bytes(
    ds: &hdf5::Dataset,
    memory: &hdf5::Datatype,
    bytes: usize,
    selection: Option<(hdf5::Dataspace, hdf5::Dataspace)>,
) -> Result<FixedBytes> {
    ensure!(
        bytes <= 128 * 1024 * 1024,
        "旧版复合表列超过 128 MB，请先转换为现行 h5ad 编码"
    );
    if bytes == 0 {
        return Ok(FixedBytes {
            storage: Vec::new(),
            len: 0,
        });
    }
    let mut storage = vec![0_u64; bytes.div_ceil(8)];
    let (memory_space, file_space) = selection
        .as_ref()
        .map(|(target, source)| (target.id(), source.id()))
        .unwrap_or((hdf5_sys::h5s::H5S_ALL, hdf5_sys::h5s::H5S_ALL));
    // SAFETY: callers supply a fixed-width type and the exact selection size.
    // The aligned buffer covers the selection and the HDF5 lock protects the read.
    hdf5::sync::sync(|| unsafe {
        let status = hdf5_sys::h5d::H5Dread(
            ds.id(),
            memory.id(),
            memory_space,
            file_space,
            hdf5_sys::h5p::H5P_DEFAULT,
            storage.as_mut_ptr().cast(),
        );
        ensure!(status >= 0, "无法读取旧版复合表列");
        Ok(FixedBytes {
            storage,
            len: bytes,
        })
    })
}
fn fixed_strings(bytes: &[u8], width: usize) -> Result<Vec<String>> {
    ensure!(width > 0, "字符串长度无效");
    bytes
        .chunks_exact(width)
        .map(|b| {
            String::from_utf8(b[..b.iter().position(|&v| v == 0).unwrap_or(b.len())].to_vec())
                .map_err(Into::into)
        })
        .collect()
}
fn string_attr(g: &hdf5::Group, name: &str) -> Result<String> {
    let a = g.attr(name)?;
    if let Ok(s) = a.read_scalar::<VarLenUnicode>() {
        return Ok(s.to_string());
    }
    Ok(a.read_scalar::<VarLenAscii>()?.to_string())
}
