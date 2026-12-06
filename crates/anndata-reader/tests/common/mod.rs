use anndata::{AnnData, AnnDataOp, AxisArraysOp};
use anndata_hdf5::H5;
use anyhow::Result;
use hdf5::types::VarLenUnicode;
use ndarray::array;
use std::{path::Path, str::FromStr};
fn attr(g: &hdf5::Group, key: &str, value: &str) -> Result<()> {
    g.new_attr::<VarLenUnicode>()
        .create(key)?
        .write_scalar(&VarLenUnicode::from_str(value)?)?;
    Ok(())
}
pub fn fixture(path: &Path, layout: &str) -> Result<()> {
    let ad = AnnData::<H5>::new(path)?;
    ad.set_x(array![
        [1_f32, 0., 2.],
        [0., 3., 0.],
        [4., 5., 6.],
        [0., 0., 7.]
    ])?;
    ad.set_obs_names(
        vec![
            "CELL-A".into(),
            "CELL-B".into(),
            "CELL-C".into(),
            "CELL-D".into(),
        ]
        .into(),
    )?;
    ad.set_var_names(vec!["CD3D".into(), "MS4A1".into(), "LYZ".into()].into())?;
    ad.obsm().add(
        "X_umap",
        array![[-2_f32, -1.], [1., 2.], [0.5, -0.5], [f32::NAN, 0.]],
    )?;
    ad.obsm().add(
        "spatial",
        array![[100_f32, 100.], [400., 200.], [600., 500.], [800., 600.]],
    )?;
    ad.close()?;
    let file = hdf5::File::open_rw(path)?;
    let group = file.group("obs")?.create_group("leiden")?;
    attr(&group, "encoding-type", "categorical")?;
    attr(&group, "encoding-version", "0.2.0")?;
    group
        .new_attr::<bool>()
        .create("ordered")?
        .write_scalar(&false)?;
    let names = vec![
        VarLenUnicode::from_str("T cells")?,
        VarLenUnicode::from_str("B cells")?,
    ];
    group
        .new_dataset_builder()
        .with_data(&names)
        .create("categories")?;
    group
        .new_dataset_builder()
        .with_data(&[0_i8, 1, -1, 1])
        .create("codes")?;
    if layout != "dense" {
        file.unlink("X")?;
        let x = file.create_group("X")?;
        attr(&x, "encoding-type", layout)?;
        attr(&x, "encoding-version", "0.1.0")?;
        x.new_attr::<u64>()
            .shape([2])
            .create("shape")?
            .write(&[4_u64, 3])?;
        let (values, indices, ptr) = if layout == "csr_matrix" {
            (
                vec![1_f32, 2., 3., 4., 5., 6., 7.],
                vec![0_i32, 2, 1, 0, 1, 2, 2],
                vec![0_i64, 2, 3, 6, 7],
            )
        } else {
            (
                vec![1_f32, 4., 3., 5., 2., 6., 7.],
                vec![0_i32, 2, 1, 2, 0, 2, 3],
                vec![0_i64, 2, 4, 7],
            )
        };
        x.new_dataset_builder().with_data(&values).create("data")?;
        x.new_dataset_builder()
            .with_data(&indices)
            .create("indices")?;
        x.new_dataset_builder().with_data(&ptr).create("indptr")?;
    }
    Ok(())
}
