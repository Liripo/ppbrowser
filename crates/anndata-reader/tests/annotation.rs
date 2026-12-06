mod common;

use hdf5::{File, Group, types::VarLenUnicode};
use ppbrowser_data::{Dataset, ObsAnnotation, ObsAnnotationEdit};
use std::{fs, io::Write, str::FromStr};

fn annotation() -> ObsAnnotation {
    ObsAnnotation {
        name: "人工标注".into(),
        categories: vec!["细胞 A".into(), "细胞 B".into()],
        codes: vec![1, 0, -1, 1],
    }
}

fn set_columns(obs: &Group, names: &[&str]) {
    let names: Vec<_> = names
        .iter()
        .map(|name| VarLenUnicode::from_str(name).unwrap())
        .collect();
    obs.delete_attr("column-order").unwrap();
    obs.new_attr_builder()
        .with_data(&names)
        .create("column-order")
        .unwrap();
}

fn columns(obs: &Group) -> Vec<String> {
    obs.attr("column-order")
        .unwrap()
        .read_raw::<VarLenUnicode>()
        .unwrap()
        .iter()
        .map(ToString::to_string)
        .collect()
}

fn read_categories(data: &Dataset, key: &str) -> (serde_json::Value, Vec<i32>) {
    let packet = data.observation_categories(key).unwrap();
    let length = u32::from_le_bytes(packet[..4].try_into().unwrap()) as usize;
    let metadata = serde_json::from_slice(&packet[4..4 + length]).unwrap();
    let codes = packet[4 + length.next_multiple_of(4)..]
        .chunks_exact(4)
        .map(|bytes| i32::from_le_bytes(bytes.try_into().unwrap()))
        .collect();
    (metadata, codes)
}

fn edit(name: &str, labels: &[&str], codes: &[i32], replace_existing: bool) -> ObsAnnotationEdit {
    ObsAnnotationEdit {
        annotation: ObsAnnotation {
            name: name.into(),
            categories: labels.iter().map(|&label| label.into()).collect(),
            codes: codes.to_vec(),
        },
        replace_existing,
    }
}

fn encoding(group: &Group, value: &str) {
    group
        .new_attr::<VarLenUnicode>()
        .create("encoding-type")
        .unwrap()
        .write_scalar(&VarLenUnicode::from_str(value).unwrap())
        .unwrap();
}

#[test]
fn saves_modern_annotation_copy_and_preserves_existing_data() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.h5ad");
    let output = temp.path().join("annotated.h5ad");
    common::fixture(&source, "csr_matrix").unwrap();
    {
        let file = File::open_rw(&source).unwrap();
        set_columns(&file.group("obs").unwrap(), &["leiden"]);
    }
    let original = fs::read(&source).unwrap();
    let data = Dataset::open(&source).unwrap();
    assert_eq!(
        data.save_annotation(Some(&output), annotation()).unwrap(),
        output
    );
    assert_eq!(fs::read(&source).unwrap(), original);

    let output_data = Dataset::open(&output).unwrap();
    assert_eq!(output_data.barcode(2).unwrap(), "CELL-C");
    assert_eq!(
        output_data.expression("MS4A1").unwrap(),
        data.expression("MS4A1").unwrap()
    );
    assert_eq!(
        output_data.projection("spatial", "leiden").unwrap(),
        data.projection("spatial", "leiden").unwrap()
    );
    assert!(output_data.info.groupings.contains(&annotation().name));
    let packet = output_data
        .projection("spatial", &annotation().name)
        .unwrap();
    let size = u32::from_le_bytes(packet[8..12].try_into().unwrap()) as usize;
    let meta: serde_json::Value = serde_json::from_slice(&packet[16..16 + size]).unwrap();
    assert_eq!(meta["categories"][0]["name"], "细胞 A");
    assert_eq!(meta["categories"][1]["count"], 2);
    assert_eq!(meta["categories"][2]["name"], "未标注");

    let saved = File::open(output).unwrap();
    let obs = saved.group("obs").unwrap();
    assert_eq!(columns(&obs), ["leiden", "人工标注"]);
    assert_eq!(
        obs.dataset("人工标注/codes")
            .unwrap()
            .read_raw::<i32>()
            .unwrap(),
        annotation().codes
    );
}

#[test]
fn replaces_in_place_and_rejects_saves_from_the_stale_session() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.h5ad");
    common::fixture(&source, "dense").unwrap();
    let data = Dataset::open(&source).unwrap();
    assert_eq!(
        data.save_annotation(None, annotation()).unwrap(),
        source.canonicalize().unwrap()
    );
    let saved = fs::read(&source).unwrap();
    let mut another = annotation();
    another.name = "another".into();
    assert!(
        data.save_annotation(None, another)
            .unwrap_err()
            .to_string()
            .contains("已修改")
    );
    assert_eq!(fs::read(&source).unwrap(), saved);
    assert!(
        Dataset::open(source)
            .unwrap()
            .info
            .groupings
            .contains(&annotation().name)
    );
}

