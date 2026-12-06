use crate::{
    Category, DatasetInfo, compound_column_type, compound_fields, fixed_strings, read_fixed_rows,
    string_attr, strings,
};
use anyhow::{Context, Result, bail, ensure};
use hdf5::{
    Dataset as H5Dataset, File, Group,
    types::{FloatSize, IntSize, TypeDescriptor as Type, VarLenAscii, VarLenUnicode},
};
use std::{collections::BTreeMap, ops::Range};

pub(super) const MAX_CATEGORIES: usize = 512;
const TEXT_BLOCK: usize = 4096;
pub(super) const MISSING: &str = "未标注";

type Groups = (Vec<i32>, Vec<Category>);

enum Values {
    Dataset(H5Dataset),
    Compound(H5Dataset, String),
}

enum Column {
    Categorical(H5Dataset, Values),
    Boolean(Values, Option<H5Dataset>),
    Text(Values, Type, Option<H5Dataset>),
}

pub(super) fn index_name(obs: &Group) -> String {
    if let Ok(name) = string_attr(obs, "_index")
        && obs.link_exists(&name)
    {
        return name;
    }
    if obs.link_exists("_index") {
        "_index".into()
    } else {
        "index".into()
    }
}

pub(super) fn is_obs_column(key: &str, index: &str) -> bool {
    key != index && key != "_index" && key != "__categories"
}

pub(super) fn available(file: &File, rows: usize) -> Result<Vec<String>> {
    let mut keys = Vec::new();
    if let Ok(obs) = file.group("obs") {
        let index = index_name(&obs);
        for key in obs.member_names()? {
            if is_obs_column(&key, &index)
                && group_column(&obs, &key, rows).is_some_and(|column| suitable(&column, rows))
            {
                keys.push(key);
            }
        }
    } else if let Ok(table) = file.dataset("obs")
        && table.shape() == [rows]
    {
        for field in compound_fields(&table)? {
            if is_obs_column(&field.name, "index")
                && compound_column(file, &table, &field.name, field.ty)
                    .is_some_and(|column| suitable(&column, rows))
            {
                keys.push(field.name);
            }
        }
    }
    Ok(keys)
}

fn suitable(column: &Column, rows: usize) -> bool {
    match column {
        Column::Text(values, kind, mask) => text_groups(values, kind, mask.as_ref(), rows, false)
            .is_ok_and(|groups| groups.is_some()),
        _ => true,
    }
}

pub(super) fn read(file: &File, key: &str, info: &DatasetInfo) -> Result<Groups> {
    let rows = info.cells;
    if key.is_empty() {
        return Ok((vec![0; rows], vec![category("全部细胞", rows)]));
    }
    ensure!(
        info.groupings.iter().any(|name| name == key),
        "文件中没有这个分群列"
    );
    let column = if let Ok(obs) = file.group("obs") {
        group_column(&obs, key, rows)
    } else {
        let table = file.dataset("obs")?;
        ensure!(table.shape() == [rows], "旧版分群列长度不一致");
        compound_fields(&table)?
            .into_iter()
            .find(|field| field.name == key)
            .and_then(|field| compound_column(file, &table, key, field.ty))
    };
    match column.context("分群列编码或长度不一致")? {
        Column::Categorical(labels, values) => {
            coded_groups(category_labels(&labels)?, values.codes(rows)?)
        }
        Column::Boolean(values, mask) => {
            let values = values.booleans(rows)?;
            let mask = mask.map(|mask| mask.read_raw::<bool>()).transpose()?;
            let codes = values.into_iter().enumerate().map(|(index, value)| {
                if mask.as_ref().is_some_and(|mask| mask[index]) {
                    -1
                } else {
                    i32::from(value)
                }
            });
            coded_groups(vec!["false".into(), "true".into()], codes)
        }
        Column::Text(values, kind, mask) => {
            text_groups(&values, &kind, mask.as_ref(), rows, true)?.context("分群列超过 512 个类别")
        }
    }
}

pub(super) enum StringGrouping {
    Categories,
    Text,
}

pub(super) fn string_grouping(obs: &Group, key: &str, rows: usize) -> Option<StringGrouping> {
    match group_column(obs, key, rows)? {
        Column::Categorical(labels, _) if is_text(&descriptor(&labels)?) => {
            Some(StringGrouping::Categories)
        }
        Column::Text(..) => Some(StringGrouping::Text),
        _ => None,
    }
}

