//! Pinned public examples, downloaded on request and cached after validation.
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

struct FileSpec {
    name: &'static str,
    url: &'static str,
    bytes: u64,
    sha256: &'static str,
}
const EXAMPLE: FileSpec = FileSpec {
    name: "pbmc68k.h5ad",
    url: "https://ndownloader.figshare.com/files/27686886",
    bytes: 123_707_283,
    sha256: "c93b1ccad909b6a41539a57975737bd946ea1becce066c250aca129d8dfa26fb",
};

// Full 10x Genomics adult mouse brain H&E section from the Squidpy v1.8.4 registry.
// Source deposit: https://doi.org/10.6084/m9.figshare.13604186.v1.
const VISIUM: FileSpec = FileSpec {
    name: "visium-hne-mouse-brain.h5ad",
    url: "https://exampledata.scverse.org/squidpy/visium_hne_adata.h5ad",
    bytes: 329_316_778,
    sha256: "3571e6b84dd32c73ece8ae0bebbd4758e77c6fdd321b2bbe0d4ffa8ed56e1cbe",
};

// Melms et al., Nature 2021, pinned CELLxGENE dataset version 1792df55-7cfe-4564-afcf-4bb3ffb73bc0.
const COVID: FileSpec = FileSpec {
    name: "covid19-lung.h5ad",
    url: "https://datasets.cellxgene.cziscience.com/1792df55-7cfe-4564-afcf-4bb3ffb73bc0.h5ad",
    bytes: 501_862_578,
    sha256: "9069f88efdd4d01c968d3b599330ae38f31b6a0647c44dfc38eccc7c3955e244",
};

/// Shared by the desktop app and real-data tests, independent of the bundle ID.
pub fn cache_root() -> Result<PathBuf, String> {
    dirs::cache_dir()
        .map(|path| path.join("ppbrowser").join("examples"))
        .ok_or_else(|| "无法定位应用缓存目录".into())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub status: &'static str,
    pub received: u64,
    pub total: u64,
}

fn cache_present(path: &Path, spec: &FileSpec) -> Result<bool, String> {
    match fs::metadata(path) {
        Ok(metadata) => Ok(metadata.is_file() && metadata.len() == spec.bytes),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("无法读取示例缓存：{e}")),
    }
}

fn matches_download(path: &Path, spec: &FileSpec) -> Result<bool, String> {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(format!("无法读取示例缓存：{e}")),
    };
    if file.metadata().map_err(|e| e.to_string())?.len() != spec.bytes {
        return Ok(false);
    }
    let mut hash = Sha256::new();
    let mut buffer = [0_u8; 65_536];
    loop {
        let n = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    Ok(format!("{:x}", hash.finalize()) == spec.sha256)
}

pub fn is_cached(root: &Path) -> Result<bool, String> {
    cache_present(&root.join(EXAMPLE.name), &EXAMPLE)
}

pub fn is_visium_cached(root: &Path) -> Result<bool, String> {
    cache_present(&root.join(VISIUM.name), &VISIUM)
}

pub fn is_covid_cached(root: &Path) -> Result<bool, String> {
    cache_present(&root.join(COVID.name), &COVID)
}

fn ensure_cached(
    root: &Path,
    spec: &FileSpec,
    fetch: impl FnOnce(&mut File) -> Result<(), String>,
    progress: impl Fn(Progress),
) -> Result<PathBuf, String> {
    let path = root.join(spec.name);
    if cache_present(&path, spec)? {
        progress(Progress {
            status: "ready",
            received: spec.bytes,
            total: spec.bytes,
        });
        return Ok(path);
    }
    fs::create_dir_all(root).map_err(|e| format!("无法创建示例缓存：{e}"))?;
    // A partial transfer is never visible as a usable .h5ad. Drop removes it on error.
    let mut temporary = tempfile::Builder::new()
        .prefix("ppbrowser-example-")
        .suffix(".part")
        .tempfile_in(root)
        .map_err(|e| e.to_string())?;
    fetch(temporary.as_file_mut())?;
    temporary.as_file_mut().flush().map_err(|e| e.to_string())?;
    progress(Progress {
        status: "verifying",
        received: spec.bytes,
        total: spec.bytes,
    });
    if !matches_download(temporary.path(), spec)? {
        return Err("示例文件校验失败，请重试下载".into());
    }
    temporary.as_file().sync_all().map_err(|e| e.to_string())?;
    temporary
        .persist(&path)
        .map_err(|e| format!("无法保存示例缓存：{e}"))?;
    progress(Progress {
        status: "ready",
        received: spec.bytes,
        total: spec.bytes,
    });
    Ok(path)
}

pub fn download(root: &Path, progress: impl Fn(Progress)) -> Result<PathBuf, String> {
    download_pinned(root, &EXAMPLE, progress)
}

pub fn download_visium(root: &Path, progress: impl Fn(Progress)) -> Result<PathBuf, String> {
    download_pinned(root, &VISIUM, progress)
}

