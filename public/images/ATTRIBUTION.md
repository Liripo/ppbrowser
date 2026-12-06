# Preview assets

The homepage preview uses `visium-hero.bin`, derived from the supplied expression PCs in the [Squidpy Visium H&E example](https://squidpy.scverse.org/en/latest/api/squidpy.datasets.visium_hne_adata.html). Each binary record contains four little-endian Float32 values: UMAP X, Y, Z, and an anatomical region index. The nine region labels group numbered subdivisions of the source annotations. Source and settings are in `src/assets/visium-hero.json`. Regenerate with `scripts/export-visium-hero.py`.

The original 10x dataset credits and CC BY 4.0 license apply to this preview and the archived tissue image below.

- Asset: `visium-mouse-brain.png`
- Creator / source: 10x Genomics, **Mouse Brain Section (Coronal)**, published 2020-06-23.
- Dataset: https://www.10xgenomics.com/datasets/mouse-brain-section-coronal-1-standard-1-1-0
- Download: https://cf.10xgenomics.com/samples/spatial-exp/1.1.0/V1_Adult_Mouse_Brain/V1_Adult_Mouse_Brain_spatial.tar.gz
- Archive member: `spatial/tissue_hires_image.png`.
- License: Creative Commons Attribution 4.0 International, https://creativecommons.org/licenses/by/4.0/ . The dataset page expressly grants this license.
- Changes: source PNG copied without pixel edits.
- This asset was used in an earlier homepage preview. It remains here with its attribution.
