import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ reducedMotion: "reduce" });

async function openFixture(page: Page, geneCount = 3) {
  await page.addInitScript((geneCount) => {
    const calls: { command: string; args: Record<string, unknown> }[] = [];
    const saves: { header: unknown; codes: number[][] }[] = [];
    const firstGenes = geneCount > 3 ? ["CD3D-AS1", "CD3D", "CD8A", "MS4A1"] : ["CD3D", "CD8A", "MS4A1"];
    const markers = Array.from({ length: geneCount - firstGenes.length }, (_, index) =>
      `Marker${String(index + firstGenes.length + 1).padStart(5, "0")}`);
    const rows = [2, 0, 3, 1];
    const columns = new Map<string, { categories: string[]; codes: number[] }>([
      ["cell_type", { categories: ["左簇", "右簇"], codes: [0, 1, 0, 1] }],
      ["treatment", { categories: ["vehicle", "treated"], codes: [0, 1, 0, 1] }],
    ]);
    let nextId = 1;
    Object.assign(window, {
      isTauri: true,
      exploreCalls: calls,
      annotationSaves: saves,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string, args: Record<string, unknown> = {}) {
          calls.push({ command, args });
          switch (command) {
            case "example_cached":
            case "visium_example_cached":
              return false;
            case "open_h5ad":
              return {
                id: nextId++, name: "explore-fixture.h5ad", path: "C:/fixtures/explore-fixture.h5ad",
                cells: 4, genes: geneCount, bytes: 1024, geneNames: [...firstGenes, ...markers],
                groupings: [...columns.keys()], numericGroupings: ["score"], projections: ["X_umap"], hasSpatial: false,
              };
            case "read_projection": {
              const column = columns.get(String(args.group));
              const groups = column ? [...column.categories, "未分类"] : ["全部细胞"];
              const codes = rows.map(row => column ? (column.codes[row] < 0 ? groups.length - 1 : column.codes[row]) : 0);
              const categories = groups.map((name, code) => ({ name, count: codes.filter(value => value === code).length }));
              if (categories.at(-1)?.name === "未分类" && categories.at(-1)?.count === 0) categories.pop();
              const metadata = new TextEncoder().encode(JSON.stringify({
                categories,
                total: 4, invalid: 0, bounds: [-2, -2, 2, 2],
              }));
              const offset = 16 + Math.ceil(metadata.byteLength / 4) * 4;
              const packet = new ArrayBuffer(offset + 64);
              const header = new DataView(packet);
              new Uint8Array(packet).set(new TextEncoder().encode("PPB1"));
              header.setUint32(4, 1, true);
              header.setUint32(8, metadata.byteLength, true);
              header.setUint32(12, 4, true);
              new Uint8Array(packet, 16).set(metadata);
              new Float32Array(packet, offset, 8).set([-2, -1, 1, 2, -2, 2, -2, 2]);
              new Uint32Array(packet, offset + 32).set([...codes, ...rows]);
              return packet;
            }
            case "read_obs_categories": {
              const column = columns.get(String(args.key));
              if (!column) throw new Error(`Unknown fixture column: ${args.key}`);
              const info = new TextEncoder().encode(JSON.stringify({ categories: column.categories, overwriteAllowed: true }));
              const offset = 4 + Math.ceil(info.byteLength / 4) * 4;
              const packet = new ArrayBuffer(offset + column.codes.length * 4);
              new DataView(packet).setUint32(0, info.byteLength, true);
              new Uint8Array(packet, 4, info.byteLength).set(info);
              new Int32Array(packet, offset).set(column.codes);
              return packet;
            }
            case "save_obs_annotation": {
              if (!(args instanceof Uint8Array)) throw new Error("Expected binary annotation payload");
              const view = new DataView(args.buffer, args.byteOffset, args.byteLength);
              const size = view.getUint32(0, true);
              const header: { columns: { name: string; categories: string[] }[] } = JSON.parse(new TextDecoder().decode(args.subarray(4, 4 + size)));
              if (view.byteLength !== 4 + size + header.columns.length * rows.length * 4) throw new Error("Unexpected annotation payload size");
              const codes = header.columns.map((_, column) => rows.map((_, row) =>
                view.getInt32(4 + size + (column * rows.length + row) * 4, true)));
              saves.push({ header, codes });
              header.columns.forEach(({ name, categories }, index) => columns.set(name, { categories, codes: codes[index] }));
              return "C:/fixtures/explore-fixture.h5ad";
            }
            case "read_numeric_observation":
              return new Float32Array([-4, 1, Number.NaN, 8]).buffer;
            case "read_expression":
            case "read_mean_expression":
              return new Float32Array([2, 8, 0, 4]).buffer;
            case "cell_name":
              return `fixture-${args.row}`;
            case "close_dataset":
              return null;
            default:
              throw new Error(`Unexpected desktop command: ${command}`);
          }
        },
      },
    });
  }, geneCount);
  await page.goto("/");
  await openExplore(page);
}

