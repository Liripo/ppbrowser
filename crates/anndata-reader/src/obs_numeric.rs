use crate::obs_grouping::{index_name, is_obs_column};
use crate::{Dataset, compound_column_type, compound_fields, read_bytes, string_attr};
use anyhow::{Context, Result, ensure};
use hdf5::{
    Dataset as H5Dataset, File, Group,
    types::{FloatSize, TypeDescriptor},
};

fn is_numeric_kind(kind: &TypeDescriptor) -> bool {
    matches!(
        kind,
        TypeDescriptor::Integer(_) | TypeDescriptor::Unsigned(_) | TypeDescriptor::Float(_)
    )
}

fn is_numeric_vector(values: &H5Dataset, rows: usize) -> bool {
    values.shape() == [rows]
        && values
            .dtype()
            .and_then(|dtype| dtype.to_descriptor())
            .is_ok_and(|kind| is_numeric_kind(&kind))
}

fn observation_vector(
    obs: &Group,
    key: &str,
    rows: usize,
) -> Option<(H5Dataset, Option<H5Dataset>)> {
    if let Ok(values) = obs.dataset(key) {
        return (is_numeric_vector(&values, rows)
            && obs.dataset(&format!("__categories/{key}")).is_err())
        .then_some((values, None));
    }

    let column = obs.group(key).ok()?;
    if !matches!(
        string_attr(&column, "encoding-type").as_deref(),
        Ok("nullable-integer" | "nullable-float")
    ) {
        return None;
    }
    let values = column.dataset("values").ok()?;
    let mask = column.dataset("mask").ok()?;
    (is_numeric_vector(&values, rows)
        && mask.shape() == [rows]
        && mask.dtype().is_ok_and(|dtype| dtype.is::<bool>()))
    .then_some((values, Some(mask)))
}

fn legacy_numeric_field(file: &File, name: &str, kind: &TypeDescriptor) -> bool {
    is_obs_column(name, "index")
        && is_numeric_kind(kind)
        && file.dataset(&format!("uns/{name}_categories")).is_err()
}

pub(super) fn available(file: &File, rows: usize) -> Result<Vec<String>> {
    let mut keys = Vec::new();
    if let Ok(obs) = file.group("obs") {
        let index = index_name(&obs);
        for key in obs.member_names()? {
            if is_obs_column(&key, &index) && observation_vector(&obs, &key, rows).is_some() {
                keys.push(key);
            }
        }
    } else if let Ok(table) = file.dataset("obs")
        && table.shape() == [rows]
    {
        for field in compound_fields(&table)? {
            if legacy_numeric_field(file, &field.name, &field.ty) {
                keys.push(field.name);
            }
        }
    }
    keys.sort_unstable();
    Ok(keys)
}

impl Dataset {
    /// Read a numeric obs column in original row order as little-endian float32.
    /// Missing and non-finite values can be shown in a neutral color by the renderer.
    pub fn numeric_observation(&self, key: &str) -> Result<Vec<u8>> {
        ensure!(
            self.info.numeric_groupings.iter().any(|name| name == key),
            "文件中没有这个数值列"
        );
        read_column(&File::open(&self.path)?, key, self.info.cells)
    }
}

