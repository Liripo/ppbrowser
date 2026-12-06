mod common;
use ppbrowser_data::{Dataset, Transform, has_spatial_coordinates, transform_matrix};

#[test]
fn reads_real_h5ad_dense_csr_and_csc_without_modifying_them() {
    for layout in ["dense", "csr_matrix", "csc_matrix"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.h5ad");
        common::fixture(&path, layout).unwrap();
        let before = std::fs::read(&path).unwrap();
        let data = Dataset::open(&path).unwrap();
        assert_eq!(data.info.cells, 4);
        assert_eq!(data.info.genes, 3);
        assert!(data.info.has_spatial);
        assert_eq!(data.info.groupings, vec!["leiden"]);
        assert_eq!(data.barcode(1).unwrap(), "CELL-B");
        assert!(data.barcode(4).is_err());
        let packet = data.projection("X_umap", "leiden").unwrap();
        assert_eq!(&packet[..4], b"PPB1");
        assert_eq!(u32::from_le_bytes(packet[12..16].try_into().unwrap()), 3);
        let len = u32::from_le_bytes(packet[8..12].try_into().unwrap()) as usize;
        let meta: serde_json::Value = serde_json::from_slice(&packet[16..16 + len]).unwrap();
        assert_eq!(meta["invalid"], 1);
        assert_eq!(meta["categories"][2]["name"], "未标注");
        let offset = 16 + len.div_ceil(4) * 4;
        assert_eq!(packet.len(), offset + 3 * 16);
        let rows: Vec<_> = packet[offset + 3 * 12..]
            .chunks_exact(4)
            .map(|b| u32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        assert_eq!(rows, [0, 1, 2]);
        let values: Vec<_> = data
            .expression("MS4A1")
            .unwrap()
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        assert_eq!(values, [0., 3., 5., 0.], "{layout}");
        assert!(data.expression("NOT-A-GENE").is_err());
        assert!(data.projection("../X", "").is_err());
        assert_eq!(before, std::fs::read(&path).unwrap());
    }
}

#[test]
fn spatial_probe_checks_index_and_coordinate_metadata_without_expression() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("spatial.h5ad");
    common::fixture(&path, "dense").unwrap();
    assert!(Dataset::open(&path).unwrap().info.has_spatial);
    assert!(has_spatial_coordinates(&path).unwrap());

    {
        let file = hdf5::File::open_rw(&path).unwrap();
        file.unlink("X").unwrap();
    }
    assert!(has_spatial_coordinates(&path).unwrap());

    {
        let file = hdf5::File::open_rw(&path).unwrap();
        let obsm = file.group("obsm").unwrap();
        obsm.unlink("spatial").unwrap();
        obsm.new_dataset::<f64>()
            .shape((3, 2))
            .create("spatial")
            .unwrap();
    }
    assert!(!has_spatial_coordinates(&path).unwrap());

    {
        let file = hdf5::File::open_rw(&path).unwrap();
        file.unlink("obsm/spatial").unwrap();
    }
    assert!(!has_spatial_coordinates(&path).unwrap());
}
#[test]
fn export_matrix_matches_clockwise_pixel_transform() {
    let m = transform_matrix(Transform {
        tx: 10.,
        ty: 20.,
        scale: 2.,
        rotation: 90.,
        flip_x: false,
    })
    .unwrap();
    assert!((m[0][0] * 3. + m[0][1] * 4. + m[0][2] - 2.).abs() < 1e-10);
    assert!((m[1][0] * 3. + m[1][1] * 4. + m[1][2] - 26.).abs() < 1e-10);
    assert!(
        transform_matrix(Transform {
            tx: 0.,
            ty: 0.,
            scale: 0.,
            rotation: 0.,
            flip_x: false,
        })
        .is_err()
    );
}

