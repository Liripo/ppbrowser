import type { Projection } from "./data";

export interface ObsAnnotation {
  name: string;
  categories: string[];
  codes: Int32Array;
}

export interface AnnotationDraft extends ObsAnnotation {
  replaceExisting: boolean;
}

export interface AnnotationColumn extends ObsAnnotation {
  overwriteAllowed: boolean;
}

export const unassignedLabel = "未分类";

export function assignAnnotation(previous: ObsAnnotation | null, name: string, category: string,
  rows: Uint32Array, cells: number): ObsAnnotation {
  const categories = [...(previous?.categories ?? [])];
  let code = categories.indexOf(category);
  if (code === -1) {
    code = categories.length;
    categories.push(category);
  }
  const codes = previous ? previous.codes.slice() : new Int32Array(cells).fill(-1);
  for (const row of rows) {
    if (row >= cells) throw new Error("选区包含无效的细胞行号");
    codes[row] = code;
  }
  return { name, categories, codes };
}

export function annotationProjection(source: Projection, draft: ObsAnnotation): Projection {
  const categories = draft.categories.map(name => ({ name, count: 0 }));
  const missing = categories.length;
  let missingCount = 0;
  const codes = new Uint32Array(source.rows.length);
  for (let index = 0; index < source.rows.length; index++) {
    const category = draft.codes[source.rows[index]];
    const code = category >= 0 ? category : missing;
    codes[index] = code;
    if (code === missing) missingCount++;
    else categories[code].count++;
  }
  if (missingCount) {
    let name = unassignedLabel;
    while (draft.categories.includes(name)) name += "（缺失值）";
    categories.push({ name, count: missingCount });
  }
  return { ...source, codes, categories };
}