fn read_column(file: &File, key: &str, rows: usize) -> Result<Vec<u8>> {
    if let Ok(obs) = file.group("obs") {
        let (values, mask) =
            observation_vector(&obs, key, rows).context("数值列编码或长度不一致")?;
        let mut values = values.read_raw::<f32>()?;
        ensure!(values.len() == rows, "数值列长度不一致");
        if let Some(mask) = mask {
            let mask = mask.read_raw::<bool>()?;
            ensure!(mask.len() == rows, "数值列的缺失标记长度不一致");
            for (value, missing) in values.iter_mut().zip(mask) {
                if missing {
                    *value = f32::NAN;
                }
            }
        }
        return Ok(values.into_iter().flat_map(f32::to_le_bytes).collect());
    }

    let table = file.dataset("obs")?;
    ensure!(table.shape() == [rows], "旧版数值列长度不一致");
    let field = compound_fields(&table)?
        .into_iter()
        .find(|field| field.name == key && legacy_numeric_field(file, key, &field.ty))
        .context("旧版复合表缺少所选数值列")?;
    // HDF5 converts the selected compound member directly to native float32.
    let memory = compound_column_type(&field.name, &TypeDescriptor::Float(FloatSize::U4))?;
    let size = rows.checked_mul(size_of::<f32>()).context("数值列过大")?;
    let mut bytes = read_bytes(&table, &memory, size)?.to_vec();
    if cfg!(target_endian = "big") {
        for value in bytes.chunks_exact_mut(size_of::<f32>()) {
            value.reverse();
        }
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use hdf5::types::VarLenUnicode;
    use std::str::FromStr;

    fn attribute(group: &Group, name: &str, value: &str) -> Result<()> {
        group
            .new_attr::<VarLenUnicode>()
            .create(name)?
            .write_scalar(&VarLenUnicode::from_str(value)?)?;
        Ok(())
    }

    fn decoded(file: &File, key: &str, rows: usize) -> Result<Vec<f32>> {
        Ok(read_column(file, key, rows)?
            .chunks_exact(size_of::<f32>())
            .map(|bytes| f32::from_le_bytes(bytes.try_into().unwrap()))
            .collect())
    }

    #[test]
    fn detects_numeric_vectors_and_preserves_missing_rows() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let file = File::create(dir.path().join("obs.h5ad"))?;
        let obs = file.create_group("obs")?;
        attribute(&obs, "_index", "row_id")?;
        obs.new_dataset_builder()
            .with_data(&[0_u32, 1, 2])
            .create("row_id")?;
        obs.new_dataset_builder()
            .with_data(&[0.5_f64, -1.25, 8.])
            .create("score")?;
        obs.new_dataset_builder()
            .with_data(&[3_i32, 2, 1])
            .create("counts")?;
        obs.new_dataset_builder()
            .with_data(&[1_u8, 0, 1])
            .create("labels")?;
        let categories = obs.create_group("__categories")?;
        categories
            .new_dataset_builder()
            .with_data(&[100_u8, 101])
            .create("labels")?;
        obs.new_dataset::<f32>().shape([3, 2]).create("pairs")?;
        obs.new_dataset_builder()
            .with_data(&[0_f32, 1.])
            .create("short")?;
        let nullable = obs.create_group("percentile")?;
        attribute(&nullable, "encoding-type", "nullable-integer")?;
        nullable
            .new_dataset_builder()
            .with_data(&[15_i16, -1, 90])
            .create("values")?;
        nullable
            .new_dataset_builder()
            .with_data(&[false, true, false])
            .create("mask")?;

        assert_eq!(available(&file, 3)?, ["counts", "percentile", "score"]);
        assert_eq!(decoded(&file, "score", 3)?, [0.5, -1.25, 8.]);
        assert_eq!(decoded(&file, "counts", 3)?, [3., 2., 1.]);
        let masked = decoded(&file, "percentile", 3)?;
        assert_eq!((masked[0], masked[2]), (15., 90.));
        assert!(masked[1].is_nan());
        assert!(read_column(&file, "labels", 3).is_err());
        Ok(())
    }

    #[test]
    fn reads_legacy_compound_numeric_fields_without_exposing_category_codes() -> Result<()> {
        #[derive(Clone, hdf5::H5Type)]
        #[repr(C)]
        struct Observation {
            index: u32,
            labels: i8,
            quality: f64,
            total: u64,
        }

        let dir = tempfile::tempdir()?;
        let file = File::create(dir.path().join("compound.h5ad"))?;
        file.new_dataset_builder()
            .with_data(&[
                Observation {
                    index: 1,
                    labels: 0,
                    quality: -1.5,
                    total: 10,
                },
                Observation {
                    index: 2,
                    labels: 1,
                    quality: 3.25,
                    total: 250,
                },
            ])
            .create("obs")?;
        file.create_group("uns")?
            .new_dataset_builder()
            .with_data(&[2_u8, 3])
            .create("labels_categories")?;

        assert_eq!(available(&file, 2)?, ["quality", "total"]);
        assert_eq!(decoded(&file, "quality", 2)?, [-1.5, 3.25]);
        assert_eq!(decoded(&file, "total", 2)?, [10., 250.]);
        assert!(read_column(&file, "labels", 2).is_err());
        Ok(())
    }
}