#[test]
fn rejects_invalid_input_and_a_destination_that_already_exists() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.h5ad");
    let output = temp.path().join("existing.h5ad");
    common::fixture(&source, "dense").unwrap();
    fs::write(&output, b"do not overwrite").unwrap();
    let original = fs::read(&source).unwrap();
    let data = Dataset::open(&source).unwrap();
    assert!(data.save_annotation(Some(&output), annotation()).is_err());
    assert!(data.save_annotation(Some(&source), annotation()).is_err());
    let mut invalid = annotation();
    invalid.codes[0] = -2;
    assert!(data.save_annotation(None, invalid).is_err());
    let mut duplicate = annotation();
    duplicate.name = "leiden".into();
    assert!(data.save_annotation(None, duplicate).is_err());
    assert_eq!(fs::read(&source).unwrap(), original);
    assert_eq!(fs::read(&output).unwrap(), b"do not overwrite");

    fs::OpenOptions::new()
        .append(true)
        .open(&source)
        .unwrap()
        .write_all(b"external change")
        .unwrap();
    let changed = fs::read(&source).unwrap();
    assert!(data.save_annotation(None, annotation()).is_err());
    assert_eq!(fs::read(&source).unwrap(), changed);
}

#[test]
fn saves_legacy_annotation_using_an_object_reference_to_its_categories() {
    use hdf5_sys::{
        h5a::H5Aread,
        h5r::{H5R_OBJECT1, H5Rget_name, hobj_ref_t},
        h5t::H5T_STD_REF_OBJ,
    };
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.h5ad");
    let output = temp.path().join("annotated.h5ad");
    let updated = temp.path().join("updated.h5ad");
    common::fixture(&source, "dense").unwrap();
    {
        let file = File::open_rw(&source).unwrap();
        let obs = file.group("obs").unwrap();
        obs.attr("encoding-version")
            .unwrap()
            .write_scalar(&VarLenUnicode::from_str("0.1.0").unwrap())
            .unwrap();
        obs.unlink("leiden").unwrap();
        obs.new_dataset_builder()
            .with_data(&[1_i32, 2, 3, 4])
            .create("library")
            .unwrap();
        set_columns(&obs, &["library"]);
    }
    let data = Dataset::open(&source).unwrap();
    data.save_annotation(Some(&output), annotation()).unwrap();
    {
        let file = File::open_rw(&output).unwrap();
        file.dataset("obs/__categories/人工标注")
            .unwrap()
            .attr("ordered")
            .unwrap()
            .write_scalar(&true)
            .unwrap();
    }
    let reopened = Dataset::open(&output).unwrap();
    assert!(reopened.info.groupings.contains(&annotation().name));
    assert!(reopened.projection("X_umap", &annotation().name).is_ok());
    assert_eq!(
        read_categories(&reopened, &annotation().name).0["overwriteAllowed"],
        true
    );
    reopened
        .save_annotations(
            Some(&updated),
            vec![edit(
                "人工标注",
                &["细胞 A", "细胞 B", "新增"],
                &[2, 0, -1, 1],
                true,
            )],
        )
        .unwrap();
    let edited = Dataset::open(&updated).unwrap();
    assert_eq!(read_categories(&edited, "人工标注").1, [2, 0, -1, 1]);
    let file = File::open(updated).unwrap();
    let obs = file.group("obs").unwrap();
    assert_eq!(columns(&obs), ["library", "人工标注"]);
    let codes = obs.dataset("人工标注").unwrap();
    assert_eq!(codes.read_raw::<i32>().unwrap(), [2, 0, -1, 1]);
    assert_eq!(
        obs.dataset("library").unwrap().read_raw::<i32>().unwrap(),
        [1, 2, 3, 4]
    );
    assert!(
        obs.dataset("__categories/人工标注")
            .unwrap()
            .attr("ordered")
            .unwrap()
            .read_scalar::<bool>()
            .unwrap()
    );
    let categories = codes.attr("categories").unwrap();
    let mut reference = 0 as hobj_ref_t;
    let mut target = [0_u8; 128];
    // SAFETY: the buffers hold one scalar legacy reference and the target name.
    let length = hdf5::sync::sync(|| unsafe {
        assert!(
            H5Aread(
                categories.id(),
                *H5T_STD_REF_OBJ,
                (&mut reference as *mut hobj_ref_t).cast()
            ) >= 0
        );
        H5Rget_name(
            codes.id(),
            H5R_OBJECT1,
            (&reference as *const hobj_ref_t).cast(),
            target.as_mut_ptr().cast(),
            target.len(),
        )
    });
    assert_eq!(
        std::str::from_utf8(&target[..length as usize]).unwrap(),
        "/obs/__categories/人工标注"
    );
}

