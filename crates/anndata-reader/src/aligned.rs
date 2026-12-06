use crate::{Dataset, Transform, compound_column, compound_column_type, transform_matrix};
use anyhow::{Context, Result, bail, ensure};
use hdf5::types::{FloatSize, TypeDescriptor};
use hdf5::{File, Group, H5Type, LinkType};
use ndarray::s;
use std::{ffi::CString, fs, io, path::Path};

type Matrix = [[f64; 3]; 3];
const BATCH_ROWS: usize = 65_536;

impl Dataset {
    /// Save a standalone copy of the opened file with its spatial XY coordinates updated.
    pub fn save_aligned_copy(
        &self,
        destination: impl AsRef<Path>,
        transform: Transform,
    ) -> Result<()> {
        let matrix = transform_matrix(transform)?;
        ensure!(self.info.has_spatial, "这个数据集没有可对齐的空间坐标");
        let destination = destination.as_ref();
        ensure!(
            destination
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("h5ad")),
            "空间对齐结果必须保存为 .h5ad 文件"
        );
        ensure_new_destination(destination)?;
        let directory = destination
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let mut temporary = tempfile::Builder::new()
            .prefix(".ppbrowser-alignment-")
            .suffix(".part")
            .tempfile_in(directory)
            .context("无法在目标文件夹创建临时副本")?;

        let mut source = fs::File::open(&self.path).context("无法读取原始 h5ad 文件")?;
        io::copy(&mut source, temporary.as_file_mut()).context("无法复制原始 h5ad 文件")?;
        let copy = File::open_rw(temporary.path()).context("无法打开临时 h5ad 副本")?;
        write_spatial(&copy, self.info.cells, matrix).context("无法写入空间坐标")?;
        copy.flush()?;
        copy.close()?;
        temporary
            .as_file()
            .sync_all()
            .context("无法同步 h5ad 副本")?;
        // No clobber also protects aliases of the source and files created while this copy was being written.
        temporary.persist_noclobber(destination).map_err(|error| {
            if error.error.kind() == io::ErrorKind::AlreadyExists {
                anyhow::anyhow!("目标文件已存在，请使用新的文件名")
            } else {
                anyhow::Error::new(error.error).context("无法保存对齐后的 h5ad 文件")
            }
        })?;
        Ok(())
    }
}

fn ensure_new_destination(destination: &Path) -> Result<()> {
    match fs::symlink_metadata(destination) {
        Ok(_) => bail!("目标文件已存在，请使用新的文件名"),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error).context("无法访问目标文件"),
    }
}

fn write_spatial(file: &File, cells: usize, matrix: Matrix) -> Result<()> {
    // Follow only hard links, so writes through a copied HDF5 object cannot reach the source.
    ensure!(
        file.link_info("obsm")?.link_type == LinkType::Hard,
        "空间坐标必须存储在当前文件中"
    );
    if let Ok(group) = file.group("obsm") {
        ensure!(group.loc_info()?.num_links == 1, "不能修改共享的空间坐标组");
        ensure!(
            group.link_info("spatial")?.link_type == LinkType::Hard,
            "空间坐标必须存储在当前文件中"
        );
        let spatial = group.dataset("spatial")?;
        validate_storage(&spatial)?;
        let shape = spatial.shape();
        ensure!(
            shape.len() == 2 && shape[0] == cells && shape[1] >= 2,
            "空间坐标形状与细胞数量不一致"
        );
        match spatial.dtype()?.to_descriptor()? {
            TypeDescriptor::Float(FloatSize::U4) => {
                align_float::<f32>(&spatial, cells, matrix, to_f32)
            }
            TypeDescriptor::Float(FloatSize::U8) => align_float::<f64>(&spatial, cells, matrix, Ok),
            TypeDescriptor::Integer(_) => {
                promote_integer::<i64>(&group, &spatial, cells, shape[1], matrix)
            }
            TypeDescriptor::Unsigned(_) => {
                promote_integer::<u64>(&group, &spatial, cells, shape[1], matrix)
            }
            _ => bail!("不支持的空间坐标数值类型"),
        }
    } else {
        let table = file.dataset("obsm")?;
        validate_storage(&table)?;
        ensure!(table.shape() == [cells], "空间坐标形状与细胞数量不一致");
        align_compound(&table, matrix)
    }
}

