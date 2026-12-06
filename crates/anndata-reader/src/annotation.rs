use crate::obs_grouping::{self, MAX_CATEGORIES, StringGrouping};
use crate::{Dataset, axis_index, string_attr, strings};
use anyhow::{Context, Result, bail, ensure};
use hdf5::{
    Attribute, Dataset as H5Dataset, File, Group, LinkType, Location,
    types::{VarLenAscii, VarLenUnicode},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    ffi::CString,
    fs, io,
    path::{Path, PathBuf},
    str::FromStr,
    sync::Mutex,
    time::SystemTime,
};

static ANNOTATION_SAVE: Mutex<()> = Mutex::new(());
const ARRAY_ATTRIBUTES: &[&str] = &["encoding-type", "encoding-version"];

#[derive(Clone, Debug, Deserialize)]
pub struct ObsAnnotation {
    pub name: String,
    pub categories: Vec<String>,
    pub codes: Vec<i32>,
}

pub struct ObsAnnotationEdit {
    pub annotation: ObsAnnotation,
    pub replace_existing: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AnnotationMetadata {
    categories: Vec<String>,
    overwrite_allowed: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct SourceStamp {
    bytes: u64,
    modified: SystemTime,
    created: Option<SystemTime>,
    #[cfg(unix)]
    identity: (u64, u64),
}

impl SourceStamp {
    pub(super) fn read(path: &Path) -> Result<Self> {
        let metadata = fs::symlink_metadata(path).context("无法读取原始 h5ad 文件状态")?;
        ensure!(metadata.is_file(), "原始 h5ad 路径已改变");
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Ok(Self {
            bytes: metadata.len(),
            modified: metadata.modified().context("无法读取 h5ad 修改时间")?,
            created: metadata.created().ok(),
            #[cfg(unix)]
            identity: (metadata.dev(), metadata.ino()),
        })
    }
}

enum CategoricalEncoding {
    Modern,
    Legacy,
}

struct AnnotationTable {
    obs: Group,
    columns: Vec<VarLenUnicode>,
    encoding: CategoricalEncoding,
}

enum ColumnPlan {
    ModernAppend,
    LegacyAppend,
    ModernCategorical(Group),
    ModernText,
    LegacyCategorical(bool),
}

impl Dataset {
    /// Export all row codes, including observations without projection coordinates.
    pub fn observation_categories(&self, key: &str) -> Result<Vec<u8>> {
        self.ensure_annotation_source_unchanged()?;
        ensure!(!key.is_empty(), "请选择分群列");
        let file = File::open(&self.path)?;
        let (codes, categories) = obs_grouping::read(&file, key, &self.info)?;
        let overwrite_allowed = AnnotationTable::open(&file)
            .and_then(|table| table.plan(key, self.info.cells, true))
            .is_ok();
        self.ensure_annotation_source_unchanged()?;
        let metadata = serde_json::to_vec(&AnnotationMetadata {
            categories: categories
                .into_iter()
                .map(|category| category.name)
                .collect(),
            overwrite_allowed,
        })?;
        let total = 4 + metadata.len().next_multiple_of(4);
        let mut packet = Vec::with_capacity(total + codes.len() * 4);
        packet.extend_from_slice(&u32::try_from(metadata.len())?.to_le_bytes());
        packet.extend(metadata);
        packet.resize(total, 0);
        for code in codes {
            packet.extend_from_slice(&code.to_le_bytes());
        }
        Ok(packet)
    }

    /// Add a categorical obs column in original row order.
    /// Use a new destination for a copy, or None to replace the source atomically.
    pub fn save_annotation(
        &self,
        output: Option<&Path>,
        annotation: ObsAnnotation,
    ) -> Result<PathBuf> {
        self.save_annotations(
            output,
            vec![ObsAnnotationEdit {
                annotation,
                replace_existing: false,
            }],
        )
    }

    /// Commit a batch of categorical columns with one atomic file replacement or new copy.
    pub fn save_annotations(
        &self,
        output: Option<&Path>,
        edits: Vec<ObsAnnotationEdit>,
    ) -> Result<PathBuf> {
        ensure!(!edits.is_empty(), "请提供要保存的标注列");
        let mut names = BTreeSet::new();
        let mut prepared = Vec::with_capacity(edits.len());
        for edit in &edits {
            let name = edit.annotation.name.as_str();
            ensure!(names.insert(name), "批量标注中有重复列名");
            ensure!(
                !edit.replace_existing || self.info.groupings.iter().any(|column| column == name),
                "当前数据没有这个可编辑的分群列"
            );
            let labels = validate_annotation(edit, self.info.cells)?;
            prepared.push((edit, labels));
        }
        let destination = output.unwrap_or(&self.path);
        if output.is_some() {
            ensure!(
                destination
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("h5ad")),
                "标注结果必须保存为 .h5ad 文件"
            );
            match fs::symlink_metadata(destination) {
                Ok(_) => bail!("目标文件已存在，请使用新的文件名"),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error).context("无法访问目标文件"),
            }
        }
        let _save = ANNOTATION_SAVE
            .lock()
            .map_err(|_| anyhow::anyhow!("标注保存暂时不可用"))?;
        self.ensure_annotation_source_unchanged()?;
        {
            let file = File::open(&self.path).context("无法读取原始 h5ad 文件")?;
            let table = AnnotationTable::open(&file)?;
            for (edit, _) in &prepared {
                table.plan(
                    &edit.annotation.name,
                    self.info.cells,
                    edit.replace_existing,
                )?;
            }
        }

        let directory = destination
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let mut temporary = tempfile::Builder::new()
            .prefix(".ppbrowser-annotation-")
            .suffix(".part")
            .tempfile_in(directory)
            .context("无法在目标文件夹创建标注副本")?;
        let mut source = fs::File::open(&self.path).context("无法读取原始 h5ad 文件")?;
        let permissions = source.metadata()?.permissions();
        ensure!(
            output.is_some() || !permissions.readonly(),
            "原始文件为只读，请另存为副本"
        );
        let copied =
            io::copy(&mut source, temporary.as_file_mut()).context("无法复制原始 h5ad 文件")?;
        ensure!(
            copied == self.source_stamp.bytes,
            "复制期间原始文件大小发生变化，请重新打开"
        );
        drop(source);
        self.ensure_annotation_source_unchanged()?;

        let copy = File::open_rw(temporary.path()).context("无法打开临时 h5ad 副本")?;
        let row_names = strings(&axis_index(&copy, "obs")?)?;
        ensure!(
            row_names == self.barcodes,
            "文件中的细胞顺序已改变，请重新打开后标注"
        );
        drop(row_names);
        {
            let mut table = AnnotationTable::open(&copy)?;
            let original_columns = table.columns.len();
            for (edit, labels) in prepared {
                table
                    .write(edit, &labels)
                    .with_context(|| format!("无法写入标注列 {}", edit.annotation.name))?;
            }
            if table.columns.len() != original_columns {
                table.write_column_order()?;
            }
        }
        copy.flush()?;
        copy.close()?;
        if output.is_none() {
            temporary.as_file().set_permissions(permissions)?;
        }
        temporary.as_file().sync_all().context("无法同步标注副本")?;
        self.ensure_annotation_source_unchanged()?;

        if output.is_some() {
            temporary.persist_noclobber(destination).map_err(|error| {
                if error.error.kind() == io::ErrorKind::AlreadyExists {
                    anyhow::anyhow!("目标文件已存在，请使用新的文件名")
                } else {
                    anyhow::Error::new(error.error).context("无法保存标注副本")
                }
            })?;
        } else {
            temporary.persist(destination).map_err(|error| {
                anyhow::Error::new(error.error).context("无法替换原始 h5ad 文件")
            })?;
        }
        Ok(destination.to_path_buf())
    }

