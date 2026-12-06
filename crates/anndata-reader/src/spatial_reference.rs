use crate::Dataset;
use anyhow::{Context, Result};
use hdf5::{
    File, Group, H5Type, LinkType,
    plist::dataset_create::Layout,
    types::{FloatSize, IntSize, TypeDescriptor},
};
use ndarray::{Ix3, s};

const MAX_DIMENSION: usize = 4_096;
const MAX_PIXELS: usize = 8 * 1024 * 1024;
const CHUNK_VALUES: usize = 256 * 1024;

impl Dataset {
    /// Read a single-library Visium tissue image as width:u32, height:u32, scale:f64,
    /// spot_diameter_fullres:f64, then row-major RGB bytes. Header values are little-endian.
    /// The scale maps original obsm/spatial coordinates to image pixels; zero diameter
    /// means the original-coordinate spot diameter is unavailable.
    pub fn spatial_reference(&self) -> Result<Option<Vec<u8>>> {
        if !self.info.has_spatial {
            return Ok(None);
        }
        let file = File::open(&self.path)?;
        let Some(spatial) = local_group(&file, "uns").and_then(|uns| local_group(&uns, "spatial"))
        else {
            return Ok(None);
        };
        let libraries = spatial.member_names()?;
        let [key] = libraries.as_slice() else {
            return Ok(None);
        };
        let Some(library) = local_group(&spatial, key) else {
            return Ok(None);
        };
        let (Some(images), Some(scales)) = (
            local_group(&library, "images"),
            local_group(&library, "scalefactors"),
        ) else {
            return Ok(None);
        };

        let spot_diameter = positive_number(&scales, "spot_diameter_fullres");
        for key in ["hires", "lowres"] {
            if let Some(packet) = read_image(&images, &scales, key, spot_diameter)? {
                return Ok(Some(packet));
            }
        }
        Ok(None)
    }
}

fn local_group(group: &Group, key: &str) -> Option<Group> {
    if group.link_info(key).ok()?.link_type != LinkType::Hard {
        return None;
    }
    group.group(key).ok()
}

fn local_dataset(group: &Group, key: &str) -> Option<hdf5::Dataset> {
    if group.link_info(key).ok()?.link_type != LinkType::Hard {
        return None;
    }
    let dataset = group.dataset(key).ok()?;
    let layout = dataset.create_plist().ok()?;
    (layout.external().is_empty() && layout.layout() != Layout::Virtual).then_some(dataset)
}

fn positive_number(group: &Group, key: &str) -> Option<f64> {
    let dataset = local_dataset(group, key)?;
    if dataset.size() != 1 {
        return None;
    }
    let values = dataset.read_raw::<f64>().ok()?;
    let [value] = values.as_slice() else {
        return None;
    };
    (value.is_finite() && *value > 0.).then_some(*value)
}

fn read_image(
    images: &Group,
    scales: &Group,
    key: &str,
    spot_diameter: Option<f64>,
) -> Result<Option<Vec<u8>>> {
    let (Some(image), Some(scale)) = (
        local_dataset(images, key),
        positive_number(scales, &format!("tissue_{key}_scalef")),
    ) else {
        return Ok(None);
    };

    let shape = image.shape();
    let &[height, width, channels] = shape.as_slice() else {
        return Ok(None);
    };
    if !(1..=MAX_DIMENSION).contains(&width)
        || !(1..=MAX_DIMENSION).contains(&height)
        || width * height > MAX_PIXELS
        || !matches!(channels, 3 | 4)
    {
        return Ok(None);
    }

    let mut packet = Vec::with_capacity(24 + width * height * 3);
    packet.extend_from_slice(&(width as u32).to_le_bytes());
    packet.extend_from_slice(&(height as u32).to_le_bytes());
    packet.extend_from_slice(&scale.to_le_bytes());
    packet.extend_from_slice(&spot_diameter.unwrap_or(0.).to_le_bytes());
    let dims = [height, width, channels];
    let decoded = match image.dtype()?.to_descriptor()? {
        TypeDescriptor::Unsigned(IntSize::U1) => append_rgb::<u8>(&image, dims, &mut packet, Some),
        TypeDescriptor::Float(FloatSize::U4 | FloatSize::U8) => {
            append_rgb::<f64>(&image, dims, &mut packet, |value| {
                value
                    .is_finite()
                    .then(|| (value.clamp(0., 1.) * 255.).round() as u8)
            })
        }
        _ => return Ok(None),
    }?;
    Ok(decoded.then_some(packet))
}

fn append_rgb<T: H5Type + Copy>(
    image: &hdf5::Dataset,
    [height, width, channels]: [usize; 3],
    output: &mut Vec<u8>,
    convert: impl Fn(T) -> Option<u8>,
) -> Result<bool> {
    let rows = (CHUNK_VALUES / (width * channels)).max(1);
    for first in (0..height).step_by(rows) {
        let last = height.min(first + rows);
        let values = image.read_slice::<T, _, Ix3>(s![first..last, .., ..])?;
        let values = values.as_slice().context("组织切片像素不是连续数组")?;
        for pixel in values.chunks_exact(channels) {
            for &component in &pixel[..3] {
                let Some(value) = convert(component) else {
                    return Ok(false);
                };
                output.push(value);
            }
        }
    }
    Ok(true)
}