fn category(name: impl Into<String>, count: usize) -> Category {
    Category {
        name: name.into(),
        count,
    }
}

fn group_column(obs: &Group, key: &str, rows: usize) -> Option<Column> {
    if let Ok(dataset) = obs.dataset(key) {
        if dataset.shape() != [rows] {
            return None;
        }
        let kind = descriptor(&dataset)?;
        let values = Values::Dataset(dataset);
        if let Ok(labels) = obs.dataset(&format!("__categories/{key}")) {
            return categorical(labels, values, &kind);
        }
        return match kind {
            Type::Boolean => Some(Column::Boolean(values, None)),
            ref kind if is_text(kind) => Some(Column::Text(values, kind.clone(), None)),
            _ => None,
        };
    }

    let group = obs.group(key).ok()?;
    if let (Ok(labels), Ok(codes)) = (group.dataset("categories"), group.dataset("codes")) {
        if codes.shape() != [rows] {
            return None;
        }
        let kind = descriptor(&codes)?;
        return categorical(labels, Values::Dataset(codes), &kind);
    }
    let encoding = string_attr(&group, "encoding-type").ok()?;
    let values = group.dataset("values").ok()?;
    let mask = group.dataset("mask").ok()?;
    if values.shape() != [rows] || mask.shape() != [rows] || descriptor(&mask)? != Type::Boolean {
        return None;
    }
    let kind = descriptor(&values)?;
    match encoding.as_str() {
        "nullable-boolean" if kind == Type::Boolean => {
            Some(Column::Boolean(Values::Dataset(values), Some(mask)))
        }
        "nullable-string-array" if is_text(&kind) => {
            Some(Column::Text(Values::Dataset(values), kind, Some(mask)))
        }
        _ => None,
    }
}

fn compound_column(file: &File, table: &H5Dataset, name: &str, kind: Type) -> Option<Column> {
    let values = Values::Compound(table.clone(), name.into());
    if let Ok(labels) = file.dataset(&format!("uns/{name}_categories")) {
        return categorical(labels, values, &kind);
    }
    match kind {
        Type::Boolean => Some(Column::Boolean(values, None)),
        Type::FixedAscii(_) | Type::FixedUnicode(_) => Some(Column::Text(values, kind, None)),
        _ => None,
    }
}

fn descriptor(dataset: &H5Dataset) -> Option<Type> {
    dataset.dtype().ok()?.to_descriptor().ok()
}

fn is_text(kind: &Type) -> bool {
    matches!(
        kind,
        Type::FixedAscii(_) | Type::FixedUnicode(_) | Type::VarLenAscii | Type::VarLenUnicode
    )
}

fn categorical(labels: H5Dataset, values: Values, codes: &Type) -> Option<Column> {
    let kind = descriptor(&labels)?;
    (matches!(codes, Type::Integer(_) | Type::Unsigned(_))
        && labels.ndim() == 1
        && labels.size() <= MAX_CATEGORIES
        && (is_text(&kind)
            || matches!(
                kind,
                Type::Boolean | Type::Float(_) | Type::Integer(_) | Type::Unsigned(_)
            )))
    .then_some(Column::Categorical(labels, values))
}

impl Values {
    fn codes(&self, rows: usize) -> Result<Vec<i32>> {
        match self {
            Self::Dataset(dataset) => Ok(dataset.read_raw()?),
            Self::Compound(table, field) => {
                let memory = compound_column_type(field, &Type::Integer(IntSize::U4))?;
                let bytes =
                    crate::read_bytes(table, &memory, rows.checked_mul(4).context("分群列过大")?)?;
                Ok(bytes
                    .chunks_exact(4)
                    .map(|bytes| i32::from_ne_bytes(bytes.try_into().unwrap()))
                    .collect())
            }
        }
    }

    fn booleans(&self, rows: usize) -> Result<Vec<bool>> {
        match self {
            Self::Dataset(dataset) => Ok(dataset.read_raw()?),
            Self::Compound(table, field) => {
                let memory = compound_column_type(field, &Type::Boolean)?;
                let bytes = crate::read_bytes(table, &memory, rows)?;
                Ok(bytes.iter().map(|&byte| byte != 0).collect())
            }
        }
    }