fn validate_storage(spatial: &hdf5::Dataset) -> Result<()> {
    let layout = spatial.create_plist()?;
    ensure!(
        layout.external().is_empty()
            && layout.layout() != hdf5::plist::dataset_create::Layout::Virtual,
        "空间坐标必须存储在当前文件中"
    );
    ensure!(
        spatial.loc_info()?.num_links == 1,
        "不能修改共享的空间坐标数据集"
    );
    Ok(())
}

fn aligned_xy(matrix: Matrix, x: f64, y: f64) -> Result<(f64, f64)> {
    let [[a, b, tx], [c, d, ty], _] = matrix;
    let (x, y) = (a * x + b * y + tx, c * x + d * y + ty);
    ensure!(x.is_finite() && y.is_finite(), "变换后的坐标数值过大");
    Ok((x, y))
}

fn to_f32(value: f64) -> Result<f32> {
    let value = value as f32;
    ensure!(value.is_finite(), "变换后的坐标超出原始数据类型范围");
    Ok(value)
}

fn align_float<T: H5Type + Copy + Into<f64>>(
    spatial: &hdf5::Dataset,
    cells: usize,
    matrix: Matrix,
    cast: impl Fn(f64) -> Result<T>,
) -> Result<()> {
    for start in (0..cells).step_by(BATCH_ROWS) {
        let selection = s![start..(start + BATCH_ROWS).min(cells), 0..2];
        let mut values = spatial.read_slice_2d::<T, _>(selection)?;
        for mut row in values.rows_mut() {
            let (x, y) = (row[0].into(), row[1].into());
            if x.is_finite() && y.is_finite() {
                let (x, y) = aligned_xy(matrix, x, y)?;
                row[0] = cast(x)?;
                row[1] = cast(y)?;
            }
        }
        spatial.write_slice(&values, selection)?;
    }
    Ok(())
}

fn promote_integer<T: H5Type + Copy + Into<i128>>(
    group: &Group,
    spatial: &hdf5::Dataset,
    cells: usize,
    columns: usize,
    matrix: Matrix,
) -> Result<()> {
    // Integer storage would round subpixel results. Create a float array with the same
    // shape and metadata, then replace the spatial link within the private copy.
    let mut replacement_name = String::from("spatial-aligned-temporary");
    while group.link_exists(&replacement_name) {
        replacement_name.push('_');
    }
    let replacement = group
        .new_dataset::<f64>()
        .shape((cells, columns))
        .create(replacement_name.as_str())?;
    copy_attributes(spatial, &replacement)?;
    let batch_size = (2 * BATCH_ROWS / columns).clamp(1, BATCH_ROWS);
    for start in (0..cells).step_by(batch_size) {
        let selection = s![start..(start + batch_size).min(cells), ..];
        let values = spatial.read_slice_2d::<T, _>(selection)?;
        let mut floats = values.mapv(|value| value.into() as f64);
        for (original, mut row) in values.rows().into_iter().zip(floats.rows_mut()) {
            ensure!(
                original
                    .iter()
                    .skip(2)
                    .zip(row.iter().skip(2))
                    .all(|(&value, &converted)| value.into() == converted as i128),
                "空间坐标的附加整数列超出浮点数的精确表示范围"
            );
            let (x, y) = aligned_xy(matrix, row[0], row[1])?;
            row[0] = x;
            row[1] = y;
        }
        replacement.write_slice(&floats, selection)?;
    }
    group.unlink("spatial")?;
    group.relink(&replacement_name, "spatial")?;
    Ok(())
}

