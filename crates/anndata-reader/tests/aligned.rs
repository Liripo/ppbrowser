mod common;

use hdf5::{File, types::VarLenUnicode};
use ppbrowser_data::{Dataset, Transform, has_spatial_coordinates};
use ndarray::array;
use std::{fs, path::Path, str::FromStr};

const TRANSFORM: Transform = Transform {
    tx: 10.25,
    ty: 20.5,
    scale: 2.,
    rotation: 90.,
    flip_x: false,
};

fn encoding(dataset: &hdf5::Dataset) {
    for (key, value) in [
        ("encoding-type", "array"),
        ("encoding-version", "0.2.0"),
        ("fixture", "retained"),
    ] {
        dataset
            .new_attr::<VarLenUnicode>()
            .create(key)
            .unwrap()
            .write_scalar(&VarLenUnicode::from_str(value).unwrap())
            .unwrap();
    }
    dataset
        .new_attr::<i32>()
        .shape(2)
        .create("integer_attribute")
        .unwrap()
        .write(&[99_i32, -6])
        .unwrap();
}

fn paths(root: &Path) -> (std::path::PathBuf, std::path::PathBuf) {
    (root.join("source.h5ad"), root.join("source-aligned.h5ad"))
}

#[test]
fn saves_aligned_spatial_rows_without_changing_x_obs_or_source() {
    let directory = tempfile::tempdir().unwrap();
    let (source, output) = paths(directory.path());
    common::fixture(&source, "csr_matrix").unwrap();
    {
        let file = File::open_rw(&source).unwrap();
        let obsm = file.group("obsm").unwrap();
        obsm.unlink("spatial").unwrap();
        let spatial = obsm
            .new_dataset_builder()
            .with_data(&array![
                [3_f32, 4., 90.],
                [-2., 1., 80.],
                [f32::NAN, 2., 70.],
                [7., f32::INFINITY, 60.],
            ])
            .deflate(2)
            .create("spatial")
            .unwrap();
        encoding(&spatial);
    }
    let original = fs::read(&source).unwrap();
    let dataset = Dataset::open(&source).unwrap();
    dataset
        .save_aligned_copy(
            &output,
            Transform {
                flip_x: true,
                ..TRANSFORM
            },
        )
        .unwrap();
    assert_eq!(original, fs::read(&source).unwrap());

    let file = File::open(&output).unwrap();
    let spatial = file.dataset("obsm/spatial").unwrap();
    let values = spatial.read_2d::<f32>().unwrap();
    assert_eq!(values.row(0).to_vec(), [2.25, 14.5, 90.]);
    assert_eq!(values.row(1).to_vec(), [8.25, 24.5, 80.]);
    assert!(values[(2, 0)].is_nan());
    assert_eq!((values[(2, 1)], values[(2, 2)]), (2., 70.));
    assert_eq!(values.row(3).to_vec(), [7., f32::INFINITY, 60.]);
    assert_eq!(
        spatial
            .attr("fixture")
            .unwrap()
            .read_scalar::<VarLenUnicode>()
            .unwrap()
            .as_str(),
        "retained"
    );

    let aligned = Dataset::open(&output).unwrap();
    assert_eq!(aligned.info.cells, 4);
    assert_eq!(aligned.barcode(1).unwrap(), "CELL-B");
    assert_eq!(
        dataset.expression("MS4A1").unwrap(),
        aligned.expression("MS4A1").unwrap()
    );
    assert_eq!(
        dataset.projection("X_umap", "leiden").unwrap(),
        aligned.projection("X_umap", "leiden").unwrap()
    );

    assert!(dataset.save_aligned_copy(&source, TRANSFORM).is_err());
    let alias = directory.path().join("alias.h5ad");
    fs::hard_link(&source, &alias).unwrap();
    assert!(dataset.save_aligned_copy(&alias, TRANSFORM).is_err());
    assert_eq!(original, fs::read(&source).unwrap());
    assert!(dataset.save_aligned_copy(&output, TRANSFORM).is_err());

    let overflow = directory.path().join("overflow.h5ad");
    assert!(
        dataset
            .save_aligned_copy(
                &overflow,
                Transform {
                    tx: 1e100,
                    ..TRANSFORM
                }
            )
            .is_err()
    );
    assert!(!overflow.exists());
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 3);
}