#[test]
fn horizontal_flip_precedes_rotation_and_defaults_to_off() {
    let mut transform: Transform =
        serde_json::from_str(r#"{"tx":10,"ty":20,"scale":2,"rotation":90}"#).unwrap();
    assert!(!transform.flip_x);
    transform.flip_x = true;
    let json = serde_json::to_value(transform).unwrap();
    assert_eq!(json["flipX"], true);
    let transform: Transform = serde_json::from_value(json).unwrap();
    assert!(transform.flip_x);

    let m = transform_matrix(transform).unwrap();
    let determinant = m[0][0] * m[1][1] - m[0][1] * m[1][0];
    assert!((determinant + 4.).abs() < 1e-10);
    assert!((m[0][0] * 3. + m[0][1] * 4. + m[0][2] - 2.).abs() < 1e-10);
    assert!((m[1][0] * 3. + m[1][1] * 4. + m[1][2] - 14.).abs() < 1e-10);
}

#[test]
fn reads_legacy_arrays_and_categories_without_rewriting() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("legacy.h5ad");
    common::fixture(&path, "dense").unwrap();
    {
        let file = hdf5::File::open_rw(&path).unwrap();
        file.unlink("X").unwrap();
        file.new_dataset_builder()
            .with_data(&ndarray::array![
                [1_f32, 0., 2.],
                [0., 3., 0.],
                [4., 5., 6.],
                [0., 0., 7.]
            ])
            .create("X")
            .unwrap();
        let obs = file.group("obs").unwrap();
        let names = obs
            .dataset("leiden/categories")
            .unwrap()
            .read_raw::<hdf5::types::VarLenUnicode>()
            .unwrap();
        obs.unlink("leiden").unwrap();
        obs.create_group("__categories")
            .unwrap()
            .new_dataset_builder()
            .with_data(&names)
            .create("leiden")
            .unwrap();
        obs.new_dataset_builder()
            .with_data(&[0_i8, 1, -1, 1])
            .create("leiden")
            .unwrap();
    }
    let before = std::fs::read(&path).unwrap();
    let data = Dataset::open(&path).unwrap();
    assert_eq!((data.info.cells, data.info.genes), (4, 3));
    assert_eq!(data.barcode(1).unwrap(), "CELL-B");
    let packet = data.projection("X_umap", "leiden").unwrap();
    let len = u32::from_le_bytes(packet[8..12].try_into().unwrap()) as usize;
    let meta: serde_json::Value = serde_json::from_slice(&packet[16..16 + len]).unwrap();
    assert_eq!(meta["categories"][0]["name"], "T cells");
    assert_eq!(meta["categories"][2]["name"], "未标注");
    assert_eq!(data.expression("MS4A1").unwrap().len(), 16);
    assert_eq!(before, std::fs::read(path).unwrap());
}

#[test]
fn reads_published_compound_tables_and_fixed_strings() {
    use hdf5::types::FixedAscii;
    #[derive(hdf5::H5Type, Clone)]
    #[repr(C)]
    struct Obs {
        index: FixedAscii<8>,
        cell_type: i8,
    }
    #[derive(hdf5::H5Type, Clone)]
    #[repr(C)]
    struct Var {
        index: FixedAscii<8>,
    }
    #[derive(hdf5::H5Type, Clone)]
    #[repr(C)]
    #[allow(non_snake_case)]
    struct Embedding {
        X_umap: [f64; 3],
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("compound.h5ad");
    common::fixture(&path, "dense").unwrap();
    {
        let file = hdf5::File::open_rw(&path).unwrap();
        for key in ["obs", "var", "obsm"] {
            file.unlink(key).unwrap();
        }
        let rows: Vec<_> = ["CELL-A", "CELL-B", "CELL-C", "CELL-D"]
            .into_iter()
            .zip([0, 1, -1, 1])
            .map(|(name, cell_type)| Obs {
                index: FixedAscii::from_ascii(name).unwrap(),
                cell_type,
            })
            .collect();
        file.new_dataset_builder()
            .with_data(&rows)
            .create("obs")
            .unwrap();
        let genes: Vec<_> = ["CD3D", "MS4A1", "LYZ"]
            .into_iter()
            .map(|name| Var {
                index: FixedAscii::from_ascii(name).unwrap(),
            })
            .collect();
        file.new_dataset_builder()
            .with_data(&genes)
            .create("var")
            .unwrap();
        let coords = [
            [-2., -1., 99.],
            [1., 2., 99.],
            [0.5, -0.5, 99.],
            [f64::NAN, 0., 99.],
        ]
        .map(|v| Embedding { X_umap: v });
        file.new_dataset_builder()
            .with_data(&coords)
            .create("obsm")
            .unwrap();
        let names = [
            FixedAscii::<8>::from_ascii("T cells").unwrap(),
            FixedAscii::from_ascii("B cells").unwrap(),
        ];
        file.group("uns")
            .unwrap()
            .new_dataset_builder()
            .with_data(&names)
            .create("cell_type_categories")
            .unwrap();
    }
    let before = std::fs::read(&path).unwrap();
    let data = Dataset::open(&path).unwrap();
    assert_eq!(data.info.groupings, ["cell_type"]);
    assert_eq!(data.barcode(1).unwrap(), "CELL-B");
    assert_eq!(data.info.gene_names, ["CD3D", "MS4A1", "LYZ"]);
    let points = data.projection("X_umap", "cell_type").unwrap();
    assert_eq!(u32::from_le_bytes(points[12..16].try_into().unwrap()), 3);
    let len = u32::from_le_bytes(points[8..12].try_into().unwrap()) as usize;
    let meta: serde_json::Value = serde_json::from_slice(&points[16..16 + len]).unwrap();
    assert_eq!(meta["categories"][0]["name"], "T cells");
    assert_eq!(meta["categories"][2]["name"], "未标注");
    let start = 16 + len.div_ceil(4) * 4;
    assert_eq!(
        f32::from_le_bytes(points[start..start + 4].try_into().unwrap()),
        -2.
    );
    assert_eq!(before, std::fs::read(path).unwrap());
}
