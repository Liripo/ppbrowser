import { expect, test, type Locator } from "@playwright/test";
import { demoDataset } from "../../src/lib/demo";

test.use({ reducedMotion: "reduce" });

const umapLabel = "Visium 3D UMAP 点云";

async function readPreviewFrame(preview: Locator) {
  const clip = await preview.boundingBox();
  if (!clip) throw new Error("Preview has no visible bounds");
  const png = (await preview.page().screenshot({ animations: "disabled", scale: "css" })).toString("base64");
  return preview.evaluate(async (_element, { clip, png }) => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(clip.width);
    canvas.height = Math.floor(clip.height);
    canvas.getContext("2d")?.drawImage(image, -Math.floor(clip.x), -Math.floor(clip.y));
    return canvas.toDataURL().split(",")[1];
  }, { clip, png });
}

async function findPointPixels(preview: Locator, frame: string) {
  return preview.evaluate(async (_element, png) => {
    const image = new Image();
    image.src = "data:image/png;base64," + png;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) return [];
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const occupied = new Map<string, { x: number; y: number; saturation: number }>();
    for (let offset = 0; offset < data.length; offset += 4) {
      const peak = Math.max(data[offset], data[offset + 1], data[offset + 2]);
      const floor = Math.min(data[offset], data[offset + 1], data[offset + 2]);
      if (peak <= 72 || peak - floor <= 35) continue;
      const x = (offset / 4) % canvas.width;
      const y = Math.floor(offset / 4 / canvas.width);
      const cell = Math.floor(x / 36) + "," + Math.floor(y / 36);
      const saturation = peak - floor;
      if ((occupied.get(cell)?.saturation ?? 0) < saturation) occupied.set(cell, { x, y, saturation });
    }
    return [...occupied.values()].sort((a, b) => b.saturation - a.saturation);
  }, frame);
}

test("homepage renders a rotating point cloud and pauses on drag", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const preview = page.getByRole("img", { name: umapLabel });
  await expect(preview).toBeVisible();
  await expect.poll(async () => (await findPointPixels(preview, await readPreviewFrame(preview))).length).toBeGreaterThan(3);

  const initial = await readPreviewFrame(preview);
  await expect.poll(async () => (await readPreviewFrame(preview)) !== initial).toBe(true);

  const bounds = await preview.boundingBox();
  expect(bounds).not.toBeNull();
  if (!bounds) throw new Error("Preview has no visible bounds");
  const center = { x: bounds.x + bounds.width * .54, y: bounds.y + bounds.height * .53 };
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  const held = await readPreviewFrame(preview);
  await page.waitForTimeout(240);
  expect((await readPreviewFrame(preview)) === held, "Holding the pointer stops orbiting").toBe(true);

  await page.mouse.move(center.x + bounds.width * .11, center.y + bounds.height * .05, { steps: 4 });
  await expect.poll(async () => (await readPreviewFrame(preview)) !== held).toBe(true);
  const dragged = await readPreviewFrame(preview);
  await page.mouse.up();
  await expect.poll(async () => (await readPreviewFrame(preview)) !== dragged).toBe(true);

  await page.mouse.move(0, 0);
  await preview.press("Space");
  await preview.evaluate(element => (element as HTMLElement).blur());
  let paused = "";
  await expect.poll(async () => {
    const first = await readPreviewFrame(preview);
    await page.waitForTimeout(150);
    paused = await readPreviewFrame(preview);
    return paused === first;
  }, { message: "Space pauses orbiting" }).toBe(true);
  await preview.press("Space");
  await preview.evaluate(element => (element as HTMLElement).blur());
  await expect.poll(async () => (await readPreviewFrame(preview)) !== paused).toBe(true);
});

test("homepage has a UMAP-only preview with direct controls and reduced motion", async ({ page }) => {
  await page.setViewportSize({ width: 1080, height: 720 });
  await page.goto("/");
  const umap = page.getByRole("img", { name: umapLabel });
  const visual = page.locator(".home-visual");
  await expect(page.locator(".home-intro p")).toHaveCount(0);
  await expect(visual.getByRole("button")).toHaveCount(0);
  await expect(visual.getByRole("img")).toHaveCount(1);
  await expect(umap).toBeVisible();
  await expect.poll(async () => (await findPointPixels(umap, await readPreviewFrame(umap))).length).toBeGreaterThan(3);
  const firstUmap = await readPreviewFrame(umap);
  await page.waitForTimeout(240);
  expect((await readPreviewFrame(umap)) === firstUmap, "Reduced motion keeps the UMAP still").toBe(true);

  await umap.press("ArrowRight");
  await expect.poll(async () => (await readPreviewFrame(umap)) !== firstUmap).toBe(true);
  await umap.press("Home");
  // Remove the focus outline before comparing back to the untouched view.
  await umap.evaluate(element => (element as HTMLElement).blur());
  await expect.poll(async () => (await readPreviewFrame(umap)) === firstUmap).toBe(true);

  const bounds = await umap.boundingBox();
  if (!bounds) throw new Error("Preview has no visible bounds");
  const cluster = page.getByTestId("home-cluster-label");
  for (const cell of (await findPointPixels(umap, firstUmap)).slice(0, 36)) {
    await page.mouse.move(bounds.x + cell.x, bounds.y + cell.y);
    await page.waitForTimeout(40);
    if (await cluster.isVisible()) break;
  }
  await expect(cluster).toBeVisible();
  await expect(cluster).toHaveText(/^(皮层|纤维束|海马|下丘脑|侧脑室|锥体细胞层|锥体层与齿状回|纹状体|丘脑)$/);
  await page.mouse.move(2, 2);
  await expect(cluster).toBeHidden();

  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, -240);
  await page.mouse.move(2, 2);
  await expect.poll(async () => (await readPreviewFrame(umap)) !== firstUmap).toBe(true);

  await umap.press("Home");
  await umap.evaluate(element => (element as HTMLElement).blur());
  await expect.poll(async () => (await readPreviewFrame(umap)) === firstUmap).toBe(true);

  await umap.press("+");
  await umap.evaluate(element => (element as HTMLElement).blur());
  await expect.poll(async () => (await readPreviewFrame(umap)) !== firstUmap).toBe(true);
  await umap.press("-");
  await umap.evaluate(element => (element as HTMLElement).blur());
  await expect.poll(async () => (await readPreviewFrame(umap)) === firstUmap).toBe(true);
});