#[test]
fn promotes_integer_coordinates_and_preserves_array_attributes() {
    let directory = tempfile::tempdir().unwrap();
    let (source, output) = paths(directory.path());
    common::fixture(&source, "dense").unwrap();
    {
        let file = File::open_rw(&source).unwrap();
        let obsm = file.group("obsm").unwrap();
        obsm.unlink("spatial").unwrap();
        let spatial = obsm
            .new_dataset_builder()
            .with_data(&array![[3_i64, 4, 90], [-2, 1, 80], [5, 6, 70], [7, 8, 60],])
            .create("spatial")
            .unwrap();
        encoding(&spatial);
    }
    Dataset::open(&source)
        .unwrap()
        .save_aligned_copy(&output, TRANSFORM)
        .unwrap();
    let file = File::open(&output).unwrap();
    let spatial = file.dataset("obsm/spatial").unwrap();
    assert!(spatial.dtype().unwrap().is::<f64>());
    assert_eq!(
        spatial.read_2d::<f64>().unwrap().row(0).to_vec(),
        [2.25, 26.5, 90.]
    );
    assert_eq!(
        spatial
            .attr("fixture")
            .unwrap()
            .read_scalar::<VarLenUnicode>()
            .unwrap()
            .as_str(),
        "retained"
    );
    assert_eq!(
        spatial
            .attr("integer_attribute")
            .unwrap()
            .read_raw::<i32>()
            .unwrap(),
        [99, -6]
    );
    assert!(Dataset::open(&output).unwrap().info.has_spatial);
}

#[test]
fn rejects_spatial_data_linked_to_another_h5ad() {
    let directory = tempfile::tempdir().unwrap();
    let (source, output) = paths(directory.path());
    let shared = directory.path().join("shared.h5ad");
    common::fixture(&source, "dense").unwrap();
    common::fixture(&shared, "dense").unwrap();
    {
        let file = File::open_rw(&source).unwrap();
        let group = file.group("obsm").unwrap();
        group.unlink("spatial").unwrap();
        group
            .link_external(shared.to_str().unwrap(), "/obsm/spatial", "spatial")
            .unwrap();
    }
    let original = fs::read(&shared).unwrap();
    let data = Dataset::open(&source).unwrap();
    assert!(data.info.has_spatial);
    assert!(data.save_aligned_copy(&output, TRANSFORM).is_err());
    assert_eq!(original, fs::read(&shared).unwrap());
    assert!(!output.exists());
}

#[test]
fn aligns_legacy_compound_spatial_column_without_touching_sibling_fields() {
    #[derive(hdf5::H5Type, Clone)]
    #[repr(C)]
    struct Embedding {
        spatial: [f64; 3],
        other: [f64; 2],
    }

    let directory = tempfile::tempdir().unwrap();
    let (source, output) = paths(directory.path());
    common::fixture(&source, "dense").unwrap();
    {
        let file = File::open_rw(&source).unwrap();
        file.unlink("obsm").unwrap();
        let rows = [
            Embedding {
                spatial: [3., 4., 90.],
                other: [1., 2.],
            },
            Embedding {
                spatial: [-2., 1., 80.],
                other: [3., 4.],
            },
            Embedding {
                spatial: [f64::NAN, 2., 70.],
                other: [5., 6.],
            },
            Embedding {
                spatial: [7., f64::INFINITY, 60.],
                other: [7., 8.],
            },
        ];
        file.new_dataset_builder()
            .with_data(&rows)
            .create("obsm")
            .unwrap();
    }
    assert!(has_spatial_coordinates(&source).unwrap());
    Dataset::open(&source)
        .unwrap()
        .save_aligned_copy(&output, TRANSFORM)
        .unwrap();
    let file = File::open(&output).unwrap();
    let table = file
        .dataset("obsm")
        .unwrap()
        .read_raw::<Embedding>()
        .unwrap();
    assert_eq!(table[0].spatial, [2.25, 26.5, 90.]);
    assert_eq!(table[1].spatial, [8.25, 16.5, 80.]);
    assert!(table[2].spatial[0].is_nan());
    assert_eq!(table[3].spatial, [7., f64::INFINITY, 60.]);
    assert_eq!(
        table.iter().map(|row| row.other).collect::<Vec<_>>(),
        [[1., 2.], [3., 4.], [5., 6.], [7., 8.]]
    );
}