    fn ensure_annotation_source_unchanged(&self) -> Result<()> {
        ensure!(
            SourceStamp::read(&self.path)? == self.source_stamp,
            "原始 h5ad 文件已修改，请重新打开后保存标注"
        );
        Ok(())
    }
}

fn validate_annotation(edit: &ObsAnnotationEdit, cells: usize) -> Result<Vec<VarLenUnicode>> {
    let annotation = &edit.annotation;
    let name = &annotation.name;
    ensure!(
        !name.is_empty()
            && (edit.replace_existing
                || (name.trim() == name && !name.starts_with('_') && !name.contains('\\')))
            && name != "."
            && name != ".."
            && !name.contains(['/', '\0']),
        "标注列名无效"
    );
    ensure!(
        (1..=MAX_CATEGORIES).contains(&annotation.categories.len()),
        "标注需要 1 到 512 个类别"
    );
    let mut seen = BTreeSet::new();
    let categories: Vec<_> = annotation
        .categories
        .iter()
        .map(|category| {
            ensure!(
                edit.replace_existing || !category.trim().is_empty(),
                "标注类别名称不能为空"
            );
            ensure!(seen.insert(category.as_str()), "标注类别名称不能重复");
            VarLenUnicode::from_str(category).context("标注类别名称无效")
        })
        .collect::<Result<_>>()?;
    ensure!(annotation.codes.len() == cells, "标注数必须与细胞数一致");
    let max_code = categories.len() as i32;
    ensure!(
        annotation
            .codes
            .iter()
            .all(|&code| (-1..max_code).contains(&code)),
        "标注编码超出类别范围"
    );
    Ok(categories)
}

