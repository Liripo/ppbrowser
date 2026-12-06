mod common;

use ndarray::{array, s};
use ppbrowser_data::Dataset;

fn decode(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(4)
        .map(|bytes| f32::from_le_bytes(bytes.try_into().unwrap()))
        .collect()
}

#[test]
fn mean_expression_uses_distinct_columns_and_includes_sparse_zeros() {
    for layout in ["dense", "csr_matrix", "csc_matrix"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mean.h5ad");
        common::fixture(&path, layout).unwrap();
        let original = std::fs::read(&path).unwrap();
        let dataset = Dataset::open(&path).unwrap();

        let genes = ["LYZ".into(), "CD3D".into(), "LYZ".into()];
        let values = dataset.mean_expression(&genes).unwrap();
        assert_eq!(values.len(), dataset.info.cells * 4);
        assert_eq!(decode(&values), [1.5, 0.0, 5.0, 3.5], "{layout}");
        assert_eq!(
            decode(&dataset.mean_expression(&["MS4A1".into()]).unwrap()),
            decode(&dataset.expression("MS4A1").unwrap())
        );

        assert!(dataset.mean_expression(&[]).is_err());
        let error = dataset
            .mean_expression(&["LYZ".into(), "UNKNOWN".into()])
            .unwrap_err();
        assert!(error.to_string().contains("UNKNOWN"));
        assert_eq!(original, std::fs::read(path).unwrap());
    }
}

#[test]
fn mean_expression_rejects_nonfinite_selected_values() {
    for layout in ["dense", "csr_matrix", "csc_matrix"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("invalid-expression.h5ad");
        common::fixture(&path, layout).unwrap();
        let dataset = Dataset::open(&path).unwrap();
        {
            let file = hdf5::File::open_rw(&path).unwrap();
            if layout == "dense" {
                file.dataset("X")
                    .unwrap()
                    .write_slice(&array![[f32::NAN]], s![0..1, 0..1])
                    .unwrap();
            } else {
                file.dataset("X/data")
                    .unwrap()
                    .write_slice(&array![f32::NAN], s![0..1])
                    .unwrap();
            }
        }

        assert!(
            dataset
                .mean_expression(&["CD3D".into(), "LYZ".into()])
                .is_err(),
            "{layout}"
        );
        let unaffected = dataset
            .mean_expression(&["LYZ".into(), "MS4A1".into()])
            .unwrap();
        assert_eq!(decode(&unaffected), [1.0, 1.5, 5.5, 3.5], "{layout}");
    }
}
