//! Inspect a real h5ad using the same read-only path as ppBrowser.
fn main() -> anyhow::Result<()> {
    let path = std::env::args().nth(1).expect("usage: inspect <file.h5ad>");
    let data = ppbrowser_data::Dataset::open(path)?;
    println!("{} cells, {} genes", data.info.cells, data.info.genes);
    println!(
        "projections: {:?}; groups: {:?}",
        data.info.projections, data.info.groupings
    );
    if let Some(key) = data.info.projections.first() {
        let group = data
            .info
            .groupings
            .first()
            .map(String::as_str)
            .unwrap_or("");
        let packet = data.projection(key, group)?;
        println!("{}: {} binary bytes", key, packet.len());
    }
    if let Some(gene) = data.info.gene_names.first() {
        println!(
            "{}: {} expression bytes",
            gene,
            data.expression(gene)?.len()
        );
    }
    Ok(())
}
