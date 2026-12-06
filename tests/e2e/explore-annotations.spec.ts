import { expect, test, type Locator, type Page } from "@playwright/test";

test.use({ reducedMotion: "reduce" });

type TissueResult = "image" | "missing" | "failed";

async function openFixture(page: Page, { geneCount = 3, spatial = false, holdTissue = false, manyClusters = false }: {
  geneCount?: number; spatial?: boolean; holdTissue?: boolean; manyClusters?: boolean;
} = {}) {
  await page.addInitScript(({ geneCount, spatial, holdTissue, manyClusters }) => {
    const calls: { command: string; args: Record<string, unknown> }[] = [];
    const saves: { header: unknown; codes: number[][] }[] = [];
    const firstGenes = geneCount > 3 ? ["CD3D-AS1", "CD3D", "CD8A", "MS4A1"] : ["CD3D", "CD8A", "MS4A1"];
    const markers = Array.from({ length: geneCount - firstGenes.length }, (_, index) =>
      `Marker${String(index + firstGenes.length + 1).padStart(5, "0")}`);
    const clusters = manyClusters ? Array.from({ length: 16 }, (_, index) => `分群 ${index + 1}`) : ["左簇", "右簇"];
    const rows = manyClusters ? clusters.map((_, index) => index) : [2, 0, 3, 1];
    const alternatingCodes = rows.map((_, index) => index % 2);
    const columns = new Map<string, { categories: string[]; codes: number[] }>([
      ["celltype", { categories: clusters, codes: manyClusters ? rows : alternatingCodes }],
      ["treatment", { categories: ["vehicle", "treated"], codes: alternatingCodes }],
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
                cells: rows.length, genes: geneCount, bytes: 1024, geneNames: [...firstGenes, ...markers],
                groupings: [...columns.keys()], numericGroupings: ["X_score"], projections: ["X_umap"], hasSpatial: spatial,
              };
            case "read_projection": {
              const isSpatial = args.key === "spatial";
              const column = columns.get(String(args.group));
              const groups = column ? [...column.categories, "未分类"] : ["全部细胞"];
              const codes = rows.map(row => column ? (column.codes[row] < 0 ? groups.length - 1 : column.codes[row]) : 0);
              const categories = groups.map((name, code) => ({ name, count: codes.filter(value => value === code).length }));
              if (categories.at(-1)?.name === "未分类" && categories.at(-1)?.count === 0) categories.pop();
              const pointBounds = manyClusters ? [-3, -3, 3, 3] : isSpatial ? [80, 80, 240, 160] : [-2, -2, 2, 2];
              const coordinates = manyClusters ? [
                ...rows.map(index => index % 4 * 2 - 3),
                ...rows.map(index => Math.floor(index / 4) * 2 - 3),
              ] : isSpatial ? [80, 100, 220, 240, 80, 160, 80, 160] : [-2, -1, 1, 2, -2, 2, -2, 2];
              const metadata = new TextEncoder().encode(JSON.stringify({
                categories,
                total: rows.length, invalid: 0, bounds: pointBounds,
              }));
              const offset = 16 + Math.ceil(metadata.byteLength / 4) * 4;
              const packet = new ArrayBuffer(offset + rows.length * 16);
              const header = new DataView(packet);
              new Uint8Array(packet).set(new TextEncoder().encode("PPB1"));
              header.setUint32(4, 1, true);
              header.setUint32(8, metadata.byteLength, true);
              header.setUint32(12, rows.length, true);
              new Uint8Array(packet, 16).set(metadata);
              new Float32Array(packet, offset, coordinates.length).set(coordinates);
              new Uint32Array(packet, offset + coordinates.length * 4).set([...codes, ...rows]);
              return packet;
            }
            case "read_spatial_reference": {
              const result = holdTissue ? await new Promise<TissueResult>(release => {
                Object.assign(window, { releaseFixtureTissue: release });
              }) : "image";
              if (result === "missing") return new ArrayBuffer(0);
              if (result === "failed") throw new Error("Fixture tissue could not be read");
              const width = 160, height = 120;
              const packet = new ArrayBuffer(24 + width * height * 3);
              const header = new DataView(packet);
              header.setUint32(0, width, true);
              header.setUint32(4, height, true);
              header.setFloat64(8, .5, true);
              new Uint8Array(packet, 24).fill(185);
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
              const header: { mode: string; columns: { name: string; categories: string[] }[] } = JSON.parse(new TextDecoder().decode(args.subarray(4, 4 + size)));
              if (view.byteLength !== 4 + size + header.columns.length * rows.length * 4) throw new Error("Unexpected annotation payload size");
              const codes = header.columns.map((_, column) => rows.map((_, row) =>
                view.getInt32(4 + size + (column * rows.length + row) * 4, true)));
              saves.push({ header, codes });
              if (header.mode === "copy") return null;
              header.columns.forEach(({ name, categories }, index) => columns.set(name, { categories, codes: codes[index] }));
              return "C:/fixtures/explore-fixture.h5ad";
            }
            case "read_numeric_observation": {
              const values = [-4, 1, Number.NaN, 8];
              return Float32Array.from(rows, (_, row) => values[row % values.length]).buffer;
            }
            case "read_expression":
            case "read_mean_expression": {
              const values = [2, 8, 0, 4];
              return Float32Array.from(rows, (_, row) => values[row % values.length]).buffer;
            }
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
  }, { geneCount, spatial, holdTissue, manyClusters });
  await page.goto("/");
  await openExplore(page, !holdTissue);
}

async function openExplore(page: Page, waitForPlot = true) {
  await page.getByRole("link", { name: "启动细胞探索", exact: true }).click();
  await expect(page).toHaveURL(/#\/explore$/);
  if (waitForPlot) await expect(page.getByRole("toolbar", { name: "绘图操作" })).toHaveAttribute("aria-busy", "false", { timeout: 20_000 });
}

function fixtureCalls(page: Page) {
  return page.evaluate(() => "exploreCalls" in window ? window.exploreCalls : []);
}

async function bounds(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Element has no rendered bounds: ${locator}`);
  return box;
}

async function plotPoint(canvas: Locator, x: number, y: number) {
  await expect(canvas).toHaveAttribute("data-y-range", /^\[/);
  return canvas.evaluate((canvas, { x, y }) => {
    const scale = (axis: "x" | "y", input: number) => {
      const [start, end] = JSON.parse(canvas.getAttribute(`data-${axis}-domain`) ?? "[]");
      const [first, last] = JSON.parse(canvas.getAttribute(`data-${axis}-range`) ?? "[]");
      return first + (input - start) * (last - first) / (end - start);
    };
    const box = canvas.getBoundingClientRect();
    return { x: box.left + scale("x", x), y: box.top + scale("y", y) };
  }, { x, y });
}

async function hoverAt(page: Page, position: { x: number; y: number }, name: string) {
  const tooltip = page.getByTestId("point-tooltip").filter({ hasText: name });
  await expect.poll(async () => {
    await page.mouse.move(position.x - 16, position.y);
    await page.mouse.move(position.x, position.y);
    return tooltip.isVisible();
  }).toBe(true);
  return tooltip;
}

async function hoverPoint(page: Page, x: number, y: number, name: string) {
  const position = await plotPoint(page.getByLabel("细胞降维散点图", { exact: true }), x, y);
  return hoverAt(page, position, name);
}

async function selectRegion(page: Page, { tool = "矩形选择", side = "left", append = false, expected = 2 }: {
  tool?: "矩形选择" | "Lasso" | "平移画布"; side?: "left" | "right"; append?: boolean; expected?: number;
} = {}) {
  const toolbar = page.getByRole("toolbar", { name: "绘图操作" });
  await expect(toolbar).toHaveAttribute("aria-busy", "false", { timeout: 20_000 });
  const selectTool = toolbar.getByRole("button", { name: tool, exact: true });
  await selectTool.click();
  await expect(selectTool).toHaveAttribute("aria-pressed", "true");
  const canvas = page.getByLabel("细胞降维散点图", { exact: true });
  const plot = await bounds(canvas);
  const [left, right] = side === "left" ? [20, plot.width * .49] : [plot.width * .51, plot.width - 6];
  const start = { x: plot.x + left, y: plot.y + 6 };
  const end = { x: plot.x + right, y: plot.y + plot.height * .98 };
  expect(await canvas.evaluate((element, { x, y }) => document.elementFromPoint(x, y) === element, start)).toBe(true);
  await page.mouse.move(start.x, start.y);
  if (append) await page.keyboard.down("Shift");
  try {
    await page.mouse.down();
    await page.mouse.move(start.x + 6, start.y + 6);
    const path = tool === "矩形选择" ? [end] : [
      { x: end.x, y: start.y }, end, { x: start.x, y: end.y }, start,
    ];
    for (const { x, y } of path) await page.mouse.move(x, y, { steps: 12 });
    // Let the renderer sample the last pointer position before ending the selection.
    await page.waitForTimeout(30);
    await page.mouse.up();
  } finally {
    if (append) await page.keyboard.up("Shift");
  }
  const annotation = page.getByRole("dialog", { name: "分类标注", exact: true });
  await expect(annotation.getByRole("status").filter({ hasText: new RegExp(`^${expected} 个细胞已选$`) })).toBeVisible();
  await expect(page.locator(".selection-badge")).toHaveCount(0);
  return annotation;
}

async function stageRectangleDraft(page: Page) {
  const annotation = await selectRegion(page);
  await annotation.getByLabel("obs 分类列", { exact: true }).fill("curated_type");
  await annotation.getByLabel("类别名称").fill("人工标注");
  await annotation.getByRole("button", { name: "应用", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "分群依据", exact: true })).toContainText("curated_type（草稿）");
  await annotation.getByRole("button", { name: "关闭分类面板", exact: true }).click();
}

for (const tool of ["矩形选择", "Lasso"] as const) {
  test(`${tool} appends with Shift and replaces selection on normal drag`, async ({ page }) => {
    await openFixture(page);
    const annotation = await selectRegion(page, { tool });
    const close = annotation.getByRole("button", { name: "关闭分类面板", exact: true });
    await close.click();
    await selectRegion(page, { tool, side: "right", append: true, expected: 4 });
    await close.click();
    await selectRegion(page, { tool, side: "right" });
    if (tool === "Lasso") {
      await close.click();
      await selectRegion(page, { tool: "平移画布", append: true, expected: 4 });
    }
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: "清除选择", exact: true })).toBeDisabled();
    await expect(annotation).toBeHidden();
  });
}

test("continuous selection updates the count in the same annotation card", async ({ page }) => {
  await openFixture(page);
  const annotation = await selectRegion(page);
  const field = annotation.getByLabel("obs 分类列", { exact: true });
  const category = annotation.getByLabel("类别名称", { exact: true });
  const count = annotation.getByRole("status").filter({ hasText: /个细胞已选$/ });
  const categoryReads = () => page.evaluate(() => {
    if (!("exploreCalls" in window) || !Array.isArray(window.exploreCalls)) return [];
    return window.exploreCalls.filter((call: unknown) => typeof call === "object" && call !== null &&
      "command" in call && call.command === "read_obs_categories");
  });
  const expectedReads = [{ command: "read_obs_categories", args: { id: 1, key: "celltype" } }];
  await expect(field).toBeEmpty();
  expect(await categoryReads()).toEqual([]);
  await annotation.getByRole("button", { name: "选择分类列", exact: true }).click();
  await page.getByRole("menuitem", { name: "celltype", exact: true }).click();
  await expect.poll(categoryReads).toEqual(expectedReads);
  await expect(field).toHaveValue("celltype");
  await category.fill("预录入类别");
  const [originalCard, originalInput] = await Promise.all([annotation.elementHandle(), category.elementHandle()]);
  await expect(count.locator("svg")).toHaveCount(0);

  for (const [append, expected] of [[true, 4], [false, 2]] as const) {
    await selectRegion(page, { side: "right", append, expected });
    expect(await annotation.evaluate((element, original) => element === original, originalCard)).toBe(true);
    expect(await category.evaluate((element, original) => element === original, originalInput)).toBe(true);
    await expect(field).toHaveValue("celltype");
    await expect(category).toHaveValue("预录入类别");
    await expect(count).toHaveText(`${expected} 个细胞已选`);
    await expect(count.locator("svg")).toHaveCount(0);
    expect(await categoryReads()).toEqual(expectedReads);
  }

  const zoom = page.getByRole("textbox", { name: "视图缩放倍率", exact: true });
  await zoom.fill("250");
  await expect(count).toHaveText("2 个细胞已选");
  await zoom.press("Escape");
  await expect(zoom).toHaveValue("100%");
  await expect(count).toHaveText("2 个细胞已选");
  await zoom.blur();
  await page.keyboard.press("Escape");
  await expect(annotation).toBeHidden();
  await expect(page.getByRole("button", { name: "清除选择", exact: true })).toBeDisabled();
});

test("rectangle selection previews an obs draft and guards leaving it", async ({ page }) => {
  await page.addInitScript(() => {
    const clipboardWrites: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { async writeText(text: string) { clipboardWrites.push(text); } },
    });
    Object.assign(window, { exploreClipboardWrites: clipboardWrites });
  });
  await openFixture(page);

  await expect(page.getByRole("button", { name: "关闭当前数据集", exact: true })).toHaveCount(0);
  await page.locator(".header-dataset").getByRole("button", { name: "复制文件路径", exact: true }).click();
  const copied = page.getByRole("status").filter({ hasText: "文件路径已复制" });
  await expect(copied).toBeVisible();
  expect(await page.evaluate(() => "exploreClipboardWrites" in window ? window.exploreClipboardWrites : []))
    .toEqual(["C:/fixtures/explore-fixture.h5ad"]);
  await expect(page).toHaveURL(/#\/explore$/);
  await copied.getByRole("button", { name: "关闭通知", exact: true }).click();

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
  await expect(size).toHaveAttribute("aria-valuenow", "4.75");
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

  const clear = page.getByRole("button", { name: "清除选择", exact: true });
  const count = annotation.getByRole("status").filter({ hasText: /个细胞已选$/ });
  const expectCleared = async () => {
    await expect(clear).toBeDisabled();
    await expect(annotation).toBeHidden();
    await expect(count).toHaveCount(0);
    await expect(reopen).toHaveCount(0);
    await expect(grouping).toContainText("curated_type（草稿）");
  };
  const canvas = page.getByLabel("细胞降维散点图", { exact: true });
  const stage = await bounds(canvas);
  const emptyPoint = { x: stage.x + stage.width * .65, y: stage.y + stage.height * .52 };
  expect(await canvas.evaluate((element, { x, y }) => document.elementFromPoint(x, y) === element, emptyPoint)).toBe(true);
  await expect(clear).toBeDisabled();
  await expect(reopen).toBeVisible();
  await page.mouse.dblclick(emptyPoint.x, emptyPoint.y);
  await expectCleared();

  await selectRegion(page);
  await expect(clear).toBeEnabled();
  await page.mouse.dblclick(emptyPoint.x, emptyPoint.y);
  await expectCleared();

  await selectRegion(page);
  await expect(clear).toBeEnabled();
  await page.keyboard.press("Escape");
  await expectCleared();

  await selectRegion(page);
  await expect(annotation.getByText("1 个类别待保存", { exact: true })).toBeVisible();
  await annotation.getByRole("button", { name: "关闭分类面板", exact: true }).click();
  await expect(reopen).toBeVisible();
  await clear.click();
  await expectCleared();

  const fileTrigger = page.getByRole("button", { name: "文件操作", exact: true });
  await fileTrigger.click();
  const fileMenu = page.getByRole("menu", { name: "文件操作", exact: true });
  await expect(fileMenu.getByRole("menuitem", { name: "另存 h5ad", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(fileMenu).toBeHidden();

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
  await expect(grouping).toHaveText("celltype");
  await expect(page.getByRole("checkbox", { name: "显示 人工标注", exact: true })).toHaveCount(0);

  await stageRectangleDraft(page);
  await fileTrigger.click();
  await fileMenu.getByRole("menuitem", { name: "关闭当前数据集", exact: true }).click();
  await expect(guard).toBeVisible();
  await expect(page).toHaveURL(/#\/explore$/);
  await guard.getByRole("button", { name: "放弃并离开", exact: true }).click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(guard).toBeHidden();
  expect(await fixtureCalls(page)).toContainEqual({ command: "close_dataset", args: { id: 1 } });

  await page.reload();
  await openExplore(page);
  await expect(reopen).toHaveCount(0);
  await selectRegion(page);
  await annotation.getByRole("button", { name: "选择分类列", exact: true }).click();
  const fieldMenu = page.getByRole("menu", { name: "选择分类列", exact: true });
  await expect(fieldMenu.getByRole("menuitem", { name: "celltype", exact: true })).toBeVisible();
  await expect(fieldMenu.getByText(/^(当前 h5ad|最近使用)$/)).toHaveCount(0);
  await fieldMenu.getByRole("menuitem", { name: "curated_type", exact: true }).click();
  await expect(annotation.getByLabel("obs 分类列", { exact: true })).toHaveValue("curated_type");
  await annotation.getByRole("button", { name: "选择类别", exact: true }).click();
  await page.getByRole("menuitem", { name: "人工标注", exact: true }).click();
  await expect(annotation.getByLabel("类别名称")).toHaveValue("人工标注");
});

test("existing obs annotation keeps untouched rows and saves multiple columns", async ({ page }) => {
  await openFixture(page);
  const fileTrigger = page.getByRole("button", { name: "文件操作", exact: true });
  const fileMenu = page.getByRole("menu", { name: "文件操作", exact: true });
  const saveAs = fileMenu.getByRole("menuitem", { name: "另存 h5ad", exact: true });
  await fileTrigger.click();
  await expect(fileMenu.getByRole("menuitem", { name: "打开数据", exact: true })).toBeVisible();
  await expect(saveAs).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(fileMenu).toBeHidden();

  const annotation = await selectRegion(page);
  const field = annotation.getByLabel("obs 分类列", { exact: true });
  const category = annotation.getByLabel("类别名称", { exact: true });
  const fields = annotation.getByRole("button", { name: "选择分类列", exact: true });
  const categories = annotation.getByRole("button", { name: "选择类别", exact: true });
  const apply = annotation.getByRole("button", { name: "应用", exact: true });
  const close = annotation.getByRole("button", { name: "关闭分类面板", exact: true });
  const grouping = page.getByRole("combobox", { name: "分群依据", exact: true });

  await expect(field).toHaveAttribute("placeholder", "输入新列名或选择已有列名");
  await expect(category).toHaveAttribute("placeholder", "输入新类名或选择已有类别");
  for (const [input, button, label] of [[field, fields, "选择分类列"], [category, categories, "选择类别"]] as const) {
    await expect(annotation.getByText(label, { exact: true })).toHaveCount(0);
    await expect(button).toBeInViewport({ ratio: 1 });
    const [inputBox, buttonBox] = await Promise.all([bounds(input), bounds(button)]);
    expect(buttonBox.x).toBeGreaterThanOrEqual(inputBox.x + inputBox.width);
    const inputCenter = inputBox.y + inputBox.height / 2;
    expect(inputCenter).toBeGreaterThanOrEqual(buttonBox.y);
    expect(inputCenter).toBeLessThanOrEqual(buttonBox.y + buttonBox.height);
  }

  await expect(field).toBeEmpty();
  await expect(category).toBeEmpty();
  await categories.click();
  const categoryMenu = page.getByRole("menu", { name: "选择类别", exact: true });
  await expect(categoryMenu).toBeVisible();
  await expect(categoryMenu).toHaveCSS("backdrop-filter", "none");
  await expect(categoryMenu.getByRole("menuitem")).toHaveCount(0);
  await expect(categoryMenu.getByText("输入名称新建类别", { exact: true })).toBeVisible();
  await field.click();
  await expect(categoryMenu).toBeHidden();
  await expect(apply).toBeDisabled();

  await fields.click();
  const fieldMenu = page.getByRole("menu", { name: "选择分类列", exact: true });
  await expect(fieldMenu).toHaveCSS("backdrop-filter", "none");
  await fieldMenu.getByRole("menuitem", { name: "celltype", exact: true }).click();
  await expect(field).toHaveValue("celltype");
  await categories.click();
  await page.getByRole("menuitem", { name: "左簇", exact: true }).click();
  await expect(category).toHaveValue("左簇");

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

  await selectRegion(page);
  await field.fill("review_tag");
  await category.fill("reviewed");
  await apply.click();
  await expect(grouping).toContainText("review_tag（草稿）");
  await fields.click();
  await expect(fieldMenu.getByRole("menuitem", { name: "celltype", exact: true })).toBeVisible();
  await expect(fieldMenu.getByRole("menuitem", { name: "review_tag", exact: true })).toBeVisible();
  await expect(fieldMenu.getByText(/^(当前 h5ad|未保存草稿|最近使用)$/)).toHaveCount(0);
  await fieldMenu.getByRole("menuitem", { name: "treatment", exact: true }).click();
  await categories.click();
  await expect(categoryMenu.getByRole("menuitem", { name: "vehicle", exact: true })).toBeVisible();
  await expect(categoryMenu.getByRole("menuitem", { name: "reviewed", exact: true })).toBeVisible();
  await expect(categoryMenu.getByText(/^(此列的类别|最近使用)$/)).toHaveCount(0);
  await categoryMenu.getByRole("menuitem", { name: "new treatment", exact: true }).click();
  await expect(category).toHaveValue("new treatment");

  await close.click();
  const savedAnnotations = () => page.evaluate(() => "annotationSaves" in window ? window.annotationSaves : []);
  const columns = [
    { name: "treatment", categories: ["vehicle", "treated", "new treatment"], replaceExisting: true },
    { name: "review_tag", categories: ["reviewed"], replaceExisting: false },
  ];
  const codes = [[2, 1, 2, 1], [0, -1, 0, -1]];
  const copyAttempt = { header: { id: 1, mode: "copy", columns }, codes };
  const reopenFile = { command: "open_h5ad", args: { path: "C:/fixtures/explore-fixture.h5ad", requireSpatial: false } };
  await fileTrigger.click();
  await expect(saveAs).toBeEnabled();
  await saveAs.click();
  await expect.poll(savedAnnotations).toEqual([copyAttempt]);
  await expect(grouping).toContainText("review_tag（草稿）");
  expect(await fixtureCalls(page)).not.toContainEqual(reopenFile);

  await fileTrigger.click();
  await fileMenu.getByRole("menuitem", { name: "更新当前 h5ad", exact: true }).click();
  await page.getByRole("alertdialog", { name: "更新当前 h5ad？", exact: true })
    .getByRole("button", { name: "确认更新", exact: true }).click();
  await expect.poll(() => fixtureCalls(page)).toContainEqual(reopenFile);
  expect(await savedAnnotations()).toEqual([copyAttempt, { header: { id: 1, mode: "replace", columns }, codes }]);
  await expect(page.getByRole("button", { name: "打开未保存的分类草稿", exact: true })).toHaveCount(0);
  await selectRegion(page);
  await fields.click();
  await page.getByRole("menuitem", { name: "treatment", exact: true }).click();
  await categories.click();
  await expect(page.getByRole("menuitem", { name: "new treatment", exact: true })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "vehicle", exact: true })).toBeVisible();
  expect(await fixtureCalls(page)).toContainEqual({ command: "read_obs_categories", args: { id: 2, key: "treatment" } });
});

async function openSpatialWithTissuePending(page: Page) {
  await openFixture(page, { spatial: true, holdTissue: true });
  await expect(page.getByRole("checkbox", { name: "显示 左簇", exact: true })).toBeVisible();
  await page.waitForFunction(() => "releaseFixtureTissue" in window && typeof window.releaseFixtureTissue === "function");
}

async function releaseTissue(page: Page, result: TissueResult) {
  await page.evaluate(result => {
    if (!("releaseFixtureTissue" in window) || typeof window.releaseFixtureTissue !== "function") {
      throw new Error("The tissue request has not started");
    }
    window.releaseFixtureTissue(result);
  }, result);
}

test("Explore spatial waits for embedded tissue before showing points", async ({ page }) => {
  await openSpatialWithTissuePending(page);
  await expect(page.getByLabel("空间坐标散点图", { exact: true })).toHaveCount(0);
  await releaseTissue(page, "image");
  await expect(page.getByRole("img", { name: "组织切片参考图", exact: true })).toBeVisible();
  await expect(page.getByLabel("空间点位与组织切片叠加图", { exact: true })).toBeVisible();
});

for (const result of ["missing", "failed"] as const) {
  test(`Explore spatial falls back to points when tissue is ${result}`, async ({ page }) => {
    await openSpatialWithTissuePending(page);
    await releaseTissue(page, result);
    await expect(page.getByLabel("空间坐标散点图", { exact: true })).toBeVisible();
    await expect(page.getByRole("toolbar", { name: "绘图操作" })).toHaveAttribute("aria-busy", "false");
    await expect(page.getByRole("img", { name: "组织切片参考图", exact: true })).toHaveCount(0);
  });
}

test("Explore spatial keeps embedded tissue and spots aligned through zoom and pan", async ({ page }) => {
  await openFixture(page, { spatial: true });
  const projection = page.getByRole("combobox", { name: "投影类型", exact: true });
  await expect(projection).toHaveText("spatial");
  const controls = page.getByRole("group", { name: "缩放与视图", exact: true });
  const zoom = controls.getByRole("textbox", { name: "视图缩放倍率", exact: true });
  const zoomOut = controls.getByRole("button", { name: "缩小", exact: true });
  const zoomIn = controls.getByRole("button", { name: "放大", exact: true });
  await expect(zoom).toHaveValue("100%");
  const [minus, readout, plus] = await Promise.all([bounds(zoomOut), bounds(zoom), bounds(zoomIn)]);
  expect(minus.x + minus.width).toBeLessThanOrEqual(readout.x);
  expect(readout.x + readout.width).toBeLessThanOrEqual(plus.x);
  const tissue = page.getByRole("img", { name: "组织切片参考图", exact: true });
  const canvas = page.getByLabel("空间点位与组织切片叠加图", { exact: true });
  await expect(tissue).toBeVisible();
  await expect(tissue).toHaveJSProperty("naturalWidth", 160);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  const background = await page.locator(".ppbrowser-plot-canvas").evaluate(plot => getComputedStyle(plot).backgroundColor);
  await expect(page.getByTestId("scatter-plot")).toHaveCSS("background-color", background);

  await page.getByRole("button", { name: "显示设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "显示设置", exact: true });
  const size = settings.getByRole("slider", { name: "点大小", exact: true });
  await expect(size).toHaveAttribute("aria-valuenow", "4.5");
  await expect(size).toHaveAttribute("aria-valuemin", "0.5");
  await expect(size).toHaveAttribute("aria-valuemax", "20");
  await expect(settings.getByRole("slider", { name: "点不透明度", exact: true })).toHaveAttribute("aria-valuenow", "1");
  await size.press("End");
  await expect(size).toHaveAttribute("aria-valuenow", "20");
  await settings.getByRole("button", { name: "恢复默认点大小", exact: true }).click();
  await expect(size).toHaveAttribute("aria-valuenow", "4.5");
  await size.press("Escape");
  await expect(settings).toBeHidden();

  const expectSpotMatchesImage = async () => {
    const image = await bounds(tissue);
    const position = { x: image.x + image.width / 4, y: image.y + image.height / 3 };
    await expect(await hoverAt(page, position, "fixture-2")).toContainText("左簇");
  };
  await expectSpotMatchesImage();
  const fitted = await bounds(tissue);

  await zoomIn.click();
  await expect(zoom).toHaveValue("133%");
  await expect.poll(async () => (await bounds(tissue)).width).toBeGreaterThan(fitted.width * 1.15);
  await expectSpotMatchesImage();
  const buttonZoomed = await bounds(tissue);

  const stage = await bounds(canvas);
  await page.mouse.move(stage.x + stage.width * .55, stage.y + stage.height * .45);
  await page.mouse.wheel(0, -120);
  await expect.poll(async () => (await bounds(tissue)).width).toBeGreaterThan(buttonZoomed.width + 1);
  await expect.poll(async () => Number.parseInt(await zoom.inputValue(), 10)).toBeGreaterThan(133);
  const wheelZoom = await zoom.inputValue();
  await expect(tissue).toBeVisible();
  await expectSpotMatchesImage();
  const zoomed = await bounds(tissue);
  const tissuePixel = await page.screenshot({ scale: "css", clip: {
    x: Math.floor(zoomed.x + zoomed.width * .48), y: Math.floor(zoomed.y + zoomed.height * .61), width: 1, height: 1,
  } });
  await expect(tissue).not.toHaveCSS("opacity", "0");
  const visibleTissue = await tissue.evaluate(async (image, png) => {
    if (!(image instanceof HTMLImageElement) || !image.parentElement) throw new Error("Expected an embedded tissue image");
    const screenshot = new Image();
    screenshot.src = `data:image/png;base64,${png}`;
    await screenshot.decode();
    const sample = document.createElement("canvas");
    sample.width = sample.height = 1;
    const context = sample.getContext("2d");
    if (!context) throw new Error("Could not sample the visible tissue image");
    const pixel = () => Array.from(context.getImageData(0, 0, 1, 1).data);
    context.drawImage(screenshot, 0, 0);
    const actual = pixel();
    context.fillStyle = getComputedStyle(image.parentElement).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    context.globalAlpha = Number(getComputedStyle(image).opacity);
    context.drawImage(image, 0, 0, 1, 1, 0, 0, 1, 1);
    return { actual, expected: pixel() };
  }, tissuePixel.toString("base64"));
  expect(Math.max(...visibleTissue.actual.map((value, index) => Math.abs(value - visibleTissue.expected[index])))).toBeLessThanOrEqual(1);

  const start = { x: stage.x + stage.width * .55, y: stage.y + stage.height * .45 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 65, start.y + 35, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await bounds(tissue)).x).toBeGreaterThan(zoomed.x + 30);
  expect((await bounds(tissue)).width).toBeCloseTo(zoomed.width, 0);
  await expect(zoom).toHaveValue(wheelZoom);
  await expectSpotMatchesImage();
  expect(await fixtureCalls(page)).toContainEqual({ command: "read_spatial_reference", args: { id: 1 } });

  const fit = async () => {
    await page.getByRole("button", { name: "适应画布", exact: true }).click();
    await expect(zoom).toHaveValue("100%");
    await expect.poll(async () => {
      const image = await bounds(tissue);
      return Math.max(Math.abs(image.width - fitted.width), Math.abs(image.x - fitted.x), Math.abs(image.y - fitted.y));
    }).toBeLessThanOrEqual(1);
    await expectSpotMatchesImage();
  };
  await fit();

  await page.mouse.move(stage.x + 8, stage.y + 6);
  for (let step = 0; step < 12; step++) {
    await page.mouse.wheel(0, -120);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  }
  await expect.poll(async () => (await bounds(tissue)).width).toBeGreaterThan(fitted.width * 1.25);
  await expect(tissue).toBeInViewport();
  await fit();

  await zoom.fill("150%");
  await zoom.press("Enter");
  await expect(zoom).toHaveValue("150%");
  await expect.poll(async () => Math.abs((await bounds(tissue)).width - fitted.width * 1.5)).toBeLessThanOrEqual(1);
  await expectSpotMatchesImage();
  await projection.click();
  await expect(page.getByRole("option", { name: "spatial", exact: true })).toBeVisible();
  await page.getByRole("option", { name: "UMAP", exact: true }).click();
  await expect(page.getByLabel("细胞降维散点图", { exact: true })).toBeVisible();
  await expect(zoom).toHaveValue("100%");
  await expect(tissue).toHaveCount(0);
});

test("Explore sidebar resizing changes the plot width without interrupting interaction", async ({ page }) => {
  await openFixture(page);
  const sidebar = page.getByRole("complementary", { name: "着色与筛选", exact: true });
  const separator = page.getByRole("separator", { name: "调整侧边栏宽度", exact: true });
  const canvas = page.getByLabel("细胞降维散点图", { exact: true });
  const toolbar = page.getByRole("toolbar", { name: "绘图操作", exact: true });
  await expect(separator).toHaveAttribute("aria-orientation", "vertical");
  await expect(canvas).toHaveAttribute("data-x-range", /^\[/);
  const [initialSidebar, initialCanvas, divider] = await Promise.all([bounds(sidebar), bounds(canvas), bounds(separator)]);
  const start = { x: divider.x + divider.width / 2, y: divider.y + divider.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 100, start.y, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await bounds(sidebar)).width).toBeCloseTo(initialSidebar.width + 100, 0);
  await expect.poll(async () => (await bounds(canvas)).width).toBeCloseTo(initialCanvas.width - 100, 0);
  await expect(toolbar).toBeInViewport({ ratio: 1 });

  const resized = await bounds(sidebar);
  await separator.press("ArrowLeft");
  await expect.poll(async () => (await bounds(sidebar)).width).toBeCloseTo(resized.width - 12, 0);
  await expect(separator).toHaveAttribute("aria-valuemin", "196");
  const maximum = Number(await separator.getAttribute("aria-valuemax"));
  expect(maximum).toBeGreaterThan(resized.width);
  await separator.press("End");
  await expect(separator).toHaveAttribute("aria-valuenow", String(maximum));
  await expect.poll(async () => (await bounds(sidebar)).width).toBeCloseTo(maximum, 0);
  await expect(toolbar).toBeInViewport({ ratio: 1 });
  await separator.press("Home");
  await expect(separator).toHaveAttribute("aria-valuenow", "196");
  await expect.poll(async () => (await bounds(sidebar)).width).toBeCloseTo(196, 0);
  await expect.poll(() => canvas.evaluate(element => {
    const [left, right] = JSON.parse(element.getAttribute("data-x-range") ?? "[]");
    return Math.abs(right - left - element.getBoundingClientRect().width);
  })).toBeLessThanOrEqual(1);
  await expect(await hoverPoint(page, -1, 2, "fixture-0")).toContainText("左簇");
  await toolbar.getByRole("button", { name: "放大", exact: true }).click();
  await expect(toolbar.getByRole("textbox", { name: "视图缩放倍率", exact: true })).toHaveValue("133%");

  await separator.press("Shift+ArrowRight");
  await expect(separator).toHaveAttribute("aria-valuenow", "228");
  await page.reload();
  await page.getByRole("link", { name: "ppBrowser 首页", exact: true }).click();
  await openExplore(page);
  await expect(separator).toHaveAttribute("aria-valuenow", "228");
  await expect.poll(async () => (await bounds(sidebar)).width).toBeCloseTo(228, 0);
});

test("Explore ColorBrewer Paired colors remain distinct beyond twelve groups", async ({ page }) => {
  await openFixture(page, { manyClusters: true });
  const inspector = page.getByRole("complementary", { name: "着色与筛选", exact: true });
  const swatches = inspector.locator('input[type="color"]');
  await expect(swatches).toHaveCount(16);
  const colors = await swatches.evaluateAll((inputs: HTMLInputElement[]) => inputs.map(input => input.value));
  expect(new Set(colors).size).toBe(16);

  const firstGroup = inspector.getByLabel("分群 1 颜色", { exact: true });
  const twelfthGroup = inspector.getByLabel("分群 12 颜色", { exact: true });
  const laterGroup = inspector.getByLabel("分群 13 颜色", { exact: true });
  await expect(firstGroup).toHaveValue("#a6cee3");
  await expect(twelfthGroup).toHaveValue("#b15928");
  await expect(laterGroup).not.toHaveValue(await firstGroup.inputValue());
  const legendColor = await laterGroup.evaluate((input: HTMLInputElement) => {
    const style = document.createElement("span").style;
    style.backgroundColor = input.value;
    return style.backgroundColor;
  });

  const point = await hoverPoint(page, -3, 3, "fixture-12");
  await expect(point.getByText("分群 13", { exact: true })).toBeVisible();
  await expect(point.locator("i")).toHaveCSS("background-color", legendColor);
});

test("explore colors clusters, numeric obs and pasted or imported gene sets", async ({ page }) => {
  await openFixture(page, { geneCount: 30_000 });
  const inspector = page.getByRole("complementary", { name: "着色与筛选", exact: true });
  await expect(inspector.getByText("obs 着色字段", { exact: true })).toHaveCount(0);
  await expect(inspector.getByText(/组可见$/)).toHaveCount(0);
  const allClusters = inspector.getByRole("checkbox", { name: "显示全部分群", exact: true });
  const leftCluster = inspector.getByRole("checkbox", { name: "显示 左簇", exact: true });
  const rightCluster = inspector.getByRole("checkbox", { name: "显示 右簇", exact: true });
  const statistic = (name: string) => inspector.locator(".ppbrowser-cluster-row")
    .filter({ has: page.getByRole("checkbox", { name: `显示 ${name}`, exact: true }) }).locator(".ppbrowser-cluster-count");
  const leftStatistic = statistic("左簇");
  const rightStatistic = statistic("右簇");
  const statistics = inspector.getByRole("radiogroup", { name: "分群统计方式", exact: true });
  const count = statistics.getByRole("radio", { name: "数量", exact: true });
  const percentage = statistics.getByRole("radio", { name: "比例", exact: true });
  await expect(count).toBeChecked();
  await expect(leftStatistic).toHaveText("2");
  await expect(rightStatistic).toHaveText("2");
  await expect(allClusters).toBeChecked();
  await allClusters.click();
  await expect(allClusters).not.toBeChecked();
  await expect(leftCluster).not.toBeChecked();
  await expect(rightCluster).not.toBeChecked();
  await allClusters.click();
  await expect(leftCluster).toBeChecked();
  await expect(rightCluster).toBeChecked();
  await percentage.click();
  await expect(percentage).toBeChecked();
  await expect(leftStatistic).toHaveText("50%");
  await expect(rightStatistic).toHaveText("50%");
  await leftCluster.click();
  await expect(allClusters).toHaveAttribute("aria-checked", "mixed");
  await expect(leftCluster).not.toBeChecked();
  await expect(rightCluster).toBeChecked();
  await expect(rightStatistic).toHaveText("50%");
  await count.click();
  await expect(leftStatistic).toHaveText("2");
  await expect(rightStatistic).toHaveText("2");
  await allClusters.click();
  await expect(allClusters).toBeChecked();
  await expect(leftCluster).toBeChecked();

  const leftColor = page.getByLabel("左簇 颜色", { exact: true });
  const rightColor = page.getByLabel("右簇 颜色", { exact: true });
  const initialRightColor = await rightColor.inputValue();
  await leftColor.fill("#bd1234");
  await expect(leftColor).toHaveValue("#bd1234");
  await expect(rightColor).toHaveValue(initialRightColor);
  const recolored = await hoverPoint(page, -1, 2, "fixture-0");
  await expect(recolored.locator("i")).toHaveCSS("background-color", "rgb(189, 18, 52)");

  const grouping = page.getByRole("combobox", { name: "分群依据", exact: true });
  await expect(grouping).toHaveText("celltype");
  await grouping.click();
  await expect(page.getByRole("option", { name: "celltype", exact: true })).toBeVisible();
  await page.getByRole("option", { name: "X_score", exact: true }).click();
  await expect(grouping).toHaveText("X_score");
  const scale = page.getByLabel("连续色阶", { exact: true });
  await expect(scale).toBeVisible();
  expect(await fixtureCalls(page)).toContainEqual({ command: "read_numeric_observation", args: { id: 1, key: "X_score" } });
  const low = scale.getByRole("slider", { name: "配色范围下限", exact: true });
  const high = scale.getByRole("slider", { name: "配色范围上限", exact: true });
  await expect(low).toHaveAttribute("aria-valuetext", "-4");
  await expect(high).toHaveAttribute("aria-valuetext", "8");
  const [lowThumb, highThumb] = await Promise.all([bounds(low), bounds(high)]);
  const left = lowThumb.x + lowThumb.width / 2;
  const right = highThumb.x + highThumb.width / 2;
  const y = lowThumb.y + lowThumb.height / 2;
  await page.mouse.move(left, y);
  await page.mouse.down();
  await page.mouse.move(left + (right - left) * .3, y, { steps: 12 });
  await page.mouse.up();
  const lowPercent = Number(await low.getAttribute("aria-valuenow"));
  expect(lowPercent).toBeGreaterThanOrEqual(27);
  expect(lowPercent).toBeLessThanOrEqual(33);
  const format = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 5 });
  await expect(low).toHaveAttribute("aria-valuetext", format.format(-4 + 12 * lowPercent / 100));
  await expect(high).toHaveAttribute("aria-valuetext", "8");
  await high.press("ArrowLeft");
  await expect(high).toHaveAttribute("aria-valuetext", "7.88");
  await expect(low).toHaveAttribute("aria-valuenow", String(lowPercent));

  const genesTab = page.getByRole("tab", { name: "基因", exact: true });
  const clustersTab = page.getByRole("tab", { name: "分群", exact: true });
  await genesTab.click();
  const setSelector = page.getByRole("combobox", { name: "选择基因集", exact: true });
  const renameSet = page.getByRole("button", { name: "重命名基因集", exact: true });
  const setName = page.getByRole("textbox", { name: "基因集名称", exact: true });
  const members = page.getByRole("list", { name: "基因集成员", exact: true });
  await expect(setSelector).toHaveText("Untitled");
  await expect(setName).toHaveCount(0);
  await setSelector.click();
  const untitled = page.getByRole("option", { name: /^Untitled\b/ });
  await expect(untitled).toBeVisible();
  await expect(page.getByRole("option", { name: "不选择基因集", exact: true })).toHaveCount(0);
  await untitled.click();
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

  await renameSet.click();
  await expect(setSelector).toBeHidden();
  await expect(setName).toBeFocused();
  await expect(setName).toHaveValue("Untitled");
  await setName.fill("Live markers");
  await setName.press("Enter");
  await expect(setSelector).toHaveText("Live markers");
  await expect(setName).toHaveCount(0);
  await renameSet.click();
  await setName.fill("Canceled name");
  await setName.press("Escape");
  await expect(setSelector).toHaveText("Live markers");
  await expect(setName).toHaveCount(0);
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
  const meanSwatch = meanPoint.locator("i");
  const originalMeanColor = await meanSwatch.evaluate(swatch => getComputedStyle(swatch).backgroundColor);
  const meanReads = async () => ((await fixtureCalls(page)) as { command: string }[])
    .filter(({ command }) => command === "read_mean_expression");
  const originalReads = await meanReads();
  const expressionRange = page.getByLabel("表达强度由低到高", { exact: true });
  const lowExpression = expressionRange.getByRole("slider", { name: "配色范围下限", exact: true });
  const highExpression = expressionRange.getByRole("slider", { name: "配色范围上限", exact: true });
  await expect(lowExpression).toHaveAttribute("aria-valuetext", "0");
  await expect(highExpression).toHaveAttribute("aria-valuetext", "8");
  await lowExpression.scrollIntoViewIfNeeded();
  const [lower, upper] = await Promise.all([bounds(lowExpression), bounds(highExpression)]);
  const expressionLeft = lower.x + lower.width / 2;
  const expressionRight = upper.x + upper.width / 2;
  const expressionY = lower.y + lower.height / 2;
  await page.mouse.move(expressionLeft, expressionY);
  await page.mouse.down();
  await page.mouse.move((expressionLeft + expressionRight) / 2, expressionY, { steps: 10 });
  await page.mouse.up();
  await expect(lowExpression).not.toHaveAttribute("aria-valuetext", "0");
  await expect(highExpression).toHaveAttribute("aria-valuetext", "8");
  await hoverPoint(page, -1, 2, "fixture-0");
  await expect(meanSwatch).not.toHaveCSS("background-color", originalMeanColor);
  const meanColor = await meanSwatch.evaluate(swatch => getComputedStyle(swatch).backgroundColor);
  expect(await meanReads()).toEqual(originalReads);

  await clustersTab.click();
  await expect(scale).toBeVisible();
  const numericPoint = await hoverPoint(page, -1, 2, "fixture-0");
  await expect(numericPoint).toContainText("score");
  await expect(numericPoint.locator("i")).not.toHaveCSS("background-color", meanColor);
  await genesTab.click();
  await expect(setSelector).toHaveText("Live markers");
  await expect(setName).toHaveCount(0);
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
