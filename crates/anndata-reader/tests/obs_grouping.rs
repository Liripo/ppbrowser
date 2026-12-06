mod common;

use hdf5::{
    File, Group,
    types::{FixedAscii, VarLenUnicode},
};
use ppbrowser_data::Dataset;
use serde_json::Value;
use std::str::FromStr;

fn encoding(group: &Group, kind: &str) {
    group
        .new_attr::<VarLenUnicode>()
        .create("encoding-type")
        .unwrap()
        .write_scalar(&VarLenUnicode::from_str(kind).unwrap())
        .unwrap();
}

fn projection(data: &Dataset, key: &str) -> (Value, Vec<u32>) {
    let packet = data.projection("spatial", key).unwrap();
    let len = u32::from_le_bytes(packet[8..12].try_into().unwrap()) as usize;
    let count = u32::from_le_bytes(packet[12..16].try_into().unwrap()) as usize;
    let payload = 16 + len.div_ceil(4) * 4;
    let codes = packet[payload + count * 8..payload + count * 12]
        .chunks_exact(4)
        .map(|bytes| u32::from_le_bytes(bytes.try_into().unwrap()))
        .collect();
    let meta: Value = serde_json::from_slice(&packet[16..16 + len]).unwrap();
    (meta["categories"].clone(), codes)
}

#[test]
fn projects_boolean_fixed_text_nullable_and_numeric_label_categories() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("obs.h5ad");
    common::fixture(&path, "dense").unwrap();
    {
        let file = File::open_rw(&path).unwrap();
        let obs = file.group("obs").unwrap();
        obs.new_dataset_builder()
            .with_data(&[true, false, true, false])
            .create("flag")
            .unwrap();
        let sample =
            ["BB", "AA", "BB", "AA"].map(|value| FixedAscii::<2>::from_ascii(value).unwrap());
        obs.new_dataset_builder()
            .with_data(&sample)
            .create("_sample")
            .unwrap();
        obs.new_dataset_builder()
            .with_data(&[0_i32, 1, 1, 0])
            .create("_counts")
            .unwrap();

        let nullable = obs.create_group("nullable_flag").unwrap();
        encoding(&nullable, "nullable-boolean");
        nullable
            .new_dataset_builder()
            .with_data(&[true, false, false, false])
            .create("values")
            .unwrap();
        nullable
            .new_dataset_builder()
            .with_data(&[false, true, false, false])
            .create("mask")
            .unwrap();

        let nullable = obs.create_group("nullable_sample").unwrap();
        encoding(&nullable, "nullable-string-array");
        let sample = ["组织B", "占位", "组织A", "组织B"]
            .map(|value| VarLenUnicode::from_str(value).unwrap());
        nullable
            .new_dataset_builder()
            .with_data(&sample)
            .create("values")
            .unwrap();
        nullable
            .new_dataset_builder()
            .with_data(&[false, true, false, false])
            .create("mask")
            .unwrap();

        let numeric = obs.create_group("ordered_score").unwrap();
        encoding(&numeric, "categorical");
        numeric
            .new_dataset_builder()
            .with_data(&[0_i8, 1, -1, 0])
            .create("codes")
            .unwrap();
        numeric
            .new_dataset_builder()
            .with_data(&[0.2_f32, 0.5])
            .create("categories")
            .unwrap();

        let malformed = obs.create_group("malformed").unwrap();
        encoding(&malformed, "categorical");
        malformed
            .new_dataset::<i8>()
            .shape([2, 2])
            .create("codes")
            .unwrap();
        malformed
            .new_dataset_builder()
            .with_data(&[1_i32, 2])
            .create("categories")
            .unwrap();
    }

    let data = Dataset::open(path).unwrap();
    let mut groupings = data.info.groupings.clone();
    groupings.sort_unstable();
    assert_eq!(
        groupings,
        [
            "_sample",
            "flag",
            "leiden",
            "nullable_flag",
            "nullable_sample",
            "ordered_score"
        ]
    );
    assert_eq!(data.info.numeric_groupings, ["_counts"]);
    assert_eq!(projection(&data, "flag").1, [1, 0, 1, 0]);
    assert_eq!(projection(&data, "_sample").1, [1, 0, 1, 0]);
    let (categories, codes) = projection(&data, "nullable_flag");
    assert_eq!(codes, [1, 2, 0, 0]);
    assert_eq!(
        categories[2],
        serde_json::json!({"name": "未标注", "count": 1})
    );
    let (categories, codes) = projection(&data, "nullable_sample");
    assert_eq!(codes, [1, 2, 0, 1]);
    assert_eq!(
        categories[0],
        serde_json::json!({"name": "组织A", "count": 1})
    );
    assert_eq!(
        categories[1],
        serde_json::json!({"name": "组织B", "count": 2})
    );
    assert_eq!(
        categories[2],
        serde_json::json!({"name": "未标注", "count": 1})
    );
    let (categories, codes) = projection(&data, "ordered_score");
    assert_eq!(codes, [0, 1, 2, 0]);
    assert_eq!(categories[0]["name"], "0.2");
    assert_eq!(categories[1]["name"], "0.5");
}

#[test]
fn projects_legacy_compound_text_and_boolean_fields() {
    #[derive(Clone, hdf5::H5Type)]
    #[repr(C)]
    struct Observation {
        index: FixedAscii<8>,
        sample: FixedAscii<8>,
        qc_pass: bool,
        count: u32,
    }

    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("legacy.h5ad");
    common::fixture(&path, "dense").unwrap();
    {
        let file = File::open_rw(&path).unwrap();
        file.unlink("obs").unwrap();
        let rows = ["CELL-A", "CELL-B", "CELL-C", "CELL-D"].map(|name| {
            let qc_pass = name != "CELL-C";
            Observation {
                index: FixedAscii::from_ascii(name).unwrap(),
                sample: FixedAscii::from_ascii(if qc_pass { "treated" } else { "control" })
                    .unwrap(),
                qc_pass,
                count: 9,
            }
        });
        file.new_dataset_builder()
            .with_data(&rows)
            .create("obs")
            .unwrap();
    }
    let data = Dataset::open(path).unwrap();
    assert_eq!(data.info.groupings, ["sample", "qc_pass"]);
    assert_eq!(data.info.numeric_groupings, ["count"]);
    let (sample, codes) = projection(&data, "sample");
    assert_eq!(sample[1]["name"], "treated");
    assert_eq!(codes, [1, 1, 0, 1]);
    assert_eq!(projection(&data, "qc_pass").1, [1, 1, 0, 1]);
}