impl AnnotationTable {
    fn open(file: &File) -> Result<Self> {
        local_unshared(file, "obs")?;
        let obs = file
            .group("obs")
            .context("旧版复合 obs 表需要转换为当前 AnnData 格式后才能保存标注")?;
        let columns = column_order(&obs.attr("column-order").context("obs 缺少 column-order")?)?;
        let encoding = match string_attr(&obs, "encoding-version")?.as_str() {
            "0.2.0" => CategoricalEncoding::Modern,
            "0.1.0" => {
                if obs.link_exists("__categories") {
                    local_unshared(&obs, "__categories")?;
                }
                CategoricalEncoding::Legacy
            }
            other => bail!("不支持此 obs 编码版本的标注保存：{other}"),
        };
        Ok(Self {
            obs,
            columns,
            encoding,
        })
    }

    fn has_column(&self, name: &str) -> bool {
        self.columns.iter().any(|column| column.as_str() == name)
    }

    fn plan(&self, name: &str, rows: usize, replace_existing: bool) -> Result<ColumnPlan> {
        let obs = &self.obs;
        ensure!(
            obs_grouping::is_obs_column(name, &obs_grouping::index_name(obs)),
            "不能覆盖细胞索引或保留列名"
        );
        if !replace_existing {
            ensure!(
                !obs.link_exists(name) && !self.has_column(name),
                "已存在同名标注列，请使用新的列名"
            );
            if matches!(self.encoding, CategoricalEncoding::Legacy)
                && let Ok(categories) = obs.group("__categories")
            {
                ensure!(
                    !categories.link_exists(name),
                    "已存在同名标注类别，请使用新的列名"
                );
            }
            return Ok(match self.encoding {
                CategoricalEncoding::Modern => ColumnPlan::ModernAppend,
                CategoricalEncoding::Legacy => ColumnPlan::LegacyAppend,
            });
        }

        local_unshared(obs, name)?;
        let grouping = obs_grouping::string_grouping(obs, name, rows)
            .context("此分群类型无法安全保存为分类列")?;
        match (&self.encoding, grouping) {
            (CategoricalEncoding::Modern, StringGrouping::Categories) => {
                let column = obs.group(name)?;
                ensure!(
                    string_attr(&column, "encoding-type")? == "categorical",
                    "现有列不是 AnnData 分类列"
                );
                standard_dataset(&column, "codes", ARRAY_ATTRIBUTES)?;
                standard_dataset(&column, "categories", ARRAY_ATTRIBUTES)?;
                Ok(ColumnPlan::ModernCategorical(column))
            }
            (CategoricalEncoding::Modern, StringGrouping::Text) => {
                if let Ok(column) = obs.group(name) {
                    standard_attributes(
                        &column,
                        &["encoding-type", "encoding-version", "na-value"],
                    )?;
                    ensure!(
                        column.member_names()?.len() == 2,
                        "此分群列包含无法保留的附加数据"
                    );
                    standard_dataset(&column, "values", ARRAY_ATTRIBUTES)?;
                    standard_dataset(&column, "mask", ARRAY_ATTRIBUTES)?;
                } else {
                    standard_dataset(obs, name, ARRAY_ATTRIBUTES)?;
                }
                Ok(ColumnPlan::ModernText)
            }
            (CategoricalEncoding::Legacy, StringGrouping::Categories) => {
                let categories = obs.group("__categories")?;
                let labels = standard_dataset(&categories, name, &["ordered"])?;
                standard_dataset(obs, name, &["categories"])?;
                let ordered = labels
                    .attr("ordered")
                    .map(|attr| attr.read_scalar::<bool>())
                    .ok()
                    .transpose()?
                    .unwrap_or(false);
                Ok(ColumnPlan::LegacyCategorical(ordered))
            }
            _ => bail!("此编码版本不支持更新该分群列"),
        }
    }

