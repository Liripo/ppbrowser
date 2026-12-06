use ppbrowser_data::{Dataset, DatasetInfo, ObsAnnotation, ObsAnnotationEdit, Transform};
use serde::{Deserialize, Serialize};
mod example;
use std::path::Path;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU64, Ordering},
};

#[derive(Default)]
struct AppState {
    current: Mutex<Option<(u64, Arc<Dataset>)>>,
    generation: AtomicU64,
}
static EXAMPLE_DOWNLOAD: Mutex<()> = Mutex::new(());

async fn cached_example(check: fn(&Path) -> Result<bool, String>) -> Result<bool, String> {
    let root = example::cache_root()?;
    tauri::async_runtime::spawn_blocking(move || check(&root))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn example_cached() -> Result<bool, String> {
    cached_example(example::is_cached).await
}

#[tauri::command]
async fn visium_example_cached() -> Result<bool, String> {
    cached_example(example::is_visium_cached).await
}

#[tauri::command]
async fn covid_example_cached() -> Result<bool, String> {
    cached_example(example::is_covid_cached).await
}

enum PublicExample {
    Pbmc,
    Visium,
    Covid,
}

async fn download_public_example(
    on_progress: tauri::ipc::Channel<example::Progress>,
    dataset: PublicExample,
) -> Result<String, String> {
    let root = example::cache_root()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = EXAMPLE_DOWNLOAD
            .lock()
            .map_err(|_| "示例下载暂时不可用，请重新启动应用")?;
        let progress = |p| {
            let _ = on_progress.send(p);
        };
        let path = match dataset {
            PublicExample::Pbmc => example::download(&root, progress),
            PublicExample::Visium => example::download_visium(&root, progress),
            PublicExample::Covid => example::download_covid(&root, progress),
        }?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn download_example(
    on_progress: tauri::ipc::Channel<example::Progress>,
) -> Result<String, String> {
    download_public_example(on_progress, PublicExample::Pbmc).await
}

#[tauri::command]
async fn download_visium_example(
    on_progress: tauri::ipc::Channel<example::Progress>,
) -> Result<String, String> {
    download_public_example(on_progress, PublicExample::Visium).await
}

#[tauri::command]
async fn download_covid_example(
    on_progress: tauri::ipc::Channel<example::Progress>,
) -> Result<String, String> {
    download_public_example(on_progress, PublicExample::Covid).await
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Opened {
    id: u64,
    managed_example: bool,
    #[serde(flatten)]
    info: DatasetInfo,
}

fn is_managed_example(path: &Path) -> bool {
    example::cache_root()
        .ok()
        .and_then(|root| root.canonicalize().ok())
        .is_some_and(|root| path.parent() == Some(root.as_path()))
}
fn dataset(state: &AppState, id: u64) -> Result<Arc<Dataset>, String> {
    let lock = state
        .current
        .lock()
        .map_err(|_| "数据会话不可用，请重新打开文件")?;
    lock.as_ref()
        .filter(|(i, _)| *i == id)
        .map(|(_, d)| d.clone())
        .ok_or_else(|| "数据会话已切换，请重新加载".into())
}

#[tauri::command]
async fn open_h5ad(
    path: Option<String>,
    require_spatial: Option<bool>,
    state: tauri::State<'_, AppState>,
) -> Result<Option<Opened>, String> {
    let path = match path {
        Some(p) => p,
        None => match rfd::AsyncFileDialog::new()
            .set_title("打开 h5ad 文件")
            .add_filter("AnnData", &["h5ad"])
            .pick_file()
            .await
        {
            Some(file) => file.path().to_string_lossy().into_owned(),
            None => return Ok(None),
        },
    };
    let data = tauri::async_runtime::spawn_blocking(move || {
        Dataset::open(path).map_err(|e| format!("{e:#}"))
    })
    .await
    .map_err(|e| e.to_string())??;
    if require_spatial.unwrap_or_default() && !data.info.has_spatial {
        return Err("空间对齐需要带空间坐标的 h5ad 文件。".into());
    }
    let id = state.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let info = data.info.clone();
    let managed_example = is_managed_example(Path::new(&info.path));
    *state.current.lock().map_err(|_| "数据会话不可用")? = Some((id, Arc::new(data)));
    Ok(Some(Opened {
        id,
        managed_example,
        info,
    }))
}

#[tauri::command]
async fn has_spatial_coordinates(path: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ppbrowser_data::has_spatial_coordinates(path).map_err(|error| format!("{error:#}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_projection(
    id: u64,
    key: String,
    group: String,
    state: tauri::State<'_, AppState>,
) -> Result<tauri::ipc::Response, String> {
    let data = dataset(&state, id)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        data.projection(&key, &group).map_err(|e| format!("{e:#}"))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}
#[tauri::command]
async fn read_expression(
    id: u64,
    gene: String,
    state: tauri::State<'_, AppState>,
) -> Result<tauri::ipc::Response, String> {
    let data = dataset(&state, id)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        data.expression(&gene).map_err(|e| format!("{e:#}"))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn read_mean_expression(
    id: u64,
    genes: Vec<String>,
    state: tauri::State<'_, AppState>,
) -> Result<tauri::ipc::Response, String> {
    let data = dataset(&state, id)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || data.mean_expression(&genes))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| format!("{error:#}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn read_numeric_observation(
    id: u64,
    key: String,
    state: tauri::State<'_, AppState>,
) -> Result<tauri::ipc::Response, String> {
    let data = dataset(&state, id)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        data.numeric_observation(&key)
            .map_err(|error| format!("{error:#}"))
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn read_obs_categories(
    id: u64,
    key: String,
    state: tauri::State<'_, AppState>,
) -> Result<tauri::ipc::Response, String> {
    let data = dataset(&state, id)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || data.observation_categories(&key))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| format!("{error:#}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn read_spatial_reference(
    id: u64,
    state: tauri::State<'_, AppState>,
) -> Result<tauri::ipc::Response, String> {
    let data = dataset(&state, id)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        data.spatial_reference()
            .map_err(|error| format!("{error:#}"))
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(tauri::ipc::Response::new(bytes.unwrap_or_default()))
}

#[tauri::command]
fn cell_name(id: u64, row: usize, state: tauri::State<'_, AppState>) -> Result<String, String> {
    dataset(&state, id)?
        .barcode(row)
        .map(str::to_owned)
        .map_err(|e| e.to_string())
}
#[tauri::command]
fn close_dataset(id: u64, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let mut current = state.current.lock().map_err(|_| "数据会话不可用")?;
    if current
        .as_ref()
        .is_some_and(|(current_id, _)| *current_id == id)
    {
        *current = None;
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Alignment {
    source: String,
    #[serde(default)]
    demo: bool,
    image_name: String,
    image_width: u32,
    image_height: u32,
    transform: Transform,
}
#[tauri::command]
async fn export_alignment(alignment: Alignment) -> Result<Option<String>, String> {
    let matrix =
        ppbrowser_data::transform_matrix(alignment.transform).map_err(|e| e.to_string())?;
    if alignment.image_width == 0 || alignment.image_height == 0 {
        return Err("参考图片尺寸无效".into());
    }
    let document = serde_json::json!({"format":"ppbrowser-spatial-alignment","version":1,
        "source":{"h5ad":alignment.source,"obsm":"spatial","demo":alignment.demo},
        "referenceImage":{"name":alignment.image_name,"width":alignment.image_width,"height":alignment.image_height},
        "coordinateSystem":{"origin":"top-left","x":"right","y":"down","units":"image-pixels"},
        "convention":"[x_image,y_image,1]^T = matrix * [x_spatial,y_spatial,1]^T",
        "transform":alignment.transform,"matrix":matrix});
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("导出空间对齐参数")
        .set_file_name("spatial-alignment.json")
        .add_filter("JSON", &["json"])
        .save_file()
        .await
    else {
        return Ok(None);
    };
    let path = file.path().to_path_buf();
    let name = path.to_string_lossy().into_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let text = serde_json::to_string_pretty(&document).map_err(|e| e.to_string())?;
        std::fs::write(path, text).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Some(name))
}

#[tauri::command]
async fn save_aligned_h5ad(
    id: u64,
    transform: Transform,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    let data = dataset(&state, id)?;
    if !data.info.has_spatial {
        return Err("这个数据集没有可对齐的空间坐标".into());
    }
    ppbrowser_data::transform_matrix(transform).map_err(|error| error.to_string())?;
    let stem = Path::new(&data.info.name)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy();
    let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("另存对齐后的 h5ad")
        .set_file_name(format!("{stem}-aligned.h5ad"))
        .add_filter("AnnData", &["h5ad"])
        .save_file()
        .await
    else {
        return Ok(None);
    };
    let data = dataset(&state, id)?;
    let mut path = file.path().to_path_buf();
    if path.extension().is_none() {
        path.set_extension("h5ad");
    }
    let name = path.to_string_lossy().into_owned();
    tauri::async_runtime::spawn_blocking(move || {
        data.save_aligned_copy(path, transform)
            .map_err(|error| format!("{error:#}"))
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(Some(name))
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum AnnotationMode {
    Copy,
    Replace,
}

#[derive(Deserialize)]
struct AnnotationRequest {
    id: u64,
    mode: AnnotationMode,
    #[serde(flatten)]
    edits: AnnotationEdits,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum AnnotationEdits {
    Batch {
        columns: Vec<AnnotationColumn>,
    },
    Single {
        name: String,
        categories: Vec<String>,
        #[serde(default)]
        overwrite: bool,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnnotationColumn {
    name: String,
    categories: Vec<String>,
    #[serde(default)]
    replace_existing: bool,
}

fn annotation_packet(body: &tauri::ipc::InvokeBody) -> Result<(AnnotationRequest, &[u8]), String> {
    let tauri::ipc::InvokeBody::Raw(packet) = body else {
        return Err("分类数据包格式无效".into());
    };
    let len = packet
        .get(..4)
        .and_then(|length| length.try_into().ok())
        .map(u32::from_le_bytes)
        .filter(|&length| length <= 1024 * 1024)
        .ok_or_else(|| "分类数据包长度无效".to_string())? as usize;
    let (header, codes) = packet
        .get(4..)
        .and_then(|payload| payload.split_at_checked(len))
        .ok_or_else(|| "分类数据包不完整".to_string())?;
    let metadata = serde_json::from_slice(header).map_err(|_| "分类数据包头无效".to_string())?;
    Ok((metadata, codes))
}

#[tauri::command]
async fn save_obs_annotation(
    request: tauri::ipc::Request<'_>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Option<String>, String> {
    let (metadata, raw_codes) = annotation_packet(request.body())?;
    let data = dataset(&state, metadata.id)?;
    let columns = match metadata.edits {
        AnnotationEdits::Batch { columns } => columns,
        AnnotationEdits::Single {
            name,
            categories,
            overwrite,
        } => vec![AnnotationColumn {
            name,
            categories,
            replace_existing: overwrite,
        }],
    };
    let column_bytes = data.info.cells.checked_mul(4).ok_or("分类数据过大")?;
    if columns.is_empty() || column_bytes.checked_mul(columns.len()) != Some(raw_codes.len()) {
        return Err("分类数据与细胞数量不一致".into());
    }
    let edits = columns
        .into_iter()
        .enumerate()
        .map(|(index, column)| ObsAnnotationEdit {
            replace_existing: column.replace_existing,
            annotation: ObsAnnotation {
                name: column.name,
                categories: column.categories,
                codes: raw_codes[index * column_bytes..(index + 1) * column_bytes]
                    .chunks_exact(4)
                    .map(|chunk| i32::from_le_bytes(chunk.try_into().unwrap()))
                    .collect(),
            },
        })
        .collect();
    let output = match metadata.mode {
        AnnotationMode::Copy => {
            let stem = Path::new(&data.info.name)
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy();
            let Some(file) = rfd::AsyncFileDialog::new()
                .set_parent(&window)
                .set_title("另存含分类的 h5ad")
                .set_file_name(format!("{stem}-annotated.h5ad"))
                .add_filter("AnnData", &["h5ad"])
                .save_file()
                .await
            else {
                return Ok(None);
            };
            let mut path = file.path().to_path_buf();
            if path.extension().is_none() {
                path.set_extension("h5ad");
            }
            Some(path)
        }
        AnnotationMode::Replace => {
            if is_managed_example(Path::new(&data.info.path)) {
                return Err("公开示例的分类请另存为新 h5ad".into());
            }
            None
        }
    };
    let data = dataset(&state, metadata.id)?;
    let saved = tauri::async_runtime::spawn_blocking(move || {
        data.save_annotations(output.as_deref(), edits)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| format!("{error:#}"))?;
    Ok(Some(saved.to_string_lossy().into_owned()))
}

pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            open_h5ad,
            has_spatial_coordinates,
            read_projection,
            read_expression,
            read_mean_expression,
            read_numeric_observation,
            read_obs_categories,
            read_spatial_reference,
            cell_name,
            close_dataset,
            export_alignment,
            save_aligned_h5ad,
            save_obs_annotation,
            example_cached,
            download_example,
            visium_example_cached,
            download_visium_example,
            covid_example_cached,
            download_covid_example
        ])
        .run(tauri::generate_context!())
        .expect("无法启动 ppBrowser");
}
