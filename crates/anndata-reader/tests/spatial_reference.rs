mod common;

use hdf5::{File, Group};
use ppbrowser_data::Dataset;
use ndarray::array;

fn visium_library(file: &File, name: &str) -> (Group, Group) {
    let library = file.create_group(&format!("uns/spatial/{name}")).unwrap();
    let images = library.create_group("images").unwrap();
    let scalefactors = library.create_group("scalefactors").unwrap();
    (images, scalefactors)
}

fn scale(group: &Group, key: &str, factor: f64) {
    group
        .new_dataset::<f64>()
        .shape(())
        .create(key)
        .unwrap()
        .write_scalar(&factor)
        .unwrap();
}

fn header(packet: &[u8]) -> (u32, u32, f64, f64) {
    (
        u32::from_le_bytes(packet[0..4].try_into().unwrap()),
        u32::from_le_bytes(packet[4..8].try_into().unwrap()),
        f64::from_le_bytes(packet[8..16].try_into().unwrap()),
        f64::from_le_bytes(packet[16..24].try_into().unwrap()),
    )
}

#[test]
fn returns_hires_rgb_bytes_and_refuses_ambiguous_libraries() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("visium.h5ad");
    common::fixture(&path, "dense").unwrap();
    let dataset = Dataset::open(&path).unwrap();
    assert!(dataset.spatial_reference().unwrap().is_none());
    {
        let file = File::open_rw(&path).unwrap();
        let (images, scales) = visium_library(&file, "slide");
        images
            .new_dataset_builder()
            .with_data(&array![[[1_u8, 2, 3, 4], [5, 6, 7, 8]]])
            .create("hires")
            .unwrap();
        images
            .new_dataset_builder()
            .with_data(&array![[[8_u8, 9, 10]]])
            .create("lowres")
            .unwrap();
        scale(&scales, "tissue_hires_scalef", 0.125);
        scale(&scales, "tissue_lowres_scalef", 0.05);
        scales
            .new_dataset_builder()
            .with_data(&[72.5_f32])
            .create("spot_diameter_fullres")
            .unwrap();
    }
    let packet = dataset.spatial_reference().unwrap().unwrap();
    assert_eq!(header(&packet), (2, 1, 0.125, 72.5));
    assert_eq!(&packet[24..], &[1, 2, 3, 5, 6, 7]);
    {
        let file = File::open_rw(&path).unwrap();
        visium_library(&file, "second-slide");
    }
    assert!(dataset.spatial_reference().unwrap().is_none());
}

#[test]
fn falls_back_to_a_valid_lowres_float_image() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("lowres.h5ad");
    common::fixture(&path, "dense").unwrap();
    {
        let file = File::open_rw(&path).unwrap();
        let (images, scales) = visium_library(&file, "slide");
        images
            .new_dataset::<u8>()
            .shape((1, 4097, 3))
            .create("hires")
            .unwrap();
        images
            .new_dataset_builder()
            .with_data(&array![[[0_f32, 0.5, 1.]], [[1.3, -0.1, 0.25]]])
            .create("lowres")
            .unwrap();
        scale(&scales, "tissue_hires_scalef", 0.125);
        scale(&scales, "tissue_lowres_scalef", 0.05);
    }
    let dataset = Dataset::open(&path).unwrap();
    let packet = dataset.spatial_reference().unwrap().unwrap();
    assert_eq!(header(&packet), (1, 2, 0.05, 0.));
    assert_eq!(&packet[24..], &[0, 128, 255, 255, 0, 64]);
    {
        let file = File::open_rw(&path).unwrap();
        let scales = file.group("uns/spatial/slide/scalefactors").unwrap();
        scale(&scales, "spot_diameter_fullres", f64::NAN);
    }
    let packet = dataset.spatial_reference().unwrap().unwrap();
    assert_eq!(header(&packet), (1, 2, 0.05, 0.));
    {
        let file = File::open_rw(&path).unwrap();
        let lowres = file.dataset("uns/spatial/slide/images/lowres").unwrap();
        lowres
            .write(&array![[[0_f32, f32::NAN, 1.]], [[1., 0., 0.25]]])
            .unwrap();
    }
    assert!(dataset.spatial_reference().unwrap().is_none());
}