pub fn download_covid(root: &Path, progress: impl Fn(Progress)) -> Result<PathBuf, String> {
    download_pinned(root, &COVID, progress)
}

fn download_pinned(
    root: &Path,
    spec: &FileSpec,
    progress: impl Fn(Progress),
) -> Result<PathBuf, String> {
    ensure_cached(
        root,
        spec,
        |file| {
            progress(Progress {
                status: "downloading",
                received: 0,
                total: spec.bytes,
            });
            let client = reqwest::blocking::Client::builder()
                .https_only(true)
                .connect_timeout(Duration::from_secs(15))
                .timeout(Duration::from_secs(1_800))
                .user_agent("ppBrowser/0.1.0")
                .build()
                .map_err(|e| e.to_string())?;
            let mut response = client
                .get(spec.url)
                .send()
                .and_then(|r| r.error_for_status())
                .map_err(|e| format!("示例下载失败，请检查网络后重试：{e}"))?;
            let mut buffer = [0_u8; 65_536];
            let mut received = 0_u64;
            loop {
                let n = response
                    .read(&mut buffer)
                    .map_err(|e| format!("示例下载中断，请重试：{e}"))?;
                if n == 0 {
                    break;
                }
                received += n as u64;
                if received > spec.bytes {
                    return Err("示例文件大小与发布版本不符".into());
                }
                file.write_all(&buffer[..n])
                    .map_err(|e| format!("无法写入示例缓存：{e}"))?;
                progress(Progress {
                    status: "downloading",
                    received,
                    total: spec.bytes,
                });
            }
            Ok(())
        },
        &progress,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    const PAYLOAD: &[u8] = b"verified example";
    fn test_spec() -> FileSpec {
        FileSpec {
            name: "test.h5ad",
            url: "https://example.invalid/test.h5ad",
            bytes: PAYLOAD.len() as u64,
            sha256: "75076b1fa43d142a330af798bc61705013d233fbbb52fbb33f21a0546869a1d6",
        }
    }
    #[test]
    fn existing_cache_does_not_require_download_checksum() {
        let root = tempfile::tempdir().unwrap();
        let spec = FileSpec {
            sha256: "checksum is only needed for a new download",
            ..test_spec()
        };
        let path = root.path().join(spec.name);
        fs::write(&path, PAYLOAD).unwrap();
        assert_eq!(
            ensure_cached(
                root.path(),
                &spec,
                |_| panic!("existing cache must open without checking its download checksum"),
                |progress| assert_eq!(progress.status, "ready"),
            )
            .unwrap(),
            path
        );
    }
    #[test]
    fn reuses_verified_cache_without_network() {
        let root = tempfile::tempdir().unwrap();
        let spec = test_spec();
        let path = ensure_cached(
            root.path(),
            &spec,
            |f| f.write_all(PAYLOAD).map_err(|e| e.to_string()),
            |_| {},
        )
        .unwrap();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        assert_eq!(
            ensure_cached(
                root.path(),
                &spec,
                |_| panic!("cache hit must not download"),
                |_| {}
            )
            .unwrap(),
            path
        );
        assert_eq!(fs::metadata(path).unwrap().modified().unwrap(), modified);
    }
    #[test]
    fn failed_or_corrupt_download_leaves_no_partial_cache_and_can_retry() {
        let root = tempfile::tempdir().unwrap();
        let spec = test_spec();
        assert!(
            ensure_cached(
                root.path(),
                &spec,
                |f| {
                    f.write_all(b"partial").unwrap();
                    Err("connection lost".into())
                },
                |_| {}
            )
            .is_err()
        );
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
        assert!(
            ensure_cached(
                root.path(),
                &spec,
                |f| f.write_all(b"wrong").map_err(|e| e.to_string()),
                |_| {}
            )
            .is_err()
        );
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
        assert!(
            ensure_cached(
                root.path(),
                &spec,
                |f| f
                    .write_all(&[b'x'; PAYLOAD.len()])
                    .map_err(|e| e.to_string()),
                |_| {},
            )
            .is_err()
        );
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
        fs::write(root.path().join(spec.name), b"truncated").unwrap();
        let path = ensure_cached(
            root.path(),
            &spec,
            |f| f.write_all(PAYLOAD).map_err(|e| e.to_string()),
            |_| {},
        )
        .unwrap();
        assert_eq!(fs::read(path).unwrap(), PAYLOAD);
    }
    #[test]
    #[ignore = "uses the app cache; downloads only if missing, or imports PPBROWSER_COVID_FIXTURE"]
    fn public_covid_download_cache_and_real_reader() {
        let root = cache_root().unwrap();
        if !is_covid_cached(&root).unwrap()
            && let Some(fixture) = std::env::var_os("PPBROWSER_COVID_FIXTURE")
        {
            assert!(matches_download(Path::new(&fixture), &COVID).unwrap());
            fs::create_dir_all(&root).unwrap();
            fs::copy(fixture, root.join(COVID.name)).unwrap();
        }
        let path = download_covid(&root, |_| {}).unwrap();
        let data = ppbrowser_data::Dataset::open(&path).unwrap();
        assert_eq!((data.info.cells, data.info.genes), (116_313, 33_523));
        assert!(!data.info.has_spatial);
        assert!(data.info.projections.iter().any(|key| key == "X_UMAP"));
        for key in ["cell_type", "cell_type_fine", "disease", "donor_id", "sex"] {
            assert!(data.info.groupings.iter().any(|name| name == key), "{key}");
        }
        assert!(data.info.numeric_groupings.iter().any(|key| key == "age"));
        let points = data.projection("X_UMAP", "cell_type").unwrap();
        assert_eq!(
            u32::from_le_bytes(points[12..16].try_into().unwrap()),
            116_313
        );
        assert_eq!(
            data.expression("ENSG00000168484").unwrap().len(),
            116_313 * 4
        );
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        assert_eq!(
            download_covid(&root, |p| assert_eq!(p.status, "ready")).unwrap(),
            path
        );
        assert_eq!(modified, fs::metadata(&path).unwrap().modified().unwrap());
        assert!(is_covid_cached(&root).unwrap());
    }

    #[test]
    #[ignore = "uses the app cache; downloads the pinned PBMC68K only if missing"]
    fn public_example_download_cache_and_real_reader() {
        let root = cache_root().unwrap();
        let path = download(&root, |_| {}).unwrap();
        let data = ppbrowser_data::Dataset::open(&path).unwrap();
        assert_eq!((data.info.cells, data.info.genes), (65_877, 33_939));
        assert!(!data.info.has_spatial);
        assert!(data.info.projections.iter().any(|s| s == "X_tsne"));
        assert!(data.info.groupings.iter().any(|s| s == "celltype"));
        let points = data.projection("X_tsne", "celltype").unwrap();
        assert_eq!(
            u32::from_le_bytes(points[12..16].try_into().unwrap()),
            65_877
        );
        assert_eq!(data.expression("CD3D").unwrap().len(), 65_877 * 4);
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        assert_eq!(
            download(&root, |progress| assert_eq!(progress.status, "ready")).unwrap(),
            path
        );
        assert_eq!(modified, fs::metadata(&path).unwrap().modified().unwrap());
        assert!(is_cached(&root).unwrap());
    }

    #[test]
    #[ignore = "uses the app cache; downloads only if missing, or imports PPBROWSER_VISIUM_FIXTURE"]
    fn public_visium_download_cache_and_real_reader() {
        let root = cache_root().unwrap();
        if !is_visium_cached(&root).unwrap()
            && let Some(fixture) = std::env::var_os("PPBROWSER_VISIUM_FIXTURE")
        {
            assert!(matches_download(Path::new(&fixture), &VISIUM).unwrap());
            fs::create_dir_all(&root).unwrap();
            fs::copy(fixture, root.join(VISIUM.name)).unwrap();
        }
        let path = download_visium(&root, |_| {}).unwrap();
        assert!(is_visium_cached(&root).unwrap());

        let data = ppbrowser_data::Dataset::open(&path).unwrap();
        assert_eq!((data.info.cells, data.info.genes), (2_688, 18_078));
        assert!(data.info.has_spatial);
        assert!(data.info.groupings.iter().any(|key| key == "cluster"));
        let points = data.projection("spatial", "cluster").unwrap();
        assert_eq!(
            u32::from_le_bytes(points[12..16].try_into().unwrap()),
            2_688
        );

        let image = data.spatial_reference().unwrap().unwrap();
        let width = u32::from_le_bytes(image[0..4].try_into().unwrap()) as usize;
        let height = u32::from_le_bytes(image[4..8].try_into().unwrap()) as usize;
        let scale = f64::from_le_bytes(image[8..16].try_into().unwrap());
        let spot_diameter = f64::from_le_bytes(image[16..24].try_into().unwrap());
        assert_eq!(image.len(), 24 + width * height * 3);
        assert_eq!((width, height), (1_921, 2_000));
        assert_eq!(scale, 0.17011142);
        assert!((spot_diameter - 89.44476048022638).abs() < 1e-10);
        let metadata_size = u32::from_le_bytes(points[8..12].try_into().unwrap()) as usize;
        let metadata: serde_json::Value =
            serde_json::from_slice(&points[16..16 + metadata_size]).unwrap();
        let bounds = metadata["bounds"].as_array().unwrap();
        let mapped = |index: usize| bounds[index].as_f64().unwrap() * scale;
        assert!((0. ..=width as f64).contains(&mapped(0)));
        assert!((0. ..=width as f64).contains(&mapped(2)));
        assert!((0. ..=height as f64).contains(&mapped(1)));
        assert!((0. ..=height as f64).contains(&mapped(3)));

        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        assert_eq!(
            download_visium(&root, |progress| assert_eq!(progress.status, "ready")).unwrap(),
            path
        );
        assert_eq!(modified, fs::metadata(&path).unwrap().modified().unwrap());
    }
}