fn copy_attributes(source: &hdf5::Dataset, destination: &hdf5::Dataset) -> Result<()> {
    use hdf5_sys::{
        h5a::{H5Acreate2, H5Aread, H5Awrite},
        h5p::H5P_DEFAULT,
        h5t::H5Treclaim,
    };
    for name in source.attr_names()? {
        let attribute = source.attr(&name)?;
        let name = CString::new(name)?;
        let dtype = attribute.dtype()?;
        let space = attribute.space()?;
        let properties = attribute.create_plist()?;
        let bytes = space
            .size()
            .checked_mul(dtype.size())
            .context("空间坐标属性过大")?;
        let mut storage = vec![0_u64; bytes.div_ceil(8)];
        // SAFETY: keep the source type, dataspace and creation properties unchanged,
        // and use an aligned buffer sized for all elements. Reclaim variable-length
        // payloads after HDF5 has made its own copy into the new attribute.
        hdf5::sync::sync(|| unsafe {
            let id = H5Acreate2(
                destination.id(),
                name.as_ptr(),
                dtype.id(),
                space.id(),
                properties.id(),
                H5P_DEFAULT,
            );
            ensure!(id >= 0, "无法保留空间坐标属性");
            let copy = hdf5::from_id::<hdf5::Attribute>(id)?;
            if bytes > 0 {
                let buffer = storage.as_mut_ptr().cast();
                ensure!(
                    H5Aread(attribute.id(), dtype.id(), buffer) >= 0,
                    "无法读取空间坐标属性"
                );
                let status = H5Awrite(copy.id(), dtype.id(), buffer);
                ensure!(
                    H5Treclaim(dtype.id(), space.id(), H5P_DEFAULT, buffer) >= 0,
                    "无法释放空间坐标属性缓冲区"
                );
                ensure!(status >= 0, "无法保留空间坐标属性");
            }
            Ok(())
        })?;
    }
    Ok(())
}

fn align_compound(table: &hdf5::Dataset, matrix: Matrix) -> Result<()> {
    let (ty, mut values) = compound_column(table, "spatial")?;
    let TypeDescriptor::FixedArray(element, width) = &ty else {
        bail!("不支持的旧版空间坐标类型");
    };
    let size = element.size();
    ensure!(*width >= 2, "空间坐标必须至少包含两列");
    for row in values.chunks_exact_mut(size * width) {
        match **element {
            TypeDescriptor::Float(FloatSize::U4) => {
                let x = f32::from_ne_bytes(row[..4].try_into()?);
                let y = f32::from_ne_bytes(row[4..8].try_into()?);
                if x.is_finite() && y.is_finite() {
                    let (x, y) = aligned_xy(matrix, x.into(), y.into())?;
                    row[..4].copy_from_slice(&to_f32(x)?.to_ne_bytes());
                    row[4..8].copy_from_slice(&to_f32(y)?.to_ne_bytes());
                }
            }
            TypeDescriptor::Float(FloatSize::U8) => {
                let x = f64::from_ne_bytes(row[..8].try_into()?);
                let y = f64::from_ne_bytes(row[8..16].try_into()?);
                if x.is_finite() && y.is_finite() {
                    let (x, y) = aligned_xy(matrix, x, y)?;
                    row[..8].copy_from_slice(&x.to_ne_bytes());
                    row[8..16].copy_from_slice(&y.to_ne_bytes());
                }
            }
            _ => bail!("不支持的旧版空间坐标数值类型"),
        }
    }
    if values.is_empty() {
        return Ok(());
    }
    let memory = compound_column_type("spatial", &ty)?;
    use hdf5_sys::{h5d::H5Dwrite, h5p::H5P_DEFAULT, h5s::H5S_ALL};
    // SAFETY: compound_column returned one fixed-length field per selected row.
    // HDF5 compound conversion matches the field by name and preserves other fields.
    hdf5::sync::sync(|| unsafe {
        let status = H5Dwrite(
            table.id(),
            memory.id(),
            H5S_ALL,
            H5S_ALL,
            H5P_DEFAULT,
            values.as_ptr().cast(),
        );
        ensure!(status >= 0, "无法写入旧版空间坐标");
        Ok(())
    })
}