    fn text(&self, kind: &Type, rows: Range<usize>) -> Result<Vec<String>> {
        let (dataset, ty) = match self {
            Self::Dataset(dataset) => match kind {
                Type::VarLenUnicode => {
                    return Ok(dataset
                        .read_slice_1d::<VarLenUnicode, _>(rows)?
                        .iter()
                        .map(ToString::to_string)
                        .collect());
                }
                Type::VarLenAscii => {
                    return Ok(dataset
                        .read_slice_1d::<VarLenAscii, _>(rows)?
                        .iter()
                        .map(ToString::to_string)
                        .collect());
                }
                _ => (dataset, dataset.dtype()?),
            },
            Self::Compound(table, field) => (table, compound_column_type(field, kind)?),
        };
        fixed_strings(&read_fixed_rows(dataset, &ty, rows)?, kind.size())
    }
}

fn category_labels(dataset: &H5Dataset) -> Result<Vec<String>> {
    macro_rules! labels_as_strings {
        ($kind:ty) => {
            Ok(dataset
                .read_raw::<$kind>()?
                .iter()
                .map(ToString::to_string)
                .collect())
        };
    }
    match dataset.dtype()?.to_descriptor()? {
        Type::Boolean => labels_as_strings!(bool),
        Type::Integer(_) => labels_as_strings!(i64),
        Type::Unsigned(_) => labels_as_strings!(u64),
        Type::Float(FloatSize::U4) => labels_as_strings!(f32),
        Type::Float(_) => labels_as_strings!(f64),
        kind if is_text(&kind) => strings(dataset),
        _ => bail!("不支持的分群类别编码"),
    }
}

fn coded_groups(labels: Vec<String>, values: impl IntoIterator<Item = i32>) -> Result<Groups> {
    let mut categories: Vec<_> = labels.into_iter().map(|name| category(name, 0)).collect();
    let size = categories.len() as i32;
    let codes = values
        .into_iter()
        .map(|value| {
            ensure!(value < size, "分群编码超出范围");
            if value < 0 {
                return Ok(-1);
            }
            categories[value as usize].count += 1;
            Ok(value)
        })
        .collect::<Result<Vec<_>>>()?;
    Ok((codes, categories))
}

fn text_groups(
    values: &Values,
    kind: &Type,
    mask: Option<&H5Dataset>,
    rows: usize,
    store_codes: bool,
) -> Result<Option<Groups>> {
    let mut labels = BTreeMap::<String, (usize, usize)>::new();
    let mut codes = Vec::with_capacity(if store_codes { rows } else { 0 });
    for start in (0..rows).step_by(TEXT_BLOCK) {
        let range = start..(start + TEXT_BLOCK).min(rows);
        let mask = mask
            .map(|mask| mask.read_slice_1d::<bool, _>(range.clone()))
            .transpose()?;
        for (index, name) in values.text(kind, range)?.into_iter().enumerate() {
            let code = if mask.as_ref().is_some_and(|mask| mask[index]) {
                -1
            } else {
                let next = labels.len();
                let (code, count) = labels.entry(name).or_insert((next, 0));
                *count += 1;
                *code as i32
            };
            if labels.len() > MAX_CATEGORIES {
                return Ok(None);
            }
            if store_codes {
                codes.push(code);
            }
        }
    }
    let mut sorted = vec![0; labels.len()];
    let mut categories = Vec::with_capacity(labels.len());
    for (name, (code, count)) in labels {
        sorted[code] = categories.len() as i32;
        categories.push(category(name, count));
    }
    for code in &mut codes {
        if *code >= 0 {
            *code = sorted[*code as usize];
        }
    }
    Ok(Some((codes, categories)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    #[test]
    fn checks_text_cardinality_across_blocks() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let file = File::create(temp.path().join("obs.h5ad"))?;
        let obs = file.create_group("obs")?;
        let rows = TEXT_BLOCK + 1;
        let mut labels = (0..rows)
            .map(|value| VarLenUnicode::from_str(&(value % MAX_CATEGORIES).to_string()))
            .collect::<std::result::Result<Vec<_>, _>>()?;
        obs.new_dataset_builder()
            .with_data(&labels)
            .create("keep")?;
        labels[TEXT_BLOCK] = VarLenUnicode::from_str("extra")?;
        obs.new_dataset_builder()
            .with_data(&labels)
            .create("omit")?;
        assert_eq!(available(&file, rows)?, ["keep"]);
        Ok(())
    }
}
