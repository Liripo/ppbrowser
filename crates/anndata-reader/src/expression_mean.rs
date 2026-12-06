use crate::{Dataset, string_attr};
use anyhow::{Context, Result, bail, ensure};
use hdf5::{Dataset as H5Dataset, Group, types::TypeDescriptor};
use ndarray::s;
use std::collections::HashSet;

const BLOCK_ENTRIES: usize = 1_000_000;

impl Dataset {
    /// Return the per-cell arithmetic mean of distinct requested X columns.
    /// Sparse entries that are absent contribute zero to the mean.
    pub fn mean_expression(&self, genes: &[String]) -> Result<Vec<u8>> {
        let columns = self.expression_columns(genes)?;
        let file = hdf5::File::open(&self.path)?;
        let mut sums = vec![0.0; self.info.cells];
        if let Ok(dataset) = file.dataset("X") {
            ensure!(
                dataset.shape() == [sums.len(), self.info.genes],
                "表达矩阵与 obs / var 索引形状不一致"
            );
            accumulate_dense(&dataset, &columns, &mut sums)?;
        } else {
            let group = file.group("X").context("文件缺少表达矩阵 X")?;
            let encoding = string_attr(&group, "encoding-type")?;
            let row_major = match encoding.as_str() {
                "csr_matrix" => true,
                "csc_matrix" => false,
                _ => bail!("暂不支持的 X 编码：{encoding}"),
            };
            let (rows, cols) = (sums.len(), self.info.genes);
            let shape = group.attr("shape")?.read_raw::<u64>()?;
            ensure!(
                shape == [rows as u64, cols as u64],
                "表达矩阵与 obs / var 索引形状不一致"
            );
            let (major, minor) = if row_major {
                (rows, cols)
            } else {
                (cols, rows)
            };
            let sparse = SparseExpression::open(&group, major, minor)?;
            if row_major {
                sparse.accumulate_rows(&columns, &mut sums)?;
            } else {
                sparse.accumulate_columns(&columns, &mut sums)?;
            }
        }

        let mut bytes = Vec::with_capacity(sums.len() * 4);
        let divisor = columns.len() as f64;
        for sum in sums {
            let value = (sum / divisor) as f32;
            ensure!(
                value.is_finite(),
                "平均表达值包含 NaN、Infinity 或超出 Float32 范围"
            );
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        Ok(bytes)
    }

    fn expression_columns(&self, genes: &[String]) -> Result<Vec<usize>> {
        ensure!(!genes.is_empty(), "请至少选择一个基因");
        let mut requested: HashSet<_> = genes.iter().map(String::as_str).collect();
        let mut columns = Vec::with_capacity(requested.len());
        for (index, gene) in self.info.gene_names.iter().enumerate() {
            if requested.remove(gene.as_str()) {
                columns.push(index);
                if requested.is_empty() {
                    return Ok(columns);
                }
            }
        }
        if let Some(gene) = genes.iter().find(|gene| requested.contains(gene.as_str())) {
            bail!("var_names 中找不到基因：{gene}");
        }
        Ok(columns)
    }
}

fn accumulate_dense(dataset: &H5Dataset, columns: &[usize], sums: &mut [f64]) -> Result<()> {
    for run in columns.chunk_by(|previous, next| *previous + 1 == *next) {
        for columns in run.chunks(BLOCK_ENTRIES) {
            let start = columns[0];
            let stop = start + columns.len();
            let block_rows = BLOCK_ENTRIES / columns.len();
            for (block, sums) in sums.chunks_mut(block_rows).enumerate() {
                let first = block * block_rows;
                let last = first + sums.len();
                let values = dataset.read_slice_2d::<f64, _>(s![first..last, start..stop])?;
                for (sum, row) in sums.iter_mut().zip(values.outer_iter()) {
                    *sum += row.sum();
                }
            }
        }
    }
    Ok(())
}

struct SparseExpression {
    offsets: Vec<usize>,
    indices: H5Dataset,
    values: H5Dataset,
    minor: usize,
}

impl SparseExpression {
    fn open(group: &Group, major: usize, minor: usize) -> Result<Self> {
        let pointers = group.dataset("indptr")?;
        let indices = group.dataset("indices")?;
        let values = group.dataset("data")?;
        ensure!(
            pointers.shape() == [major + 1],
            "稀疏表达矩阵 indptr 长度不一致"
        );
        ensure!(
            indices.ndim() == 1 && values.shape() == indices.shape(),
            "稀疏表达矩阵索引与数值长度不一致"
        );
        for dataset in [&pointers, &indices] {
            ensure!(
                matches!(
                    dataset.dtype()?.to_descriptor()?,
                    TypeDescriptor::Integer(_) | TypeDescriptor::Unsigned(_)
                ),
                "稀疏表达矩阵索引必须是整数"
            );
        }
        let offsets: Vec<_> = pointers
            .read_raw::<i64>()?
            .into_iter()
            .map(usize::try_from)
            .collect::<Result<_, _>>()
            .context("稀疏表达矩阵 indptr 超出范围")?;
        ensure!(
            offsets.first() == Some(&0)
                && offsets.last() == Some(&indices.size())
                && offsets.is_sorted(),
            "稀疏表达矩阵 indptr 损坏"
        );
        Ok(Self {
            offsets,
            indices,
            values,
            minor,
        })
    }

    fn for_each_entry(
        &self,
        start: usize,
        stop: usize,
        mut visit: impl FnMut(usize, usize, f64),
    ) -> Result<()> {
        for first in (start..stop).step_by(BLOCK_ENTRIES) {
            let last = first.saturating_add(BLOCK_ENTRIES).min(stop);
            let indices = self.indices.read_slice_1d::<i64, _>(s![first..last])?;
            let values = self.values.read_slice_1d::<f64, _>(s![first..last])?;
            for (index, (&minor_index, &value)) in indices.iter().zip(values.iter()).enumerate() {
                let minor_index =
                    usize::try_from(minor_index).context("稀疏表达矩阵索引超出范围")?;
                ensure!(minor_index < self.minor, "稀疏表达矩阵索引超出范围");
                visit(first + index, minor_index, value);
            }
        }
        Ok(())
    }

    fn accumulate_rows(&self, columns: &[usize], sums: &mut [f64]) -> Result<()> {
        let mut selected = vec![false; self.minor];
        for &column in columns {
            selected[column] = true;
        }
        let mut row = 0;
        self.for_each_entry(0, self.indices.size(), |offset, column, value| {
            if selected[column] {
                while self.offsets[row + 1] <= offset {
                    row += 1;
                }
                sums[row] += value;
            }
        })
    }

    fn accumulate_columns(&self, columns: &[usize], sums: &mut [f64]) -> Result<()> {
        for &column in columns {
            self.for_each_entry(
                self.offsets[column],
                self.offsets[column + 1],
                |_, row, value| {
                    sums[row] += value;
                },
            )?;
        }
        Ok(())
    }
}