#[test]
fn saves_existing_and_new_columns_in_one_batch_without_losing_unplottable_rows() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.h5ad");
    let output = temp.path().join("annotated.h5ad");
    let column = "_curated label ";
    common::fixture(&source, "dense").unwrap();
    {
        let file = File::open_rw(&source).unwrap();
        let obs = file.group("obs").unwrap();
        let existing = obs.create_group(column).unwrap();
        encoding(&existing, "categorical");
        existing
            .new_attr::<bool>()
            .create("ordered")
            .unwrap()
            .write_scalar(&true)
            .unwrap();
        let labels =
            [" earlier ", "未分类", ""].map(|value| VarLenUnicode::from_str(value).unwrap());
        existing
            .new_dataset_builder()
            .with_data(&labels)
            .create("categories")
            .unwrap();
        existing
            .new_dataset_builder()
            .with_data(&[0_i8, -1, 2, 1])
            .create("codes")
            .unwrap();
        set_columns(&obs, &[column, "leiden"]);
    }
    let original = fs::read(&source).unwrap();
    let data = Dataset::open(&source).unwrap();
    let (metadata, mut codes) = read_categories(&data, column);
    assert_eq!(
        metadata,
        serde_json::json!({"categories": [" earlier ", "未分类", ""], "overwriteAllowed": true})
    );
    assert_eq!(codes, [0, -1, 2, 1]);
    // The fourth observation has no valid UMAP coordinates and keeps its real `未分类` category.
    assert_eq!(
        data.projection("X_umap", column).unwrap()[12..16],
        3_u32.to_le_bytes()
    );
    codes[0] = 3;
    data.save_annotations(
        Some(&output),
        vec![
            edit(column, &[" earlier ", "未分类", "", "new"], &codes, true),
            edit("reviewed", &["yes"], &[0, -1, -1, -1], false),
        ],
    )
    .unwrap();
    assert_eq!(fs::read(&source).unwrap(), original);
    let saved = Dataset::open(&output).unwrap();
    assert_eq!(read_categories(&saved, column).1, [3, -1, 2, 1]);
    assert_eq!(read_categories(&saved, "reviewed").1, [0, -1, -1, -1]);
    assert_eq!(
        saved.projection("X_umap", "leiden").unwrap(),
        data.projection("X_umap", "leiden").unwrap()
    );
    let file = File::open(output).unwrap();
    let obs = file.group("obs").unwrap();
    assert_eq!(columns(&obs), [column, "leiden", "reviewed"]);
    assert!(
        obs.group(column)
            .unwrap()
            .attr("ordered")
            .unwrap()
            .read_scalar::<bool>()
            .unwrap()
    );
}

#[test]
fn converts_modern_nullable_text_and_rejects_unsupported_or_partial_batch_edits() {
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source.h5ad");
    let output = temp.path().join("annotated.h5ad");
    common::fixture(&source, "dense").unwrap();
    {
        let file = File::open_rw(&source).unwrap();
        let obs = file.group("obs").unwrap();
        let text = obs.create_group("region").unwrap();
        encoding(&text, "nullable-string-array");
        let labels = ["réserve", "placeholder", "", "réserve"]
            .map(|value| VarLenUnicode::from_str(value).unwrap());
        text.new_dataset_builder()
            .with_data(&labels)
            .create("values")
            .unwrap();
        text.new_dataset_builder()
            .with_data(&[false, true, false, false])
            .create("mask")
            .unwrap();
        obs.new_dataset_builder()
            .with_data(&[true, false, true, false])
            .create("flag")
            .unwrap();
        set_columns(&obs, &["leiden", "region", "flag"]);
    }
    let data = Dataset::open(&source).unwrap();
    assert_eq!(
        read_categories(&data, "region"),
        (
            serde_json::json!({"categories": ["", "réserve"], "overwriteAllowed": true}),
            vec![1, -1, 0, 1]
        )
    );
    assert_eq!(read_categories(&data, "flag").0["overwriteAllowed"], false);
    let original = fs::read(&source).unwrap();
    assert!(
        data.save_annotations(
            None,
            vec![
                edit("append_first", &["new"], &[0; 4], false),
                edit("flag", &["new"], &[0; 4], true),
            ]
        )
        .is_err()
    );
    assert!(
        data.save_annotations(
            Some(&output),
            vec![
                edit("append_first", &["new"], &[0; 4], false),
                edit("region", &["new"], &[0; 4], false),
            ]
        )
        .is_err()
    );
    assert_eq!(fs::read(&source).unwrap(), original);
    assert!(!output.exists());
    data.save_annotations(
        None,
        vec![edit("region", &["", "réserve", "new"], &[1, 2, 0, 1], true)],
    )
    .unwrap();
    let saved = Dataset::open(&source).unwrap();
    assert_eq!(
        read_categories(&saved, "region"),
        (
            serde_json::json!({"categories": ["", "réserve", "new"], "overwriteAllowed": true}),
            vec![1, 2, 0, 1]
        )
    );
    let file = File::open(source).unwrap();
    let obs = file.group("obs").unwrap();
    assert_eq!(columns(&obs), ["leiden", "region", "flag"]);
    assert!(obs.group("region").unwrap().dataset("codes").is_ok());
}
