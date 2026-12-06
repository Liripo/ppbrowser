#[path = "../tests/common/mod.rs"]
mod common;
fn main() {
    let path = std::env::args()
        .nth(1)
        .expect("usage: make_fixture <output.h5ad>");
    common::fixture(std::path::Path::new(&path), "dense").unwrap();
    println!("Created {path}");
}