async function openExplore(page: Page) {
  await page.getByRole("link", { name: "启动细胞探索", exact: true }).click();
  await expect(page).toHaveURL(/#\/explore$/);
  await expect(page.getByRole("toolbar", { name: "绘图操作" })).toHaveAttribute("aria-busy", "false", { timeout: 20_000 });
}

function fixtureCalls(page: Page) {
  return page.evaluate(() => "exploreCalls" in window ? window.exploreCalls : []);
}

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Element has no rendered bounds: ${locator}`);
  return box;
}

async function hoverPoint(page: Page, x: number, y: number, name: string) {
  const canvas = page.getByLabel("细胞降维散点图", { exact: true });
  await expect(canvas).toHaveAttribute("data-y-range", /^\[/);
  const position = await canvas.evaluate((canvas, { x, y }) => {
    const scale = (axis: "x" | "y", input: number) => {
      const [start, end] = JSON.parse(canvas.getAttribute(`data-${axis}-domain`) ?? "[]");
      const [first, last] = JSON.parse(canvas.getAttribute(`data-${axis}-range`) ?? "[]");
      return first + (input - start) * (last - first) / (end - start);
    };
    const box = canvas.getBoundingClientRect();
    return { x: box.left + scale("x", x), y: box.top + scale("y", y) };
  }, { x, y });
  const tooltip = page.getByTestId("point-tooltip").filter({ hasText: name });
  await expect.poll(async () => {
    await page.mouse.move(position.x - 16, position.y);
    await page.mouse.move(position.x, position.y);
    return tooltip.isVisible();
  }).toBe(true);
  return tooltip;
}

async function selectRectangle(page: Page) {
  await expect(page.getByRole("toolbar", { name: "绘图操作" })).toHaveAttribute("aria-busy", "false", { timeout: 20_000 });
  const rectangle = page.getByRole("button", { name: "矩形选择", exact: true });
  await rectangle.click();
  await expect(rectangle).toHaveAttribute("aria-pressed", "true");
  const canvas = page.getByLabel("细胞降维散点图", { exact: true });
  const plot = await bounds(canvas);
  const start = { x: plot.x + 6, y: plot.y + 6 };
  expect(await canvas.evaluate((element, { x, y }) => document.elementFromPoint(x, y) === element, start)).toBe(true);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 6, start.y + 6);
  await page.mouse.move(plot.x + plot.width * 0.49, plot.y + plot.height * 0.98, { steps: 12 });
  // Let the renderer sample the last pointer position before ending the selection.
  await page.waitForTimeout(30);
  await page.mouse.up();
  await expect(page.getByText("2 个细胞已选", { exact: true })).toBeVisible();

  const annotation = page.getByRole("dialog", { name: "分类标注", exact: true });
  await expect(annotation.getByText("已选 2 个细胞", { exact: true })).toBeVisible();
  return annotation;
}

async function stageRectangleDraft(page: Page) {
  const annotation = await selectRectangle(page);
  await annotation.getByLabel("obs 分类列", { exact: true }).fill("curated_type");
  await annotation.getByLabel("类别名称").fill("人工标注");
  await annotation.getByRole("button", { name: "应用到草稿", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "分群依据", exact: true })).toContainText("curated_type（草稿）");
  await annotation.getByRole("button", { name: "关闭分类面板", exact: true }).click();
}

test("rectangle selection previews an obs draft and guards leaving it", async ({ page }) => {
  await openFixture(page);

  const display = page.getByRole("button", { name: "显示设置", exact: true });
  await display.click();
  const settings = page.getByRole("dialog", { name: "显示设置", exact: true });
  await expect(settings).toBeInViewport({ ratio: 1 });
  const trigger = await bounds(display);
  const panel = await bounds(settings);
  expect(panel.y - (trigger.y + trigger.height)).toBeCloseTo(8, 0);
  expect(panel.x).toBeCloseTo(trigger.x, 0);
  const size = settings.getByRole("slider", { name: "点大小", exact: true });
  await size.press("ArrowRight");
  await expect(size).toHaveAttribute("aria-valuenow", "2.75");
  await size.press("Escape");
  await expect(settings).toBeHidden();

  await stageRectangleDraft(page);
  const reopen = page.getByRole("button", { name: "打开未保存的分类草稿", exact: true });
  await reopen.click();
  const annotation = page.getByRole("dialog", { name: "分类标注", exact: true });
  await expect(annotation.getByLabel("obs 分类列", { exact: true })).toHaveValue("curated_type");
  await annotation.getByRole("button", { name: "关闭分类面板", exact: true }).click();
  const grouping = page.getByRole("combobox", { name: "分群依据", exact: true });
  await expect(grouping).toContainText("curated_type（草稿）");
  for (const name of ["人工标注", "未分类"]) {
    const row = page.locator(".ppbrowser-cluster-row").filter({ has: page.getByRole("checkbox", { name: `显示 ${name}`, exact: true }) });
    await expect(row.getByText("2", { exact: true })).toBeVisible();
  }
  const selectedPoint = await hoverPoint(page, -2, -2, "fixture-2");
  await expect(selectedPoint.getByText("人工标注", { exact: true })).toBeVisible();

  const home = page.getByRole("link", { name: "ppBrowser 首页", exact: true });
  const guard = page.getByRole("alertdialog", { name: "分类尚未保存", exact: true });
  await home.click();
  await expect(guard).toBeVisible();
  await expect(page).toHaveURL(/#\/explore$/);
  await guard.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(guard).toBeHidden();
  await expect(grouping).toContainText("curated_type（草稿）");
  await home.click();
  await guard.getByRole("button", { name: "放弃并离开", exact: true }).click();
  await expect(page).toHaveURL(/#\/$/);
  await page.goBack();
  await expect(page).toHaveURL(/#\/explore$/);
  await expect(grouping).toHaveText("细胞类型");
  await expect(page.getByRole("checkbox", { name: "显示 人工标注", exact: true })).toHaveCount(0);

  await stageRectangleDraft(page);
  await page.getByRole("button", { name: "关闭当前数据集", exact: true }).click();
  await expect(guard).toBeVisible();
  await expect(page).toHaveURL(/#\/explore$/);
  await guard.getByRole("button", { name: "放弃并离开", exact: true }).click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(guard).toBeHidden();
  expect(await fixtureCalls(page)).toContainEqual({ command: "close_dataset", args: { id: 1 } });

  await page.reload();
  await openExplore(page);
  await expect(reopen).toHaveCount(0);
  await selectRectangle(page);
  await annotation.getByRole("button", { name: "选择分类列", exact: true }).click();
  await page.getByRole("menuitem", { name: "curated_type", exact: true }).click();
  await expect(annotation.getByLabel("obs 分类列", { exact: true })).toHaveValue("curated_type");
  await annotation.getByRole("button", { name: "选择已有或历史类别", exact: true }).click();
  await page.getByRole("menuitem", { name: "人工标注", exact: true }).click();
  await expect(annotation.getByLabel("类别名称")).toHaveValue("人工标注");
});

test("existing obs annotation keeps untouched rows and saves multiple columns", async ({ page }) => {
  await openFixture(page);
  const annotation = await selectRectangle(page);
  const field = annotation.getByLabel("obs 分类列", { exact: true });
  const category = annotation.getByLabel("类别名称", { exact: true });
  const fields = annotation.getByRole("button", { name: "选择分类列", exact: true });
  const categories = annotation.getByRole("button", { name: "选择已有或历史类别", exact: true });
  const apply = annotation.getByRole("button", { name: "应用到草稿", exact: true });
  const close = annotation.getByRole("button", { name: "关闭分类面板", exact: true });
  const grouping = page.getByRole("combobox", { name: "分群依据", exact: true });

  await fields.click();
  await page.getByRole("menuitem", { name: "treatment", exact: true }).click();
  await expect(field).toHaveValue("treatment");
  await categories.click();
  await page.getByRole("menuitem", { name: "vehicle", exact: true }).click();
  await expect(category).toHaveValue("vehicle");
  expect(await fixtureCalls(page)).toContainEqual({ command: "read_obs_categories", args: { id: 1, key: "treatment" } });
  await category.fill("new treatment");
  await apply.click();
  await expect(grouping).toContainText("treatment（草稿）");
  await close.click();
  await expect(await hoverPoint(page, -2, -2, "fixture-2")).toContainText("new treatment");
  await expect(await hoverPoint(page, 1, -2, "fixture-3")).toContainText("treated");

  await selectRectangle(page);
  await field.fill("review_tag");
  await category.fill("reviewed");
  await apply.click();
  await expect(grouping).toContainText("review_tag（草稿）");
  await fields.click();
  await expect(page.getByRole("menuitem", { name: "review_tag", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "treatment", exact: true }).click();
  await categories.click();
  await page.getByRole("menuitem", { name: "new treatment", exact: true }).click();
  await expect(category).toHaveValue("new treatment");

  await annotation.getByRole("button", { name: "更新当前 h5ad", exact: true }).click();
  await page.getByRole("alertdialog", { name: "更新当前 h5ad？", exact: true })
    .getByRole("button", { name: "确认更新", exact: true }).click();
  await expect.poll(() => fixtureCalls(page)).toContainEqual({
    command: "open_h5ad", args: { path: "C:/fixtures/explore-fixture.h5ad", requireSpatial: false },
  });
  expect(await page.evaluate(() => "annotationSaves" in window ? window.annotationSaves : [])).toEqual([{
    header: { id: 1, mode: "replace", columns: [
      { name: "treatment", categories: ["vehicle", "treated", "new treatment"], replaceExisting: true },
      { name: "review_tag", categories: ["reviewed"], replaceExisting: false },
    ] },
    codes: [[2, 1, 2, 1], [0, -1, 0, -1]],
  }]);
  await expect(page.getByRole("button", { name: "打开未保存的分类草稿", exact: true })).toHaveCount(0);
  await selectRectangle(page);
  await fields.click();
  await page.getByRole("menuitem", { name: "treatment", exact: true }).click();
  await categories.click();
  await expect(page.getByRole("menuitem", { name: "new treatment", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "vehicle", exact: true })).toBeVisible();
  expect(await fixtureCalls(page)).toContainEqual({ command: "read_obs_categories", args: { id: 2, key: "treatment" } });
});

test("explore colors clusters, numeric obs and pasted or imported gene sets", async ({ page }) => {
  await openFixture(page, 30_000);
  const inspector = page.getByRole("complementary", { name: "着色与筛选", exact: true });
  const hideAll = inspector.getByRole("button", { name: "隐藏全部分群", exact: true });
  const showAll = inspector.getByRole("button", { name: "显示全部分群", exact: true });
  const cluster = inspector.getByRole("checkbox", { name: "显示 左簇", exact: true });
  await expect(showAll).toBeDisabled();
  await hideAll.click();
  await expect(cluster).not.toBeChecked();
  await expect(inspector.getByText("0 / 2 组可见", { exact: true })).toBeVisible();
  await expect(hideAll).toBeDisabled();
  await showAll.click();
  await expect(cluster).toBeChecked();
  await expect(inspector.getByText("2 / 2 组可见", { exact: true })).toBeVisible();

  const leftColor = page.getByLabel("左簇 颜色", { exact: true });
  const rightColor = page.getByLabel("右簇 颜色", { exact: true });
  const initialRightColor = await rightColor.inputValue();
  await leftColor.fill("#bd1234");
  await expect(leftColor).toHaveValue("#bd1234");
  await expect(rightColor).toHaveValue(initialRightColor);
  const recolored = await hoverPoint(page, -1, 2, "fixture-0");
  await expect(recolored.locator("i")).toHaveCSS("background-color", "rgb(189, 18, 52)");

  const grouping = page.getByRole("combobox", { name: "分群依据", exact: true });
  await grouping.click();
  await page.getByRole("option", { name: "score", exact: true }).click();
  const scale = page.getByLabel("连续色阶", { exact: true });
  await expect(scale).toBeVisible();
  await expect(page.locator(".ppbrowser-numeric-ticks span")).toHaveText(["-4", "8"]);
  expect(await fixtureCalls(page)).toContainEqual({ command: "read_numeric_observation", args: { id: 1, key: "score" } });

  const genesTab = page.getByRole("tab", { name: "基因", exact: true });
  const clustersTab = page.getByRole("tab", { name: "分群", exact: true });
  await genesTab.click();
  const setName = page.getByRole("textbox", { name: "基因集名称", exact: true });
  const members = page.getByRole("list", { name: "基因集成员", exact: true });
  await expect(setName).toHaveValue("Untitled");
  const geneSearch = page.getByRole("combobox", { name: "搜索基因", exact: true });
  const genes = page.getByRole("listbox", { name: "基因列表", exact: true });
  await geneSearch.click();
  await expect(genes.getByRole("option").first()).toHaveAttribute("aria-setsize", "30000");
  expect(await genes.getByRole("option").count()).toBeLessThan(31);
  await geneSearch.press("ArrowUp");
  await expect(genes.getByRole("option", { name: "Marker30000", exact: true })).toBeInViewport();
  await geneSearch.fill("marker30000");
  await expect(genes.getByRole("option", { name: "Marker30000", exact: true })).toBeVisible();
  await geneSearch.press("Enter");
  await expect(page.getByText("Untitled · Mean", { exact: true })).toBeVisible();
  await expect(members.getByText("Marker30000", { exact: true })).toBeVisible();
  expect(await fixtureCalls(page)).toContainEqual({ command: "read_mean_expression", args: { id: 1, genes: ["Marker30000"] } });
  await setName.fill("Live markers");
  await setName.press("Enter");
  await expect(page.getByText("Live markers · Mean", { exact: true })).toBeVisible();
  for (const query of ["cd3d", "CD3D"]) {
    await geneSearch.fill(query);
    await geneSearch.press("Enter");
  }
  await expect(members.getByText("CD3D", { exact: true })).toHaveCount(1);
  await expect(members.getByRole("button", { name: /^移除 / })).toHaveCount(2);
  expect(await fixtureCalls(page)).toContainEqual({ command: "read_mean_expression", args: { id: 1, genes: ["Marker30000", "CD3D"] } });
  const meanPoint = await hoverPoint(page, -1, 2, "fixture-0");
  await expect(meanPoint).toContainText("Live markers · Mean");
  const meanColor = await meanPoint.locator("i").evaluate(swatch => getComputedStyle(swatch).backgroundColor);

  await clustersTab.click();
  await expect(scale).toBeVisible();
  const numericPoint = await hoverPoint(page, -1, 2, "fixture-0");
  await expect(numericPoint).toContainText("score");
  await expect(numericPoint.locator("i")).not.toHaveCSS("background-color", meanColor);
  await genesTab.click();
  await expect(setName).toHaveValue("Live markers");
  const restoredPoint = await hoverPoint(page, -1, 2, "fixture-0");
  await expect(restoredPoint).toContainText("Live markers · Mean");
  await expect(restoredPoint.locator("i")).toHaveCSS("background-color", meanColor);

  const add = page.getByRole("button", { name: "新建基因集", exact: true });
  const editor = page.getByRole("dialog", { name: "新建基因集", exact: true });
  await add.click();
  await editor.getByLabel("名称", { exact: true }).fill("T-cell set");
  await editor.getByLabel("基因列表", { exact: true }).fill("cd3d,CD8A,CD3D\nmissing");
  await expect(editor.getByRole("status")).toHaveText("2 个匹配 · 1 个未匹配");
  await editor.getByRole("button", { name: "创建并着色", exact: true }).click();
  await expect(page.getByText("T-cell set · Mean", { exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "基因集汇总方法", exact: true })).toHaveText("Mean");
  await expect(page.getByLabel("表达强度由低到高", { exact: true })).toBeVisible();
  expect(await fixtureCalls(page)).toContainEqual({ command: "read_mean_expression", args: { id: 1, genes: ["CD3D", "CD8A"] } });

  await add.click();
  const choosing = page.waitForEvent("filechooser");
  await editor.getByRole("button", { name: "导入 CSV / TXT", exact: true }).click();
  await (await choosing).setFiles({ name: "markers.csv", mimeType: "text/csv", buffer: Buffer.from("group,gene\npanel,MS4A1\npanel,CD8A\n") });
  await expect(editor.getByLabel("名称", { exact: true })).toHaveValue("markers");
  await expect(editor.getByRole("status")).toHaveText("2 个匹配");
  await editor.getByRole("button", { name: "创建并着色", exact: true }).click();
  await expect(page.getByText("markers · Mean", { exact: true })).toBeVisible();
  await expect(page.getByLabel("表达强度由低到高", { exact: true })).toBeVisible();
  expect(await fixtureCalls(page)).toContainEqual({ command: "read_mean_expression", args: { id: 1, genes: ["MS4A1", "CD8A"] } });
});