test("home offers published PBMC68K, COVID-19 and Visium examples", async ({ page }) => {
  await page.goto("/");
  const wordmark = page.locator(".home-wordmark");
  await expect(wordmark.getByText("ppBrowser", { exact: true })).toBeVisible();
  await expect(wordmark.locator("img")).toHaveJSProperty("complete", true);
  await expect(page.getByRole("heading", { name: /^ppBrowser\s*：\s*单细胞浏览器$/, level: 1 })).toBeVisible();
  await expect(page).toHaveTitle(/^ppBrowser ·/);
  const explore = page.getByRole("link", { name: "启动细胞探索", exact: true });
  await expect(explore).toBeVisible();
  await expect(explore).toHaveText("细胞探索");
  await expect(page.getByRole("link", { name: "启动空间对齐", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "示例数据", exact: true }).click();
  const samples = page.getByRole("tabpanel", { name: "示例数据", exact: true });
  await expect(samples.getByRole("article")).toHaveCount(3);
  const visium = samples.getByRole("article", { name: "Visium 空间数据示例", exact: true });
  const pbmc = samples.getByRole("article", { name: "PBMC68K 细胞数据示例", exact: true });
  const covid = samples.getByRole("article", { name: "COVID-19 细胞数据示例", exact: true });
  await expect(covid).toContainText("116,313 个细胞核");
  await expect(covid).toContainText("33,523 个基因");
  await expect(covid.getByRole("link", { name: /Melms et al/ }))
    .toHaveAttribute("href", "https://www.nature.com/articles/s41586-021-03569-1");
  await expect(pbmc).toContainText("65,877 个细胞");
  await expect(pbmc).toContainText("33,939 个基因");
  await expect(pbmc.getByRole("link", { name: /Zheng et al/ }))
    .toHaveAttribute("href", "https://www.nature.com/articles/ncomms14049");
  await expect(visium).toContainText("2,688 个点位");
  await expect(visium).toContainText("18,078 个基因");
  await expect(visium.getByRole("link", { name: /Palla et al/ }))
    .toHaveAttribute("href", "https://www.nature.com/articles/s41592-021-01358-2");
  await page.screenshot({ path: test.info().outputPath("home-examples.png") });

  const downloadPbmc = pbmc.getByRole("button", { name: "下载并打开 PBMC68K 示例", exact: true });
  await downloadPbmc.click();
  await expect(page.getByRole("alert")).toContainText("ppBrowser 桌面版");
  await expect(downloadPbmc).toBeEnabled();
  const downloadCovid = covid.getByRole("button", { name: "下载并打开 COVID-19 示例", exact: true });
  await downloadCovid.click();
  await expect(page.getByRole("alert")).toContainText("ppBrowser 桌面版");
  await expect(downloadCovid).toBeEnabled();
  const downloadVisium = visium.getByRole("button", { name: "下载并打开 Visium 示例", exact: true });
  await downloadVisium.click();
  await expect(page.getByRole("alert")).toContainText("ppBrowser 桌面版");
  await expect(downloadVisium).toBeEnabled();
});

test("daytime is the default and dark mode follows navigation and reload", async ({ page }) => {
  await page.setViewportSize({ width: 1080, height: 720 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const document = page.locator("html");
  const home = page.locator(".file-home");
  const datasetLibrary = page.getByRole("region", { name: "数据与文件记录" });
  await expect(document).toHaveAttribute("data-theme", "light");
  await expect(datasetLibrary).toBeInViewport({ ratio: 1 });
  await expect.poll(() => home.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
  const lightBackground = await home.evaluate(element => getComputedStyle(element).backgroundColor);

  await page.getByRole("button", { name: "切换到黑夜模式", exact: true }).click();
  await expect(document).toHaveAttribute("data-theme", "dark");
  await expect(home).not.toHaveCSS("background-color", lightBackground);

  await page.getByRole("link", { name: "启动细胞探索", exact: true }).click();
  await expect(page).toHaveURL(/#\/explore$/);
  await expect(document).toHaveAttribute("data-theme", "dark");
  await page.getByRole("link", { name: "ppBrowser 首页", exact: true }).click();
  await page.getByRole("link", { name: "启动空间对齐", exact: true }).click();
  await expect(page).toHaveURL(/#\/alignment$/);
  await expect(document).toHaveAttribute("data-theme", "dark");

  await page.reload();
  await expect(document).toHaveAttribute("data-theme", "dark");
  await page.getByRole("link", { name: "ppBrowser 首页", exact: true }).click();
  await page.getByRole("button", { name: /^切换到(?:白天|日间)模式$/ }).click();
  await expect(document).toHaveAttribute("data-theme", "light");
  await expect(home).toHaveCSS("background-color", lightBackground);
});

test("both homepage tabs fit the minimum desktop window in either theme", async ({ page }) => {
  await page.setViewportSize({ width: 1080, height: 720 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const files = Array.from({ length: 6 }, (_, index) => {
    const name = `参考组织切片_${index + 1}_${"VisiumMouseBrainSpatialExpression".repeat(4)}.h5ad`;
    return {
      path: `C:/fixtures/${name}`,
      name,
      cells: 10_000 + index,
      opened: new Date(Date.now() - (index + 1) * 60_000).toISOString(),
      hasSpatial: index % 2 === 0,
    };
  });
  await page.addInitScript((recent) => {
    localStorage.setItem("ppbrowser:recent", JSON.stringify(recent));
  }, files);
  await page.goto("/");

  const home = page.locator(".file-home");
  const library = page.getByRole("region", { name: "数据与文件记录" });
  const recentTab = library.getByRole("tab", { name: "最近文件", exact: true });
  const examplesTab = library.getByRole("tab", { name: "示例数据", exact: true });
  const recentTable = library.getByRole("table", { name: "最近打开的文件" });
  await expect(examplesTab).toHaveAttribute("aria-selected", "true");
  await expect(library.getByRole("article")).toHaveCount(3);
  const expectNoOverflow = async () => {
    await expect(library).toBeInViewport({ ratio: 1 });
    await expect.poll(() => home.evaluate(element => Math.max(
      element.scrollHeight - element.clientHeight,
      element.scrollWidth - element.clientWidth,
    ))).toBeLessThanOrEqual(1);
  };

  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: "切换到黑夜模式", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

    await recentTab.click();
    await recentTab.press("ArrowLeft");
    await expect(examplesTab).toBeFocused();
    await expect(examplesTab).toHaveCSS("outline-style", "none");
    await expect(examplesTab).toHaveCSS("box-shadow", "none");
    await examplesTab.press("ArrowRight");
    await expect(recentTab).toBeFocused();
    await expect(recentTab).toHaveCSS("outline-style", "none");
    await expect(recentTab).toHaveCSS("box-shadow", "none");
    await expect(recentTab).toHaveCSS("border-color", "rgba(0, 0, 0, 0)");
    await expect(recentTable.getByRole("columnheader")).toHaveText(["文件名", "细胞数", "打开时间"]);
    await expect(recentTable.getByRole("button")).toHaveText(files.map(file => file.name));
    await expect(recentTable).toBeInViewport({ ratio: 1 });
    await expectNoOverflow();
    await page.screenshot({ path: test.info().outputPath(`home-recent-${theme}-1080.png`) });

    await examplesTab.click();
    await expect(library.getByRole("article")).toHaveCount(3);
    await expectNoOverflow();
    await page.screenshot({ path: test.info().outputPath(`home-examples-${theme}-1080.png`) });
  }
});

test("home example actions stay blank while cache checks are pending", async ({ page }) => {
  type CacheReply = "cached" | "missing" | "failed";
  await page.addInitScript(() => {
    const pending = new Map<string, (reply: CacheReply) => void>();
    const calls: string[] = [];
    const cacheCommands = new Set(["example_cached", "covid_example_cached", "visium_example_cached"]);
    Object.assign(window, {
      isTauri: true,
      homeCacheCalls: calls,
      releaseHomeCache: (command: string, reply: CacheReply) => {
        const release = pending.get(command);
        if (!release) throw new Error(`No pending cache check: ${command}`);
        pending.delete(command);
        release(reply);
      },
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
          if (!cacheCommands.has(command)) throw new Error(`Unexpected desktop command: ${command}`);
          calls.push(command);
          return new Promise<boolean>((resolve, reject) => pending.set(command, reply => {
            if (reply === "failed") reject(new Error("Fixture cache unavailable"));
            else resolve(reply === "cached");
          }));
        },
      },
    });
  });
  await page.goto("/");
  const cacheCalls = () => page.evaluate(() => "homeCacheCalls" in window && Array.isArray(window.homeCacheCalls) ? window.homeCacheCalls : []);
  const release = (command: string, reply: CacheReply) => page.evaluate(({ command, reply }) => {
    if (!("releaseHomeCache" in window) || typeof window.releaseHomeCache !== "function") {
      throw new Error("The fixture cache controller is missing");
    }
    window.releaseHomeCache(command, reply);
  }, { command, reply });
  await expect.poll(cacheCalls).toEqual(expect.arrayContaining(["example_cached", "covid_example_cached", "visium_example_cached"]));

  const samples = page.getByRole("tabpanel", { name: "示例数据", exact: true });
  const actionSlot = (name: string) => samples.getByRole("article", { name, exact: true }).locator(".home-example-actions");
  const pbmcSlot = actionSlot("PBMC68K 细胞数据示例");
  const covidSlot = actionSlot("COVID-19 细胞数据示例");
  const visiumSlot = actionSlot("Visium 空间数据示例");
  const pbmc = pbmcSlot.getByRole("button");
  const covid = covidSlot.getByRole("button");
  const visium = visiumSlot.getByRole("button");
  const slots = [pbmcSlot, covidSlot, visiumSlot];
  const actionBounds = () => Promise.all(slots.map(slot => slot.boundingBox()));
  const expectBlankAction = async (slot: Locator) => {
    await expect(slot).toHaveAttribute("aria-busy", "true");
    await expect(slot).toBeEmpty();
    await expect(slot.getByRole("button")).toHaveCount(0);
  };
  for (const slot of slots) await expectBlankAction(slot);
  await expect(samples.getByText("检查缓存…", { exact: true })).toHaveCount(0);
  await expect(samples.getByText("下载并打开", { exact: true })).toHaveCount(0);
  const pendingBounds = await actionBounds();
  expect(pendingBounds.map(box => box?.height)).toEqual([30, 30, 30]);

  await release("example_cached", "cached");
  await expect(pbmc).toHaveAccessibleName("打开 PBMC68K 示例");
  await expect(pbmc).toBeEnabled();
  await expectBlankAction(visiumSlot);
  await expect(samples.getByText("下载并打开", { exact: true })).toHaveCount(0);

  await release("visium_example_cached", "missing");
  await expect(visium).toHaveAccessibleName("下载并打开 Visium 示例");
  await expect(visium).toBeEnabled();

  await release("covid_example_cached", "failed");
  await expect(covid).toHaveText("重试检查");
  await expect(covid).toHaveAccessibleName("重试检查 COVID-19 示例缓存");
  await expect(covid).toBeEnabled();
  await covid.click();
  await expect.poll(async () => (await cacheCalls()).filter(command => command === "covid_example_cached").length).toBe(2);
  await expectBlankAction(covidSlot);
  await expect(samples.getByText("检查缓存…", { exact: true })).toHaveCount(0);
  await expect.poll(actionBounds).toEqual(pendingBounds);
  await release("covid_example_cached", "cached");
  await expect(covid).toHaveAccessibleName("打开 COVID-19 示例");
  await expect(covid).toBeEnabled();
  await expect(pbmc).toHaveAccessibleName("打开 PBMC68K 示例");
  await expect(visium).toHaveAccessibleName("下载并打开 Visium 示例");
  await expect.poll(actionBounds).toEqual(pendingBounds);
});

test("examples keep independent cache states and open their matching workspaces", async ({ page }) => {
  await page.addInitScript(() => {
    const commands: string[] = [];
    const opens: Record<string, unknown>[] = [];
    Object.assign(window, {
      isTauri: true,
      exampleCommands: commands,
      exampleOpens: opens,
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string, args: Record<string, unknown> = {}) {
          switch (command) {
            case "example_cached": return true;
            case "covid_example_cached": return false;
            case "visium_example_cached": return false;
            case "download_example":
            case "download_covid_example":
            case "download_visium_example":
              commands.push(command);
              return command === "download_example" ? "C:/cache/pbmc68k.h5ad" : command === "download_covid_example" ? "C:/cache/covid19-lung.h5ad" : "C:/cache/visium-hne-mouse-brain.h5ad";
            case "open_h5ad": {
              opens.push(args);
              const spatial = String(args.path).includes("visium");
              const covid = String(args.path).includes("covid19");
              return {
                id: spatial ? 2 : covid ? 3 : 1, name: spatial ? "visium.h5ad" : covid ? "covid19-lung.h5ad" : "pbmc68k.h5ad", path: args.path,
                cells: 3, genes: 0, bytes: 1024, geneNames: [],
                projections: spatial ? [] : [covid ? "X_UMAP" : "X_tsne"],
                groupings: spatial ? ["cluster"] : covid ? ["donor_id", "cell_type", "disease"] : ["celltype"], hasSpatial: spatial,
              };
            }
            case "read_projection": {
              const metadata = new TextEncoder().encode(JSON.stringify({
                categories: [{ name: "细胞类型", count: 3 }], total: 3, invalid: 0, bounds: [5, 6, 23, 18],
              }));
              const offset = 16 + Math.ceil(metadata.length / 4) * 4;
              const packet = new ArrayBuffer(offset + 48);
              new Uint8Array(packet).set(new TextEncoder().encode("PPB1"));
              const header = new DataView(packet);
              header.setUint32(4, 1, true); header.setUint32(8, metadata.length, true); header.setUint32(12, 3, true);
              new Uint8Array(packet, 16).set(metadata);
              new Float32Array(packet, offset).set([5, 13, 23, 6, 10, 18]);
              new Uint32Array(packet, offset + 36).set([0, 1, 2]);
              return packet;
            }
            case "read_spatial_reference": return new ArrayBuffer(0);
            case "close_dataset": return null;
            case "cell_name": return "测试细胞";
            default: throw new Error(`Unexpected command: ${command}`);
          }
        },
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "打开 PBMC68K 示例", exact: true }).click();
  await expect(page).toHaveURL(/#\/explore$/);
  await expect(page.getByRole("combobox", { name: "投影类型", exact: true })).toHaveText("t-SNE");
  await page.getByRole("link", { name: "ppBrowser 首页", exact: true }).click();
  await page.getByRole("tab", { name: "示例数据", exact: true }).click();
  await expect(page.getByRole("button", { name: "打开 PBMC68K 示例", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "下载并打开 COVID-19 示例", exact: true }).click();
  await expect(page).toHaveURL(/#\/explore$/);
  await expect(page.getByRole("combobox", { name: "投影类型", exact: true })).toHaveText("UMAP");
  await expect(page.getByRole("combobox", { name: "分群依据", exact: true })).toHaveText("cell_type");
  await page.getByRole("link", { name: "ppBrowser 首页", exact: true }).click();
  await page.getByRole("tab", { name: "示例数据", exact: true }).click();
  await expect(page.getByRole("button", { name: "打开 COVID-19 示例", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "下载并打开 Visium 示例", exact: true }).click();
  await expect(page).toHaveURL(/#\/alignment$/);
  await expect(page.getByText("spatial 已就绪 · 3 个点位", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & { exampleCommands?: string[] }).exampleCommands))
    .toEqual(["download_example", "download_covid_example", "download_visium_example"]);
  expect(await page.evaluate(() => (window as Window & { exampleOpens?: unknown[] }).exampleOpens)).toEqual([
    { path: "C:/cache/pbmc68k.h5ad", requireSpatial: false },
    { path: "C:/cache/covid19-lung.h5ad", requireSpatial: false },
    { path: "C:/cache/visium-hne-mouse-brain.h5ad", requireSpatial: true },
  ]);
});

for (const { label, route, filename, requireSpatial } of [
  { label: "启动细胞探索", route: "explore", filename: "cells.h5ad", requireSpatial: false },
  { label: "启动空间对齐", route: "alignment", filename: "section.h5ad", requireSpatial: true },
]) {
  test(`homepage native picker opens ${route} with a different file after returning home`, async ({ page }) => {
    const previous = { ...demoDataset(3), id: 1, name: "previous-section.h5ad", path: "C:/fixtures/previous-section.h5ad" };
    const next = { ...demoDataset(3), id: 2, name: filename, path: `C:/fixtures/${filename}`, hasSpatial: requireSpatial };
    await page.addInitScript(({ previous, next }) => {
      const homePickerCalls: Record<string, unknown>[] = [];
      const canceledPicker = new Promise<null>(resolve => {
        Object.assign(window, { cancelHomePicker: () => resolve(null) });
      });
      const selections = [previous, canceledPicker, next];
      Object.assign(window, {
        isTauri: true,
        homePickerCalls,
        __TAURI_INTERNALS__: {
          async invoke(command: string, args: Record<string, unknown> = {}) {
            if (command === "example_cached" || command === "visium_example_cached") return false;
            if (command === "open_h5ad") {
              homePickerCalls.push(args);
              return selections[homePickerCalls.length - 1];
            }
            throw new Error(`Unexpected desktop command: ${command}`);
          },
        },
      });
    }, { previous, next });

    await page.goto("/");
    await page.getByRole("link", { name: "启动空间对齐", exact: true }).click();
    await expect(page).toHaveURL(/#\/alignment$/);
    await expect(page.getByText(previous.name, { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "ppBrowser 首页", exact: true }).click();

    await expect(page.getByRole("tab", { name: "示例数据", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.getByRole("tab", { name: "最近文件", exact: true }).click();
    const pickerCalls = () => page.evaluate(() => "homePickerCalls" in window ? window.homePickerCalls : []);
    const initialOpen = { path: null, requireSpatial: true };
    const openNewFile = { path: null, requireSpatial };
    const launch = page.getByRole("link", { name: label, exact: true });
    const previousFile = page.getByRole("button", { name: `${previous.name}，${previous.cells} 个细胞`, exact: true });
    await expect(launch).toBeVisible();
    const homeUrl = page.url();
    await launch.press("Enter");
    await expect.poll(pickerCalls).toEqual([initialOpen, openNewFile]);
    await expect(previousFile).toBeDisabled();
    await expect(page.getByRole("link", { name: "启动细胞探索", exact: true })).toHaveText("细胞探索");
    await expect(page.getByRole("link", { name: "启动空间对齐", exact: true })).toHaveText("空间对齐");
    await page.evaluate(() => {
      if ("cancelHomePicker" in window && typeof window.cancelHomePicker === "function") window.cancelHomePicker();
    });
    await expect(previousFile).toBeEnabled();
    await expect(page).toHaveURL(homeUrl);
    await expect(page.getByRole("alert")).toHaveCount(0);

    await launch.click();
    await expect(page).toHaveURL(new URL(`#/${route}`, homeUrl).href);
    await expect(page.getByText(filename, { exact: true })).toBeVisible();
    expect(await pickerCalls()).toEqual([initialOpen, openNewFile, openNewFile]);
  });
}

test("recent h5ad files open in the chosen workspace and update legacy records", async ({ page }) => {
  const cellsPath = String.raw`\\?\C:\fixtures\cells.h5ad`;
  const legacyNonspatialPath = String.raw`\\?\UNC\fixture-server\samples\legacy-cells.h5ad`;
  await page.addInitScript(({ cellsPath, legacyNonspatialPath }) => {
    const files = [
      { path: "C:/fixtures/section.h5ad", name: "section.h5ad", cells: 3, hasSpatial: true },
      { path: cellsPath, name: "cells.h5ad", cells: 3, hasSpatial: false },
      { path: "C:/fixtures/legacy-section.h5ad", name: "legacy-section.h5ad", cells: 3 },
      { path: legacyNonspatialPath, name: "legacy-cells.h5ad", cells: 3 },
    ];
    localStorage.setItem("ppbrowser:recent", JSON.stringify(files.map((file) => ({
      ...file, opened: new Date().toISOString(),
    }))));
    const spatialPaths = new Set(["C:/fixtures/section.h5ad", "C:/fixtures/legacy-section.h5ad"]);
    const recentFileCalls: { command: string; args: Record<string, unknown> }[] = [];
    Object.assign(window, {
      isTauri: true,
      recentFileCalls,
      __TAURI_INTERNALS__: {
        async invoke(command: string, args: Record<string, unknown> = {}) {
          switch (command) {
            case "visium_example_cached":
              return false;
            case "has_spatial_coordinates":
              recentFileCalls.push({ command, args });
              return spatialPaths.has(String(args.path));
            case "open_h5ad": {
              recentFileCalls.push({ command, args });
              const path = args.path ?? cellsPath;
              const index = files.findIndex((file) => file.path === path);
              const file = files[index];
              if (!file) throw new Error(`Unrecognized recent file: ${path}`);
              const hasSpatial = spatialPaths.has(file.path);
              if (args.requireSpatial && !hasSpatial) throw new Error("空间对齐需要带空间坐标的 h5ad 文件。");
              return {
                ...file, id: index + 1, bytes: 1024, genes: 0,
                geneNames: [], groupings: [], projections: ["X_umap"],
                hasSpatial,
              };
            }
            case "read_projection": {
              const meta = new TextEncoder().encode(JSON.stringify({
                categories: [{ name: "全部细胞", count: 3 }], total: 3, invalid: 0, bounds: [5, 6, 23, 18],
              }));
              const offset = 16 + Math.ceil(meta.length / 4) * 4;
              const packet = new ArrayBuffer(offset + 48);
              new Uint8Array(packet).set(new TextEncoder().encode("PPB1"));
              const header = new DataView(packet);
              header.setUint32(4, 1, true);
              header.setUint32(8, meta.length, true);
              header.setUint32(12, 3, true);
              new Uint8Array(packet, 16).set(meta);
              new Float32Array(packet, offset).set([5, 13, 23, 6, 10, 18]);
              new Uint32Array(packet, offset + 36).set([0, 1, 2]);
              return packet;
            }
            case "read_spatial_reference":
              return new ArrayBuffer(0);
            case "cell_name":
              return "测试细胞";
            case "close_dataset":
              return null;
            default:
              throw new Error(`Unexpected desktop command: ${command}`);
          }
        },
      },
    });
  }, { cellsPath, legacyNonspatialPath });

  await page.goto("/");
  const home = page.getByRole("link", { name: "ppBrowser 首页", exact: true });
  const recentTab = page.getByRole("tab", { name: "最近文件", exact: true });
  const section = page.getByRole("button", { name: "section.h5ad，3 个细胞", exact: true });
  await expect(page.getByRole("tab", { name: "示例数据", exact: true })).toHaveAttribute("aria-selected", "true");
  await recentTab.click();
  const cells = page.getByRole("button", { name: "cells.h5ad，3 个细胞", exact: true });
  const cellsRow = page.getByRole("row").filter({ has: cells });
  const cellsCount = cellsRow.getByRole("cell", { name: "3", exact: true });
  const openExplore = page.getByRole("menuitem", { name: "细胞探索", exact: true });
  const openAlignment = page.getByRole("menuitem", { name: "空间对齐", exact: true });
  const fileCalls = () => page.evaluate(() => (window as Window & {
    recentFileCalls: { command: string; args: Record<string, unknown> }[];
  }).recentFileCalls);
  const persistedSpatial = (path: string) => page.evaluate((filePath) => {
    const entries = JSON.parse(localStorage.getItem("ppbrowser:recent") || "[]") as {
      path: string;
      hasSpatial?: boolean;
    }[];
    return entries.find((file) => file.path === filePath)?.hasSpatial;
  }, path);
  const menuCrossing = async () => {
    const [triggerBox, itemBox] = await Promise.all([section.boundingBox(), openAlignment.boundingBox()]);
    if (!triggerBox || !itemBox) return null;
    const itemY = itemBox.y + itemBox.height / 2;
    const viewport = page.viewportSize();
    if (!viewport || itemY < 0 || itemY >= viewport.height) return null;
    const left = Math.max(triggerBox.x, itemBox.x);
    const right = Math.min(triggerBox.x + triggerBox.width, itemBox.x + itemBox.width);
    if (right <= left) return null;
    return { x: (left + right) / 2, triggerY: triggerBox.y + triggerBox.height / 2, itemY };
  };

  await expect(section.locator("svg.lucide-chevron-down")).toHaveCount(0);
  await expect(cells).toHaveCSS("font-weight", "400");
  await expect(cells.getByText("cells.h5ad", { exact: true })).toHaveAttribute("title", String.raw`C:\fixtures\cells.h5ad`);
  await recentTab.focus();
  await section.hover();
  await expect(openExplore).toBeVisible();
  await expect(openAlignment).toBeVisible();
  // Visibility can precede positioning for a newly mounted Radix portal.
  await expect.poll(menuCrossing).not.toBeNull();
  await expect(recentTab).toBeFocused();
  expect(await fileCalls()).toEqual([]);
  const idleBackground = await cellsRow.evaluate(row => getComputedStyle(row).backgroundColor);
  await cellsCount.hover();
  await expect(cellsRow).not.toHaveCSS("background-color", idleBackground);
  await expect(openExplore).toBeHidden();
  await expect(openAlignment).toBeHidden();
  await expect(recentTab).toBeFocused();
  expect(await fileCalls()).toEqual([]);

  await section.hover();
  await expect(openExplore).toBeVisible();
  await expect(openAlignment).toBeVisible();
  await expect.poll(menuCrossing).not.toBeNull();
  const { x, triggerY, itemY } = (await menuCrossing())!;
  // Move through the gap between the trigger and the portalled menu as a user would.
  await page.mouse.move(x, triggerY);
  await page.mouse.move(x, itemY, { steps: 8 });
  await expect(openAlignment).toBeVisible();
  expect(await fileCalls()).toEqual([]);
  await openAlignment.click();
  await expect(page).toHaveURL(/#\/alignment$/);
  await expect(page.getByText("section.h5ad", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "更多对齐操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "打开其他数据", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("空间对齐需要带空间坐标的 h5ad 文件。");
  await expect(page).toHaveURL(/#\/alignment$/);
  await expect(page.getByText("section.h5ad", { exact: true })).toBeVisible();

  await home.click();
  await recentTab.click();
  await section.focus();
  await section.press("ArrowDown");
  await expect(openExplore).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#\/explore$/);

  await home.click();
  await recentTab.click();
  await cells.click();
  await expect(page).toHaveURL(/#\/explore$/);
  await expect(openAlignment).toHaveCount(0);

  await home.click();
  await recentTab.click();
  const legacySpatialPath = "C:/fixtures/legacy-section.h5ad";
  const legacySection = page.getByRole("button", { name: "legacy-section.h5ad，3 个细胞", exact: true });
  await legacySection.hover();
  await expect(openAlignment).toHaveCount(0);
  expect((await fileCalls()).filter(({ args }) => args.path === legacySpatialPath)).toEqual([]);
  await legacySection.click();
  await expect(openExplore).toBeVisible();
  await expect(openAlignment).toBeVisible();
  await expect.poll(() => persistedSpatial(legacySpatialPath)).toBe(true);
  expect((await fileCalls()).filter(({ args }) => args.path === legacySpatialPath)).toEqual([
    { command: "has_spatial_coordinates", args: { path: legacySpatialPath } },
  ]);
  await openAlignment.click();
  await expect(page).toHaveURL(/#\/alignment$/);

  await home.click();
  await recentTab.click();
  const legacyCells = page.getByRole("button", { name: "legacy-cells.h5ad，3 个细胞", exact: true });
  await expect(legacyCells.getByText("legacy-cells.h5ad", { exact: true }))
    .toHaveAttribute("title", String.raw`\\fixture-server\samples\legacy-cells.h5ad`);
  await legacyCells.click();
  await expect(page).toHaveURL(/#\/explore$/);
  await expect(openAlignment).toHaveCount(0);
  await expect.poll(() => persistedSpatial(legacyNonspatialPath)).toBe(false);
  expect(await fileCalls()).toEqual([
    { command: "open_h5ad", args: { path: "C:/fixtures/section.h5ad", requireSpatial: true } },
    { command: "open_h5ad", args: { path: null, requireSpatial: true } },
    { command: "open_h5ad", args: { path: "C:/fixtures/section.h5ad", requireSpatial: false } },
    { command: "open_h5ad", args: { path: cellsPath, requireSpatial: false } },
    { command: "has_spatial_coordinates", args: { path: legacySpatialPath } },
    { command: "open_h5ad", args: { path: legacySpatialPath, requireSpatial: true } },
    { command: "has_spatial_coordinates", args: { path: legacyNonspatialPath } },
    { command: "open_h5ad", args: { path: legacyNonspatialPath, requireSpatial: false } },
  ]);
});

test("exactly three routes support direct entry and browser history",async({page})=>{
  await page.goto("/");
  await page.getByRole("link",{name:"启动空间对齐"}).click();await expect(page).toHaveURL(/#\/alignment$/);
  await expect(page.getByRole("link",{name:"ppBrowser 首页",exact:true})).toBeVisible();
  await expect(page.getByRole("heading",{name:"空间对齐",exact:true})).toBeVisible();
  const nav=page.getByRole("navigation",{name:"主导航"});await expect(nav).toHaveCount(0);
  await expect(page.getByText("先打开一个数据集",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"探索演示数据",exact:true}).click();
  await expect(page.getByText("给空间点位一个参照",{exact:true})).toBeVisible();await expect(page).toHaveURL(/#\/alignment$/);
  await page.getByRole("link",{name:"ppBrowser 首页",exact:true}).click();
  await page.getByRole("link",{name:"启动细胞探索",exact:true}).click();await expect(page).toHaveURL(/#\/explore$/);
  await expect(nav).toHaveCount(0);
  await expect(page.getByRole("link",{name:"空间对齐",exact:true})).toHaveCount(0);
  const inspector = page.getByRole("complementary", { name: "着色与筛选", exact: true });
  await expect(inspector).toBeVisible();
  await expect(inspector.getByRole("searchbox", { name: "查找分群", exact: true })).toHaveCount(0);
  await expect(page.getByText(/正在准备.*点位/)).toBeHidden();
  await page.goBack();await expect(page).toHaveURL(/#\/$/);
  await page.goBack();await expect(page).toHaveURL(/#\/alignment$/);await expect(page.getByText("给空间点位一个参照",{exact:true})).toBeVisible();
  await page.goForward();
  await page.goForward();await expect(page).toHaveURL(/#\/explore$/);
  await page.getByRole("button", { name: "查看操作帮助", exact: true }).click();
  const help = page.getByRole("complementary", { name: "操作帮助", exact: true });
  await expect(help).toBeVisible();
  await expect(help.getByText("查看数据结构", { exact: true })).toHaveCount(0);
  await page.getByRole("button",{name:"数据说明",exact:true}).click();await expect(page.getByRole("complementary",{name:"数据说明"})).toBeVisible();await expect(page).toHaveURL(/#\/explore$/);
  await expect(help).toBeHidden();
  await page.getByRole("button",{name:"关闭数据说明"}).click();
  await page.reload();await expect(page.getByText("先打开一个数据集",{exact:true})).toBeVisible();
  await page.goto("/#/unknown");await expect(page).toHaveURL(/#\/$/);await expect(page.getByRole("link",{name:"启动细胞探索",exact:true})).toBeVisible();
  await page.setViewportSize({width:1080,height:760});await page.screenshot({path:test.info().outputPath("home-1080.png")});
});

test("embedded tissue and spots enter alignment at their fitted size", async ({ page }) => {
  const reference = { width: 1200, height: 1280, scale: .17, spotDiameter: 200 };
  type EntryTrace = {
    images: { x: number; y: number; width: number; height: number }[];
    markerAreas: number[];
    stop: () => void;
  };
  await page.addInitScript((reference) => {
    const images: EntryTrace["images"] = [];
    const markerAreas: number[] = [];
    const sample = document.createElement("canvas");
    sample.width = 192;
    sample.height = 160;
    const context = sample.getContext("2d", { willReadFrequently: true })!;
    let frame = 0;
    const record = () => {
      const tissue = document.querySelector<HTMLImageElement>(".alignment-canvas .tissue-layer");
      if (tissue?.complete && tissue.naturalWidth > 0 && getComputedStyle(tissue).visibility === "visible") {
        const { x, y, width, height } = tissue.getBoundingClientRect();
        if (width > 0 && height > 0) images.push({ x, y, width, height });
      }
      const points = document.querySelector<HTMLCanvasElement>(".alignment-canvas .scatter-canvas");
      if (points?.width && points.height && getComputedStyle(points).opacity !== "0") {
        context.clearRect(0, 0, sample.width, sample.height);
        context.drawImage(points, 0, 0, sample.width, sample.height);
        const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
        let area = 0;
        for (let offset = 3; offset < pixels.length; offset += 4) area += pixels[offset];
        if (area > 0) markerAreas.push(area);
      }
      frame = requestAnimationFrame(record);
    };
    frame = requestAnimationFrame(record);
    Object.assign(window, {
      isTauri: true,
      alignmentEntryTrace: { images, markerAreas, stop: () => cancelAnimationFrame(frame) } satisfies EntryTrace,
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
          switch (command) {
            case "visium_example_cached":
              return false;
            case "open_h5ad":
              return {
                id: 1, name: "embedded.h5ad", path: "C:/fixtures/embedded.h5ad", bytes: 1024,
                cells: 3, genes: 0, geneNames: [], projections: [], groupings: [], hasSpatial: true,
              };
            case "read_spatial_reference": {
              const { width, height, scale, spotDiameter } = reference;
              const packet = new ArrayBuffer(24 + width * height * 3);
              const header = new DataView(packet);
              header.setUint32(0, width, true);
              header.setUint32(4, height, true);
              header.setFloat64(8, scale, true);
              header.setFloat64(16, spotDiameter, true);
              new Uint8Array(packet, 24).fill(185);
              return packet;
            }
            case "read_projection": {
              const meta = new TextEncoder().encode(JSON.stringify({
                categories: [{ name: "全部细胞", count: 3 }], total: 3, invalid: 0,
                bounds: [2000, 1600, 6200, 4500],
              }));
              const offset = 16 + Math.ceil(meta.length / 4) * 4;
              const packet = new ArrayBuffer(offset + 48);
              new Uint8Array(packet).set(new TextEncoder().encode("PPB1"));
              const header = new DataView(packet);
              header.setUint32(4, 1, true);
              header.setUint32(8, meta.length, true);
              header.setUint32(12, 3, true);
              new Uint8Array(packet, 16).set(meta);
              new Float32Array(packet, offset).set([2000, 4000, 6200, 1600, 3100, 4500]);
              new Uint32Array(packet, offset + 36).set([0, 1, 2]);
              return packet;
            }
            case "cell_name":
              return "测试点位";
            default:
              throw new Error(`Unexpected desktop command: ${command}`);
          }
        },
      },
    });
  }, reference);

  await page.goto("/");
  await page.getByRole("link", { name: "启动空间对齐", exact: true }).press("Enter");
  await expect(page).toHaveURL(/#\/alignment$/);
  const tissue = page.getByRole("img", { name: "组织切片参考图", exact: true });
  const marker = page.getByRole("spinbutton", { name: "点径 / px", exact: true });
  await expect(tissue).toBeVisible();
  await expect(page.getByText(/正在准备.*点位/)).toBeHidden();
  await expect.poll(async () => {
    const box = (await tissue.boundingBox())!;
    const fittedDiameter = reference.spotDiameter * reference.scale * box.height / reference.height;
    return Math.abs(Number(await marker.inputValue()) - fittedDiameter);
  }).toBeLessThan(.15);
  await expect.poll(() => page.evaluate(() => {
    const trace = (window as Window & { alignmentEntryTrace: EntryTrace }).alignmentEntryTrace;
    return Math.min(trace.images.length, trace.markerAreas.length);
  })).toBeGreaterThanOrEqual(3);
  const { images, markerAreas } = await page.evaluate(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const trace = (window as Window & { alignmentEntryTrace: EntryTrace }).alignmentEntryTrace;
    trace.stop();
    return { images: trace.images, markerAreas: trace.markerAreas };
  });

  const fittedImage = images.at(-1)!;
  const dimensions = ["x", "y", "width", "height"] as const;
  for (const dimension of dimensions) {
    expect(Math.abs(images[0][dimension] - fittedImage[dimension]), `first tissue frame ${dimension}`)
      .toBeLessThanOrEqual(1);
  }
  const fittedArea = markerAreas.at(-1)!;
  expect(Math.abs(markerAreas[0] / fittedArea - 1), "first visible spot area matches fitted area").toBeLessThan(.15);

  const plot = page.getByTestId("scatter-plot");
  const zoomGroup = page.getByRole("group", { name: "视图缩放", exact: true });
  const zoomReadout = zoomGroup.getByRole("textbox", { name: "视图缩放倍率", exact: true });
  const readBounds = async () => {
    const [image, stage] = await Promise.all([tissue.boundingBox(), plot.boundingBox()]);
    return { image: image!, stage: stage! };
  };
  const expectFitAt = async (zoom: number) => {
    await expect(zoomReadout).toHaveValue(`${Math.round(zoom * 100)}%`);
    await expect.poll(async () => {
      const { image, stage } = await readBounds();
      const scale = Math.min(stage.width / reference.width, stage.height / reference.height) * .74 * zoom;
      return Math.max(
        Math.abs(image.width - reference.width * scale),
        Math.abs(image.height - reference.height * scale),
        Math.abs(image.x + image.width / 2 - (stage.x + stage.width / 2)),
        Math.abs(image.y + image.height / 2 - (stage.y + stage.height / 2)),
      );
    }, { message: `tissue aspect and centered fit at ${Math.round(zoom * 100)}%` }).toBeLessThanOrEqual(1);
    return readBounds();
  };
  const expectRestored = (restored: typeof fittedImage, baseline: typeof fittedImage) => {
    for (const dimension of dimensions) {
      expect(Math.abs(restored[dimension] - baseline[dimension]), `restored tissue ${dimension}`).toBeLessThanOrEqual(1);
    }
  };

  const x = page.getByRole("spinbutton", { name: "X / px", exact: true });
  const y = page.getByRole("spinbutton", { name: "Y / px", exact: true });
  const translation = { x: 18, y: -11 };
  await x.fill(String(translation.x));
  await x.press("Enter");
  await y.fill(String(translation.y));
  await y.press("Enter");
  const expectPose = async () => {
    await expect(x).toHaveValue(String(translation.x));
    await expect(y).toHaveValue(String(translation.y));
  };
  const expectRegisteredSpot = async () => {
    const { image } = await readBounds();
    // The middle fixture spot should remain pickable at its expected image pixel.
    const spot = { x: 4000, y: 3100 };
    const imageX = spot.x * reference.scale + translation.x;
    const imageY = spot.y * reference.scale + translation.y;
    await expect(async () => {
      await page.mouse.move(1, 1);
      await page.mouse.move(
        image.x + imageX * image.width / reference.width,
        image.y + imageY * image.height / reference.height,
      );
      await expect(page.getByTestId("point-tooltip")).toContainText(
        `X ${spot.x.toFixed(3)} · Y ${spot.y.toFixed(3)}`,
        { timeout: 500 },
      );
    }).toPass({ timeout: 5_000 });
  };
  await expectPose();
  const wide = page.viewportSize()!;
  const narrow = { width: 850, height: wide.height };
  const initialFit = await expectFitAt(1);
  expect(initialFit.stage.width / initialFit.stage.height).toBeGreaterThan(reference.width / reference.height);
  await page.setViewportSize(narrow);
  const narrowFit = await expectFitAt(1);
  expect(narrowFit.stage.width / narrowFit.stage.height).toBeLessThan(reference.width / reference.height);
  await expectPose();
  await expectRegisteredSpot();
  await page.setViewportSize(wide);
  expectRestored((await expectFitAt(1)).image, initialFit.image);

  await zoomGroup.getByRole("button", { name: "放大视图", exact: true }).click();
  const enlarged = await expectFitAt(1.25);
  await page.setViewportSize(narrow);
  await expectFitAt(1.25);
  await expectPose();
  await page.setViewportSize(wide);
  expectRestored((await expectFitAt(1.25)).image, enlarged.image);
  await expectPose();
  await expectRegisteredSpot();

  await zoomReadout.fill("150");
  await zoomReadout.press("Tab");
  await expectFitAt(1.5);
  await zoomReadout.fill("250");
  await zoomReadout.press("Escape");
  await expectFitAt(1.5);
  await expectPose();
  await expectRegisteredSpot();
});

test("desktop save cancellation and saved spatial copy handoff", async ({ page }) => {
  const sourcePath = "C:\\fixtures\\Spatial example\\original.h5ad";
  await page.addInitScript((sourcePath) => {
    const calls: { command: string; args: Record<string, unknown> }[] = [];
    const clipboardWrites: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { async writeText(text: string) { clipboardWrites.push(text); } },
    });
    let saveCount = 0;
    Object.assign(window, {
      isTauri: true,
      saveHandoffCalls: calls,
      alignmentClipboardWrites: clipboardWrites,
      __TAURI_INTERNALS__: {
        async invoke(command: string, args: Record<string, unknown> = {}) {
          calls.push({ command, args });
          switch (command) {
            case "example_cached":
            case "visium_example_cached":
              return false;
            case "read_spatial_reference":
              return new ArrayBuffer(0);
            case "open_h5ad": {
              const saved = args.path === "aligned.h5ad";
              return {
                id: saved ? 2 : 1, name: saved ? "aligned.h5ad" : "original.h5ad",
                path: saved ? "aligned.h5ad" : sourcePath, bytes: 1024, cells: 3, genes: 0,
                geneNames: [], projections: ["X_umap"], groupings: saved ? [] : ["cluster"],
                numericGroupings: saved ? [] : ["signal"], hasSpatial: true,
              };
            }
            case "save_aligned_h5ad":
              return ++saveCount === 1 ? null : "aligned.h5ad";
            case "read_numeric_observation":
              return Float32Array.of(1, 3, 5).buffer;
            case "read_projection": {
              const coordinates = args.id === 2 ? [22, 30, 40] : [5, 13, 23];
              const grouped = args.group === "cluster";
              const categories = grouped
                ? [{ name: "Cortex", count: 2 }, { name: "Thalamus", count: 1 }]
                : [{ name: "全部细胞", count: 3 }];
              const meta = new TextEncoder().encode(JSON.stringify({
                categories, total: 3, invalid: 0,
                bounds: [coordinates[0], 6, coordinates[2], 18],
              }));
              const offset = 16 + Math.ceil(meta.length / 4) * 4;
              const packet = new ArrayBuffer(offset + 48);
              new Uint8Array(packet).set(new TextEncoder().encode("PPB1"));
              const header = new DataView(packet);
              header.setUint32(4, 1, true);
              header.setUint32(8, meta.length, true);
              header.setUint32(12, 3, true);
              new Uint8Array(packet, 16).set(meta);
              new Float32Array(packet, offset).set([...coordinates, 6, 10, 18]);
              if (grouped) new Uint32Array(packet, offset + 24).set([0, 1, 0]);
              new Uint32Array(packet, offset + 36).set([0, 1, 2]);
              return packet;
            }
            case "cell_name":
              return "测试细胞";
            case "close_dataset":
              return null;
            default:
              throw new Error(`Unexpected desktop command: ${command}`);
          }
        },
      },
    });
  }, sourcePath);

  await page.goto("/");
  await page.getByRole("link", { name: "启动空间对齐", exact: true }).click();
  await expect(page).toHaveURL(/#\/alignment$/);
  await expect(page.getByText("spatial 已就绪 · 3 个点位")).toBeVisible();
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 48; canvas.height = 32;
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.getByTestId("tissue-file").setInputFiles({ name: "reference.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  await expect(page.getByRole("img", { name: "组织切片参考图" })).toBeVisible();
  await expect(page.locator(".alignment-caption")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "关闭当前数据集", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "复制文件路径", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "文件路径已复制" })).toBeVisible();
  expect(await page.evaluate(() => (window as Window & {
    alignmentClipboardWrites: string[];
  }).alignmentClipboardWrites)).toEqual([sourcePath]);
  await expect(page).toHaveURL(/#\/alignment$/);
  await expect(page.getByText("original.h5ad", { exact: true })).toBeVisible();
  await expect(page.getByRole("img", { name: "组织切片参考图" })).toBeVisible();

  const pointCanvas = page.getByTestId("scatter-plot").locator("canvas");
  const editColors = page.getByRole("button", { name: "调节配色", exact: true });
  const palette = page.getByRole("dialog", { name: "点位配色", exact: true });
  const waitForPaintChange = (previous: string | null) => expect.poll(async () => {
    const frame = await readPreviewFrame(pointCanvas);
    return Boolean(frame && frame !== previous);
  }).toBe(true);

  await waitForPaintChange(null);
  const initialGroups = await readPreviewFrame(pointCanvas);
  await editColors.click();
  const cortexColor = palette.getByLabel("Cortex 颜色", { exact: true });
  await expect(cortexColor).toHaveCSS("padding", "0px");
  await expect(cortexColor).toHaveCSS("border-width", "0px");
  await expect(cortexColor).toHaveCSS("width", "26px");
  await expect(cortexColor).toHaveCSS("height", "26px");
  const groupList = palette.getByRole("list", { name: "分组颜色", exact: true });
  const [paletteBox, groupListBox] = await Promise.all([palette.boundingBox(), groupList.boundingBox()]);
  expect(Math.abs(groupListBox!.x - paletteBox!.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(groupListBox!.x + groupListBox!.width - paletteBox!.x - paletteBox!.width))
    .toBeLessThanOrEqual(2);
  await cortexColor.fill("#cc0099");
  await expect(cortexColor).toHaveValue("#cc0099");
  await expect(editColors.locator(".alignment-color-group-preview > span").first())
    .toHaveCSS("background-color", "rgb(204, 0, 153)");
  await waitForPaintChange(initialGroups);
  const customGroups = await readPreviewFrame(pointCanvas);
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();

  await page.getByRole("combobox", { name: "点位着色字段", exact: true }).click();
  await page.getByRole("option", { name: "signal", exact: true }).click();
  await waitForPaintChange(customGroups);
  await editColors.click();
  const low = palette.getByLabel("低值颜色", { exact: true });
  const lowerRange = palette.getByRole("slider", { name: "配色范围下限", exact: true });
  const upperRange = palette.getByRole("slider", { name: "配色范围上限", exact: true });
  await expect(lowerRange).toHaveAttribute("aria-valuetext", "1");
  await expect(upperRange).toHaveAttribute("aria-valuetext", "5");
  const initialRamp = await readPreviewFrame(pointCanvas);
  const originalLow = await low.inputValue();
  await low.fill("#fb7b28");
  await expect(low).toHaveValue("#fb7b28");
  await waitForPaintChange(initialRamp);
  await lowerRange.press("ArrowRight");
  await expect(lowerRange).toHaveAttribute("aria-valuenow", "1");
  await expect(lowerRange).toHaveAttribute("aria-valuetext", "1.04");
  await palette.getByRole("button", { name: "恢复默认配色", exact: true }).click();
  await expect(low).toHaveValue(originalLow);
  await expect(lowerRange).toHaveAttribute("aria-valuenow", "0");
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();

  const x = page.getByRole("spinbutton", { name: "X / px" });
  await x.fill("17");
  await x.press("Enter");
  const save = page.getByRole("button", { name: "保存 h5ad", exact: true });
  await save.click();
  await expect(save).toBeEnabled();
  await expect(page.getByRole("button", { name: "打开细胞探索" })).toHaveCount(0);
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: "已保存对齐后的 h5ad" })).toBeVisible();
  await expect(page).toHaveURL(/#\/alignment$/);
  await page.getByRole("button", { name: "打开细胞探索", exact: true }).click();
  await expect(page).toHaveURL(/#\/explore$/);
  await expect(page.getByText("aligned.h5ad", { exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "投影类型" })).toHaveText("spatial");
  await expect(page.getByLabel("空间坐标散点图")).toBeVisible();
  const calls = await page.evaluate(() => (window as unknown as { saveHandoffCalls: { command: string; args: Record<string, unknown> }[] }).saveHandoffCalls);
  expect(calls.filter(call => call.command === "save_aligned_h5ad")).toEqual([
    { command: "save_aligned_h5ad", args: { id: 1, transform: { tx: 17, ty: 0, rotation: 0, scale: 1 } } },
    { command: "save_aligned_h5ad", args: { id: 1, transform: { tx: 17, ty: 0, rotation: 0, scale: 1 } } },
  ]);
  expect(calls).toContainEqual({ command: "open_h5ad", args: { path: "aligned.h5ad", requireSpatial: false } });
  expect(calls).toContainEqual({ command: "read_numeric_observation", args: { id: 1, key: "signal" } });
  expect(calls).toContainEqual({ command: "read_projection", args: { id: 2, key: "spatial", group: "" } });
});
test("home, real WebGL point picking, gene colors, and spatial transform export",async({page})=>{
  const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
  page.on("console",m=>{if(m.type()==="warning"&&m.text().includes("Returning white instead"))errors.push(m.text())});
  await page.goto("/");await expect(page.getByRole("link",{name:"启动细胞探索",exact:true})).toBeVisible();
  await page.screenshot({path:test.info().outputPath("home.png")});
  await page.getByRole("link",{name:"启动细胞探索",exact:true}).click();
  await page.getByRole("button",{name:"探索演示数据",exact:true}).click();
  const projectionChoice = page.getByRole("combobox", {name:"投影类型"});
  await expect(projectionChoice).toHaveText("spatial");
  await projectionChoice.click();
  await page.getByRole("option", { name: "UMAP", exact: true }).click();
  await expect(page.locator(".plot-header")).toContainText("100,000 个细胞");
  await expect(page.getByText(/正在准备.*点位/)).toBeHidden({timeout:40_000});
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "图表数据概览" })).toHaveCount(0);
  const canvas=page.getByLabel("细胞降维散点图"),box=(await canvas.boundingBox())!;
  // Sweep a fixed grid through actual points; do not call hover() programmatically.
  let picked=false;
  for(let y=.25;y<.75&&!picked;y+=.08)for(let x=.2;x<.8&&!picked;x+=.07){
    await page.mouse.move(box.x+box.width*x,box.y+box.height*y);await page.waitForTimeout(30);
    picked=await page.getByTestId("point-tooltip").isVisible();
  }
  expect(picked).toBe(true);await expect(page.getByTestId("point-tooltip")).toContainText("DEMO-");
  await page.screenshot({path:test.info().outputPath("explore.png")});
  await page.getByRole("checkbox",{name:"显示 CD4 T cells"}).click();
  await expect(page.getByRole("checkbox",{name:"显示 CD4 T cells"})).not.toBeChecked();
  await page.getByRole("tab", { name: "基因", exact: true }).click();
  await page.getByRole("combobox", { name: "搜索基因", exact: true }).fill("CD3D");
  await page.getByRole("option", { name: "CD3D", exact: true }).click();
  await expect(page.getByText("Untitled · Mean", { exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "基因集成员", exact: true }).getByText("CD3D", { exact: true })).toBeVisible();
  await expect(page.getByText(/正在准备.*点位/)).toBeHidden();
  await page.getByRole("link",{name:"ppBrowser 首页",exact:true}).click();
  await page.getByRole("link",{name:"启动空间对齐",exact:true}).click();
  await expect(page.getByText("给空间点位一个参照")).toBeVisible();
  const image=await page.evaluate(()=>{
    const c=document.createElement("canvas");c.width=1000;c.height=800;const ctx=c.getContext("2d")!;
    ctx.fillStyle="#f5e9ef";ctx.fillRect(0,0,1000,800);ctx.fillStyle="#cbb4c8";
    for(let i=0;i<80;i++){ctx.beginPath();ctx.arc(140+i%10*76,130+Math.floor(i/10)*72,16,0,Math.PI*2);ctx.fill();}
    ctx.fillStyle="#78586d";ctx.font="24px sans-serif";ctx.fillText("SYNTHETIC REFERENCE · 1000 × 800 px",90,70);
    return c.toDataURL("image/png").split(",")[1];
  });
  await page.getByTestId("tissue-file").setInputFiles({name:"synthetic-reference.png",mimeType:"image/png",buffer:Buffer.from(image,"base64")});
  await expect(page.getByText(/正在准备.*点位/)).toBeHidden({timeout:40_000});
  await expect(page.getByRole("img",{name:"组织切片参考图"})).toBeVisible();
  const alignmentPlot = page.getByTestId("scatter-plot");
  await expect(alignmentPlot.locator(".plot-note,.plot-axes")).toHaveCount(0);
  const markerSize = page.getByRole("spinbutton", { name: "点径 / px" });
  await expect(markerSize).toHaveValue("6");
  await markerSize.fill("0");
  await markerSize.press("Enter");
  await expect(alignmentPlot.locator("canvas")).toHaveCSS("opacity", "0");
  await expect(page.getByRole("img", { name: "组织切片参考图" })).toBeVisible();
  await markerSize.fill("8");
  await markerSize.press("Enter");
  await expect(alignmentPlot.locator("canvas")).toHaveCSS("opacity", "1");
  await expect(alignmentPlot.locator("canvas")).toHaveCSS("transform", "none");

  const alignmentArea = page.getByRole("region", { name: "叠加画布", exact: true });
  const alignmentControls = alignmentArea.getByRole("group", { name: "画布操作", exact: true });
  const alignmentMode = alignmentArea.getByRole("group", { name: "空间对齐模式" });
  const alignmentZoom = alignmentArea.getByRole("group", { name: "视图缩放", exact: true });
  const dragMode = alignmentMode.getByRole("button", { name: "拖动点位", exact: true });
  const browseMode = alignmentMode.getByRole("button", { name: "浏览画布", exact: true });
  const viewZoom = alignmentZoom.getByRole("textbox", { name: "视图缩放倍率", exact: true });
  const zoomOut = alignmentZoom.getByRole("button", { name: "缩小视图", exact: true });
  const zoomIn = alignmentZoom.getByRole("button", { name: "放大视图", exact: true });
  const reset = alignmentZoom.getByRole("button", { name: "重置", exact: true });
  const inspector = page.getByRole("complementary", { name: "对齐参数" });
  await expect(alignmentArea.getByRole("heading", { name: "叠加画布", exact: true })).toHaveCount(0);
  await expect(alignmentArea.getByRole("toolbar", { name: "绘图操作" })).toHaveCount(0);
  await expect(alignmentArea.getByRole("button", { name: /^(适配图片|撤销对齐|重置对齐|适应画布)$/ })).toHaveCount(0);
  await expect(alignmentArea.getByRole("button")).toHaveCount(5);
  await expect(dragMode).toBeVisible();
  await expect(browseMode).toBeVisible();
  await expect(zoomOut).toBeEnabled();
  await expect(zoomIn).toBeEnabled();
  await expect(viewZoom).toHaveValue("100%");
  await expect(reset).toBeVisible();
  await expect(alignmentZoom.locator('button[aria-label="放大视图"] + button')).toHaveAccessibleName("重置");
  const glassCard = alignmentArea.locator(".alignment-tools.glass-surface");
  await expect(glassCard).toHaveCount(1);
  await expect(glassCard).toBeVisible();
  await expect(alignmentControls).toHaveCSS("position", "absolute");
  const expectGlassBackdrop = async () => {
    const glass = await glassCard.evaluate((element) => {
      const style = getComputedStyle(element);
      const supportsBlur = CSS.supports("backdrop-filter", "blur(1px)") ||
        CSS.supports("-webkit-backdrop-filter", "blur(1px)");
      const prefersSolid = matchMedia(
        "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
      ).matches;
      return {
        expectsBlur: supportsBlur && !prefersSolid,
        filter: style.backdropFilter || style.getPropertyValue("-webkit-backdrop-filter"),
      };
    });
    if (glass.expectsBlur) expect(glass.filter).toContain("blur(");
  };
  await expectGlassBackdrop();
  await expect(inspector.getByRole("slider", { name: "视图缩放", exact: true })).toHaveCount(0);
  await expect(inspector.getByRole("group", { name: "视图缩放", exact: true })).toHaveCount(0);
  const [headerBox, canvasBox, panelBox] = await Promise.all([
    page.locator(".alignment-header").boundingBox(),
    alignmentArea.boundingBox(),
    inspector.boundingBox(),
  ]);
  expect(canvasBox!.y).toBeCloseTo(headerBox!.y + headerBox!.height, 1);
  expect(panelBox!.y).toBeCloseTo(canvasBox!.y, 1);
  expect(panelBox!.x).toBeCloseTo(canvasBox!.x + canvasBox!.width, 1);
  const expectFlushWorkspace = async () => {
    const [workspaceBox, pointBox, inspectorBox, stageBorder, inspectorBorder] = await Promise.all([
      page.locator(".alignment-workspace").boundingBox(),
      alignmentPlot.boundingBox(),
      inspector.boundingBox(),
      alignmentArea.evaluate((area) => parseFloat(getComputedStyle(area).borderRightWidth)),
      inspector.evaluate((panel) => parseFloat(getComputedStyle(panel).borderLeftWidth)),
    ]);
    const workspaceBottom = workspaceBox!.y + workspaceBox!.height;
    expect(pointBox!.x).toBeCloseTo(workspaceBox!.x, 0);
    expect(inspectorBox!.x + inspectorBox!.width).toBeCloseTo(workspaceBox!.x + workspaceBox!.width, 0);
    expect(pointBox!.y + pointBox!.height).toBeCloseTo(workspaceBottom, 0);
    expect(inspectorBox!.y + inspectorBox!.height).toBeCloseTo(workspaceBottom, 0);
    expect(pointBox!.x + pointBox!.width).toBeCloseTo(inspectorBox!.x - stageBorder, 0);
    expect(stageBorder + inspectorBorder).toBe(1);
  };
  await expectFlushWorkspace();
  const expectFloatingControls = async () => {
    const [card, stage, dragButton, browseButton, mode, zoom, minus, readout, plus, resetButton] = await Promise.all(
      [alignmentControls, alignmentPlot, dragMode, browseMode, alignmentMode, alignmentZoom, zoomOut, viewZoom, zoomIn, reset]
        .map(async (locator) => (await locator.boundingBox())!),
    );
    expect(card.x).toBeGreaterThanOrEqual(stage.x);
    expect(card.y).toBeGreaterThanOrEqual(stage.y);
    expect(card.x - stage.x).toBeLessThan(card.height);
    expect(card.y - stage.y).toBeLessThan(card.height);
    expect(card.x + card.width).toBeLessThanOrEqual(stage.x + stage.width);
    expect(browseButton.x).toBeGreaterThanOrEqual(dragButton.x + dragButton.width);
    expect(zoom.x).toBeGreaterThanOrEqual(mode.x + mode.width);
    expect(readout.x).toBeGreaterThanOrEqual(minus.x + minus.width);
    expect(plus.x).toBeGreaterThanOrEqual(readout.x + readout.width);
    expect(resetButton.x).toBeGreaterThanOrEqual(plus.x + plus.width);
    const rowCenter = mode.y + mode.height / 2;
    for (const box of [dragButton, browseButton, zoom, minus, readout, plus, resetButton]) {
      expect(box.y + box.height / 2).toBeCloseTo(rowCenter, 0);
    }
  };
  await expectFloatingControls();
  const editMonitor = await alignmentArea.evaluateHandle((area) => {
    const points = area.querySelector<HTMLCanvasElement>("canvas.scatter-canvas")!;
    const plot = points.parentElement!;
    const sample = document.createElement("canvas");
    sample.width = 120;
    sample.height = 96;
    const context = sample.getContext("2d", { willReadFrequently: true })!;
    const flashes = new Set<string>();
    let frame = 0;
    let frames = 0;
    let releaseCenter: { x: number; y: number } | null = null;
    let releaseExcursion = 0;
    let settledFrames = 0;
    const readPoints = () => {
      context.clearRect(0, 0, sample.width, sample.height);
      context.drawImage(points, 0, 0, sample.width, sample.height);
      return context.getImageData(0, 0, sample.width, sample.height).data;
    };
    const previewOffset = () => {
      const canvas = points.getBoundingClientRect();
      const viewport = plot.getBoundingClientRect();
      return { x: canvas.left - viewport.left, y: canvas.top - viewport.top };
    };
    const visibleCenter = (pixels: Uint8ClampedArray, offset: { x: number; y: number }) => {
      const width = points.clientWidth;
      const height = points.clientHeight;
      let weight = 0, x = 0, y = 0;
      for (let index = 0; index < sample.width * sample.height; index++) {
        const alpha = pixels[index * 4 + 3];
        if (!alpha) continue;
        const point = {
          x: (index % sample.width + .5) * width / sample.width + offset.x,
          y: (Math.floor(index / sample.width) + .5) * height / sample.height + offset.y,
        };
        if (point.x < 0 || point.x > width || point.y < 0 || point.y > height) continue;
        x += point.x * alpha;
        y += point.y * alpha;
        weight += alpha;
      }
      return weight ? { x: x / weight, y: y / weight } : null;
    };
    const checkFrame = () => {
      frames++;
      const style = getComputedStyle(points);
      if (!points.isConnected || !points.width || !points.height || style.opacity === "0") {
        flashes.add("point canvas disappeared");
      } else {
        const pixels = readPoints();
        if (!pixels.some((value, index) => index % 4 === 3 && value > 0)) {
          flashes.add("point canvas painted a blank frame");
        }
        if (releaseCenter) {
          const offset = previewOffset();
          const current = visibleCenter(pixels, offset);
          if (current) {
            releaseExcursion = Math.max(releaseExcursion, Math.hypot(current.x - releaseCenter.x, current.y - releaseCenter.y));
            if (Math.hypot(offset.x, offset.y) < 1) settledFrames++;
          }
        }
      }
      frame = requestAnimationFrame(checkFrame);
    };
    const checkMutations = (records: MutationRecord[]) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof Element && (node.matches(".plot-loading") || node.querySelector(".plot-loading"))) {
            flashes.add("loading overlay appeared");
          }
        }
      }
    };
    const observer = new MutationObserver(checkMutations);
    observer.observe(area, { childList: true, subtree: true });
    frame = requestAnimationFrame(checkFrame);
    return {
      pinRelease() {
        releaseCenter = visibleCenter(readPoints(), previewOffset());
        return releaseCenter !== null;
      },
      finishRelease() {
        releaseCenter = null;
        return { releaseExcursion, settledFrames };
      },
      stop() {
        checkMutations(observer.takeRecords());
        observer.disconnect();
        cancelAnimationFrame(frame);
        return { frames, flashes: [...flashes] };
      },
    };
  });

  const spatial = page.getByTestId("scatter-plot");
  const pointCanvas = spatial.locator("canvas");
  const xPosition = page.getByRole("spinbutton", { name: "X / px" });
  const yPosition = page.getByRole("spinbutton", { name: "Y / px" });
  const rotation = page.getByRole("spinbutton", { name: "顺时针 / °" });
  const before = await xPosition.inputValue();
  const bounds = (await spatial.boundingBox())!;
  const centerX = bounds.x + bounds.width * .5;
  const centerY = bounds.y + bounds.height * .5;
  const drag = { x: 50, y: 20 };
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX + drag.x, centerY + drag.y, { steps: 10 });
  await expect.poll(() => pointCanvas.evaluate((point, delta) => {
    const css = getComputedStyle(point).transform;
    const transform = new DOMMatrixReadOnly(css === "none" ? undefined : css);
    return Math.hypot(transform.m41 - delta.x, transform.m42 - delta.y);
  }, drag)).toBeLessThan(2);
  expect(await editMonitor.evaluate((monitor) => monitor.pinRelease())).toBe(true);
  await page.mouse.up();
  await expect(xPosition).not.toHaveValue(before);
  await expect(pointCanvas).toHaveCSS("transform", "none");
  const release = await editMonitor.evaluate(async (monitor) => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return monitor.finishRelease();
  });
  expect(release.settledFrames).toBeGreaterThan(0);
  // Downsampling shifts the estimated center slightly. A full second drag displacement must still fail.
  expect(release.releaseExcursion, `drag release keeps the painted points at the last previewed position: ${JSON.stringify(release)}`)
    .toBeLessThan(Math.hypot(drag.x, drag.y) / 2);
  await rotation.fill("30");
  await rotation.press("Enter");
  const mirror = page.getByRole("button", { name: "水平翻转", exact: true });
  await mirror.click();
  await expect(mirror).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(/正在准备.*点位/)).toBeHidden();

  const pointScale = page.getByRole("spinbutton", { name: "比例", exact: true });
  const viewport = (await spatial.boundingBox())!;
  const initialScale = await pointScale.inputValue();
  await page.mouse.move(viewport.x + viewport.width * .5, viewport.y + viewport.height * .5);
  await page.mouse.wheel(0, -120);
  await expect(pointScale).not.toHaveValue(initialScale);
  await expect(viewZoom).toHaveValue("100%");
  const alignedScale = await pointScale.inputValue();
  await expect(pointCanvas).toHaveCSS("transform", "none");
  const [alignedX, alignedY] = await Promise.all([xPosition.inputValue(), yPosition.inputValue()]);
  const tissue = page.getByRole("img", { name: "组织切片参考图" });
  const fittedTissue = (await tissue.boundingBox())!;
  expect(fittedTissue.height).toBeLessThanOrEqual(viewport.height * .88);
  expect(Math.abs(fittedTissue.y + fittedTissue.height / 2 - (viewport.y + viewport.height / 2)))
    .toBeLessThanOrEqual(1);
  await zoomIn.click();
  await expect(viewZoom).toHaveValue("125%");
  await expect.poll(async () => {
    const zoomedTissue = await tissue.boundingBox();
    return !!zoomedTissue && zoomedTissue.width > fittedTissue.width && zoomedTissue.height > fittedTissue.height;
  }).toBe(true);
  await zoomOut.click();
  await expect(viewZoom).toHaveValue("100%");
  await expect(pointScale).toHaveValue(alignedScale);
  await expect(xPosition).toHaveValue(alignedX);
  await expect(yPosition).toHaveValue(alignedY);
  await expect(rotation).toHaveValue("30");
  await expect(mirror).toHaveAttribute("aria-pressed", "true");
  await browseMode.click();
  await page.mouse.move(viewport.x + viewport.width * .5, viewport.y + viewport.height * .5);
  await page.mouse.wheel(0, -120);
  await expect(viewZoom).not.toHaveValue("100%");
  await expect(pointScale).toHaveValue(alignedScale);
  const zoomed = await viewZoom.inputValue();
  const color = page.getByRole("combobox", { name: "点位着色字段" });
  await color.click();
  await page.getByRole("option", { name: "统一颜色", exact: true }).click();
  await expect(color).toHaveText("统一颜色");
  await expect(page.getByText(/正在准备.*点位/)).toBeHidden();
  await expect(viewZoom).toHaveValue(zoomed);
  await color.click();
  await page.getByRole("option", { name: "细胞类型", exact: true }).click();
  await expect(page.getByText(/正在准备.*点位/)).toBeHidden();
  await expect(page.getByRole("button",{name:"保存 h5ad",exact:true})).toBeDisabled();
  const download=page.waitForEvent("download");
  await page.getByRole("button",{name:"更多对齐操作",exact:true}).click();
  await page.getByRole("menuitem",{name:"导出对齐参数"}).click();
  const d=await download,stream=(await d.createReadStream())!;let json="";for await(const chunk of stream)json+=chunk.toString();
  const exported=JSON.parse(json);expect(exported.transform.rotation).toBe(30);expect(exported.transform.flipX).toBe(true);expect(exported.matrix).toHaveLength(3);expect(exported.referenceImage.width).toBe(1000);
  expect(exported.matrix[0][0] * exported.matrix[1][1] - exported.matrix[0][1] * exported.matrix[1][0]).toBeLessThan(0);

  await expect(viewZoom).toHaveValue(zoomed);
  await reset.click();
  await expect(viewZoom).toHaveValue("100%");
  await expect(xPosition).toHaveValue("0");
  await expect(yPosition).toHaveValue("0");
  await expect(rotation).toHaveValue("0");
  await expect(pointScale).toHaveValue("1");
  await expect(mirror).toHaveAttribute("aria-pressed", "false");
  await expect(pointCanvas).toHaveCSS("transform", "none");
  const redraw = await editMonitor.evaluate(async (monitor) => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return monitor.stop();
  });
  await editMonitor.dispose();
  expect(redraw.frames).toBeGreaterThan(0);
  expect(redraw.flashes, "alignment edits keep the existing plot painted").toEqual([]);

  await page.screenshot({path:test.info().outputPath("alignment.png")});
  await page.setViewportSize({width:1080,height:760});await expect(page.getByRole("button",{name:"更多对齐操作"})).toBeInViewport();
  await expect(alignmentMode).toBeInViewport();
  await expect(alignmentZoom).toBeInViewport();
  await expect(reset).toBeInViewport();
  await expectFlushWorkspace();
  await expectFloatingControls();
  const exportButtonBox = (await page.getByRole("button",{name:"更多对齐操作"}).boundingBox())!;
  const spatialTop = (await spatial.boundingBox())!.y;
  expect(exportButtonBox.y + exportButtonBox.height).toBeLessThan(spatialTop);
  await page.screenshot({path:test.info().outputPath("alignment-1080.png")});
  await rotation.fill("30");
  await rotation.press("Enter");
  await mirror.click();
  await expect(mirror).toHaveAttribute("aria-pressed", "true");
  const html = page.locator("html");
  const alignmentStage = alignmentArea.locator(".alignment-canvas");
  const toNight = page.getByRole("button", { name: "切换到黑夜模式", exact: true });
  const toDay = page.getByRole("button", { name: "切换到白天模式", exact: true });
  await expect(html).toHaveAttribute("data-theme", "light");
  const daytimeCanvas = await alignmentStage.evaluate(stage => getComputedStyle(stage).backgroundColor);
  await toNight.click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(alignmentStage).not.toHaveCSS("background-color", daytimeCanvas);
  const nighttimeCanvas = await alignmentStage.evaluate(stage => getComputedStyle(stage).backgroundColor);
  await expectGlassBackdrop();
  await expect(toDay).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("alignment-dark-1080.png") });
  await page.getByRole("link", {name:"ppBrowser 首页", exact:true}).click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.getByRole("link", {name:"启动细胞探索", exact:true}).click();
  await expect(page).toHaveURL(/#\/explore$/);
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.goBack();
  await page.goBack();
  await expect(page.getByRole("img", {name:"组织切片参考图"})).toBeVisible();
  await expect(page.getByRole("spinbutton", {name:"顺时针 / °"})).toHaveValue("30");
  await expect(page.getByRole("button", { name: "水平翻转", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(html).toHaveAttribute("data-theme", "dark");
  await expect(alignmentStage).toHaveCSS("background-color", nighttimeCanvas);
  await toDay.click();
  await expect(html).toHaveAttribute("data-theme", "light");
  await expect(alignmentStage).toHaveCSS("background-color", daytimeCanvas);
  await expect(toNight).toBeVisible();
  await page.getByRole("link", {name:"ppBrowser 首页", exact:true}).click();
  await expect(html).toHaveAttribute("data-theme", "light");
  expect(errors).toEqual([]);
});

test("one million points retain picking, zoom, pan and selection",async({page})=>{
  const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(dataset => {
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        async invoke(command: string) {
          if (command === "open_h5ad") return dataset;
          if (command === "example_cached" || command === "visium_example_cached") return false;
          throw new Error(`Unexpected desktop command: ${command}`);
        },
      },
    });
  }, demoDataset(1_000_000));
  await page.goto("/");
  await page.getByRole("link",{name:"启动细胞探索",exact:true}).click();
  const projectionChoice = page.getByRole("combobox", { name: "投影类型" });
  await expect(projectionChoice).toHaveText("spatial");
  await projectionChoice.click();
  await page.getByRole("option", { name: "UMAP", exact: true }).click();
  await expect(page.locator(".plot-header")).toContainText("1,000,000 个细胞");
  await expect(page.getByRole("combobox",{name:"演示规模"})).toHaveCount(0);
  await expect(page.getByText(/正在准备.*点位/)).toBeHidden({timeout:40_000});
  const canvas=page.getByLabel("细胞降维散点图"),box=(await canvas.boundingBox())!;
  const toolbar = page.getByRole("toolbar", {name:"绘图操作"});
  const toolbarBox = (await toolbar.boundingBox())!;
  expect(toolbarBox.y + toolbarBox.height).toBeLessThan(box.y);
  const pan = toolbar.getByRole("button", {name:"平移画布"});
  const lasso = toolbar.getByRole("button", {name:"Lasso", exact:true});
  const clear = toolbar.getByRole("button", {name:"清除选择"});
  await expect(pan).toHaveAttribute("aria-pressed", "true");
  await expect(clear).toBeDisabled();
  await pan.focus();
  await pan.press("ArrowRight");
  await expect(lasso).toBeFocused();
  let picked=false;
  for(let y=.2;y<.8&&!picked;y+=.1)for(let x=.2;x<.8&&!picked;x+=.08){
    await page.mouse.move(box.x+box.width*x,box.y+box.height*y);await page.waitForTimeout(25);
    picked=await page.getByTestId("point-tooltip").isVisible();
  }
  expect(picked).toBe(true);await expect(page.getByTestId("point-tooltip")).toContainText("DEMO-");
  await expect(canvas).toHaveAttribute("data-x-domain", /^\[/);
  await expect(page.locator(".plot-axes .x-tick, .plot-axes .y-tick")).toHaveCount(0);
  const getXDomain = () => canvas.getAttribute("data-x-domain");
  const beforeZoom = await getXDomain();
  await page.getByRole("button", { name: "放大", exact: true }).click();
  await expect.poll(getXDomain).not.toBe(beforeZoom);
  const zoomed = await getXDomain();
  await page.getByRole("button",{name:"缩小",exact:true}).click();
  await expect.poll(getXDomain).not.toBe(zoomed);
  const beforeWheel=await getXDomain();await page.mouse.move(box.x+box.width*.6,box.y+box.height*.4);await page.mouse.wheel(0,-300);
  await expect.poll(getXDomain).not.toBe(beforeWheel);
  const beforePan=await getXDomain();await page.mouse.move(box.x+box.width*.6,box.y+box.height*.4);await page.mouse.down();await page.mouse.move(box.x+box.width*.6+100,box.y+box.height*.4+50,{steps:10});await page.mouse.up();await expect.poll(getXDomain).not.toBe(beforePan);
  await page.getByRole("button",{name:"适应画布",exact:true}).click();
  await lasso.click();
  await expect(lasso).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(box.x+box.width*.1,box.y+box.height*.1);await page.mouse.down();
  for(const [x,y] of [[.9,.1],[.9,.8],[.1,.8],[.1,.1]])await page.mouse.move(box.x+box.width*x,box.y+box.height*y,{steps:8});
  await page.mouse.up();await expect(page.getByText(/个细胞已选$/)).toBeVisible();
  const annotation = page.getByRole("dialog", { name: "分类标注", exact: true });
  await annotation.getByRole("button", { name: "关闭分类面板", exact: true }).click();
  await clear.click();
  await expect(clear).toBeDisabled();
  await page.screenshot({path:test.info().outputPath("million-points.png")});
  expect(errors).toEqual([]);
});
