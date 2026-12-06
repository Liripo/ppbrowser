"""Export a 3D UMAP from the pinned Squidpy Visium example.

Usage: python export-visium-hero.py visium_hne_adata.h5ad output_directory
Verified versions: h5py 3.16.0, NumPy 2.4.6, umap-learn 0.6.0.
"""

import argparse
import json
from pathlib import Path

import h5py
import numpy as np
from umap import UMAP


SOURCE = "https://exampledata.scverse.org/squidpy/visium_hne_adata.h5ad"
ATTRIBUTION = "10x Genomics, Mouse Brain Section (Coronal); processed by Squidpy."
SOURCE_PAGE = "https://www.10xgenomics.com/datasets/mouse-brain-section-coronal-1-standard-1-1-0"
LICENSE = "https://creativecommons.org/licenses/by/4.0/"

REGION_LABELS = {
    "Cortex": "皮层",
    "Fiber_tract": "纤维束",
    "Hippocampus": "海马",
    "Hypothalamus": "下丘脑",
    "Lateral_ventricle": "侧脑室",
    "Pyramidal_layer": "锥体细胞层",
    "Pyramidal_layer_dentate_gyrus": "锥体层与齿状回",
    "Striatum": "纹状体",
    "Thalamus": "丘脑",
}


def region_key(label: str) -> str:
    region, _, suffix = label.rpartition("_")
    return region if suffix.isdigit() else label


def export(input_file: Path, output: Path) -> None:
    with h5py.File(input_file) as source:
        pca = source["obsm/X_pca"][:]
        region_codes = source["obs/cluster"][:]
        source_labels = source["obs/__categories/cluster"].asstr()[:]

    if pca.shape[0] != len(region_codes) or not np.isfinite(pca).all():
        raise ValueError("The source PCA must be finite and match the observation rows.")
    if np.any(region_codes < 0) or np.any(region_codes >= len(source_labels)):
        raise ValueError("The source has unannotated observations.")
    region_keys = [region_key(str(name)) for name in source_labels]
    region_ids = {key: index for index, key in enumerate(REGION_LABELS)}
    cluster = np.array([region_ids[region_keys[code]] for code in region_codes])

    print(f"Fitting 3D UMAP on {len(pca)} observations × {pca.shape[1]} supplied PCs.", flush=True)
    umap = UMAP(
        n_neighbors=15, n_components=3, min_dist=.16, random_state=1758,
        n_jobs=1, compatibility_layout=True,
    )
    embedding = umap.fit_transform(pca)
    # Put the broadest dimension across the display. This is a rigid orientation and uniform scale.
    center = embedding - embedding.mean(axis=0)
    _, _, axes = np.linalg.svd(center, full_matrices=False)
    oriented = center @ axes.T
    oriented -= (oriented.min(axis=0) + oriented.max(axis=0)) / 2
    oriented /= abs(oriented).max()
    records = np.column_stack((oriented, cluster)).astype("<f4")
    if not np.isfinite(records).all():
        raise ValueError("The UMAP contains a non-finite coordinate.")

    output.mkdir(parents=True, exist_ok=True)
    records.tofile(output / "visium-hero.bin")
    metadata = {
        "count": len(records),
        "clusters": list(REGION_LABELS.values()),
        "regionLabels": list(REGION_LABELS),
        "regionGrouping": {str(label): key for label, key in zip(source_labels, region_keys)},
        "source": SOURCE,
        "sourcePage": SOURCE_PAGE,
        "attribution": ATTRIBUTION,
        "license": LICENSE,
        "method": "3D UMAP from the Squidpy example's 50 expression PCs, n_neighbors=15, min_dist=0.16, seed=1758. Numbered subdivisions of identical author-supplied anatomical labels were grouped.",
    }
    (output / "visium-hero.json").write_text(json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    print(f"Wrote {len(records)} UMAP spot records across {len(REGION_LABELS)} regions.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    export(args.input, args.output)