    fn write(&mut self, edit: &ObsAnnotationEdit, labels: &[VarLenUnicode]) -> Result<()> {
        let annotation = &edit.annotation;
        let name = annotation.name.as_str();
        let obs = &self.obs;
        let plan = self.plan(name, annotation.codes.len(), edit.replace_existing)?;
        match plan {
            ColumnPlan::ModernAppend => create_modern(obs, annotation, labels)?,
            ColumnPlan::ModernText => {
                obs.unlink(name)?;
                create_modern(obs, annotation, labels)?;
            }
            ColumnPlan::ModernCategorical(group) => {
                group.unlink("codes")?;
                group.unlink("categories")?;
                write_modern_datasets(&group, &annotation.codes, labels)?;
            }
            ColumnPlan::LegacyAppend => write_legacy(obs, annotation, labels, false)?,
            ColumnPlan::LegacyCategorical(ordered) => {
                obs.unlink(name)?;
                obs.group("__categories")?.unlink(name)?;
                write_legacy(obs, annotation, labels, ordered)?;
            }
        }
        if !self.has_column(name) {
            self.columns.push(VarLenUnicode::from_str(name)?);
        }
        Ok(())
    }

    fn write_column_order(&self) -> Result<()> {
        self.obs.delete_attr("column-order")?;
        self.obs
            .new_attr_builder()
            .with_data(&self.columns)
            .create("column-order")?;
        Ok(())
    }
}

fn local_unshared(group: &Group, name: &str) -> Result<()> {
    ensure!(
        group.link_info(name)?.link_type == LinkType::Hard,
        "不能替换链接到其他位置的标注数据"
    );
    ensure!(
        group.loc_info_by_name(name)?.num_links == 1,
        "不能替换共享的标注数据"
    );
    Ok(())
}

fn standard_attributes(location: &Location, supported: &[&str]) -> Result<()> {
    ensure!(
        location
            .attr_names()?
            .iter()
            .all(|name| supported.contains(&name.as_str())),
        "此分群列包含无法保留的自定义属性"
    );
    Ok(())
}

fn standard_dataset(group: &Group, name: &str, supported: &[&str]) -> Result<H5Dataset> {
    local_unshared(group, name)?;
    let dataset = group.dataset(name)?;
    standard_attributes(&dataset, supported)?;
    Ok(dataset)
}

fn column_order(attribute: &Attribute) -> Result<Vec<VarLenUnicode>> {
    ensure!(attribute.ndim() == 1, "obs 的 column-order 必须是一维");
    if attribute.size() == 0 {
        return Ok(Vec::new());
    }
    if let Ok(columns) = attribute.read_raw::<VarLenUnicode>() {
        return Ok(columns);
    }
    attribute
        .read_raw::<VarLenAscii>()?
        .into_iter()
        .map(|name| VarLenUnicode::from_str(name.as_str()).map_err(Into::into))
        .collect()
}

fn create_modern(
    obs: &Group,
    annotation: &ObsAnnotation,
    categories: &[VarLenUnicode],
) -> Result<()> {
    let group = obs.create_group(annotation.name.as_str())?;
    set_encoding(&group, "categorical")?;
    group
        .new_attr::<bool>()
        .create("ordered")?
        .write_scalar(&false)?;
    write_modern_datasets(&group, &annotation.codes, categories)
}

fn write_modern_datasets(group: &Group, codes: &[i32], categories: &[VarLenUnicode]) -> Result<()> {
    let codes = group
        .new_dataset_builder()
        .with_data(codes)
        .create("codes")?;
    set_encoding(&codes, "array")?;
    let labels = group
        .new_dataset_builder()
        .with_data(categories)
        .create("categories")?;
    set_encoding(&labels, "string-array")
}

fn write_legacy(
    obs: &Group,
    annotation: &ObsAnnotation,
    categories: &[VarLenUnicode],
    ordered: bool,
) -> Result<()> {
    let name = annotation.name.as_str();
    let categories_group = if obs.link_exists("__categories") {
        obs.group("__categories")?
    } else {
        obs.create_group("__categories")?
    };
    let labels = categories_group
        .new_dataset_builder()
        .with_data(categories)
        .create(name)?;
    labels
        .new_attr::<bool>()
        .create("ordered")?
        .write_scalar(&ordered)?;
    let codes = obs
        .new_dataset_builder()
        .with_data(&annotation.codes)
        .create(name)?;
    add_legacy_categories_reference(&codes, &categories_group, name)?;
    Ok(())
}

fn set_encoding(location: &Location, kind: &str) -> Result<()> {
    for (key, value) in [("encoding-type", kind), ("encoding-version", "0.2.0")] {
        location
            .new_attr::<VarLenUnicode>()
            .create(key)?
            .write_scalar(&VarLenUnicode::from_str(value)?)?;
    }
    Ok(())
}

fn add_legacy_categories_reference(codes: &H5Dataset, group: &Group, name: &str) -> Result<()> {
    use hdf5_sys::{
        h5a::{H5Acreate2, H5Awrite},
        h5p::H5P_DEFAULT,
        h5r::{H5R_OBJECT1, H5Rcreate, hobj_ref_t},
        h5t::H5T_STD_REF_OBJ,
    };
    let name = CString::new(name)?;
    let space = hdf5::Dataspace::try_new(())?;
    let mut reference: hobj_ref_t = 0;
    // SAFETY: the scalar legacy object reference points to a dataset created in this
    // same file. Its representation matches H5T_STD_REF_OBJ, with all calls locked.
    hdf5::sync::sync(|| unsafe {
        let status = H5Rcreate(
            (&mut reference as *mut hobj_ref_t).cast(),
            group.id(),
            name.as_ptr(),
            H5R_OBJECT1,
            -1,
        );
        ensure!(status >= 0, "无法创建旧版类别引用");
        let ty = *H5T_STD_REF_OBJ;
        let id = H5Acreate2(
            codes.id(),
            c"categories".as_ptr(),
            ty,
            space.id(),
            H5P_DEFAULT,
            H5P_DEFAULT,
        );
        ensure!(id >= 0, "无法创建旧版类别引用属性");
        let attribute = hdf5::from_id::<Attribute>(id)?;
        ensure!(
            H5Awrite(attribute.id(), ty, (&reference as *const hobj_ref_t).cast()) >= 0,
            "无法写入旧版类别引用"
        );
        Ok(())
    })
}
