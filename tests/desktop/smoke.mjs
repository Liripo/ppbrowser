// Start the desktop app with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223.
// cargo run -p ppbrowser-data --example make_fixture -- .tools/test-data.h5ad
// node tests/desktop/smoke.mjs .tools/test-data.h5ad
import { chromium } from '@playwright/test';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const path=resolve(process.argv[2]||'.tools/test-data.h5ad');
const hash=async()=>createHash('sha256').update(await readFile(path)).digest('hex');
const before=await hash(),browser=await chromium.connectOverCDP(process.env.CDP_URL||'http://127.0.0.1:9223');
try {
  const page=browser.contexts()[0].pages().find(p=>p.url().includes('1420')||p.url().includes('tauri.localhost'));
  assert(page,'No ppbrowser webview found');
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const result=await page.evaluate(async(path)=>{
    const invoke=window.__TAURI_INTERNALS__.invoke;
    const ds=await invoke('open_h5ad',{path});
    const packet=await invoke('read_projection',{id:ds.id,key:'X_umap',group:'leiden'});
    const head=new DataView(packet),size=head.getUint32(8,true),n=head.getUint32(12,true);
    const meta=JSON.parse(new TextDecoder().decode(new Uint8Array(packet,16,size)));
    const expression=Array.from(new Float32Array(await invoke('read_expression',{id:ds.id,gene:'MS4A1'})));
    const barcode=await invoke('cell_name',{id:ds.id,row:1});
    await invoke('close_dataset',{id:ds.id});
    let closed=false;try{await invoke('cell_name',{id:ds.id,row:1})}catch{closed=true}
    return {ds,n,meta,expression,barcode,closed,isBinary:packet instanceof ArrayBuffer};
  },path);
  assert.equal(result.ds.cells,4);assert.equal(result.ds.genes,3);assert.equal(result.n,3);
  assert.equal(result.isBinary,true);assert.equal(result.meta.invalid,1);
  assert.deepEqual(result.expression,[0,3,5,0]);assert.equal(result.barcode,'CELL-B');assert(result.closed);
  const oldRecent=await page.evaluate(()=>localStorage.getItem('ppbrowser:recent'));
  try {
    await page.evaluate(({path,name,cells})=>localStorage.setItem('ppbrowser:recent',JSON.stringify([{path,name,cells,opened:new Date().toISOString()}])),
      {path:result.ds.path,name:result.ds.name,cells:result.ds.cells});
    const home=new URL(page.url());home.hash='/';
    await page.goto(home.href);await page.reload();
    const recentFixture=page.getByRole('button',{name:`${result.ds.name}，4 个细胞`,exact:true});
    await recentFixture.press('Enter');
    await page.getByRole('menuitem',{name:'细胞探索',exact:true}).click();
    const projectionChoice=page.getByRole('combobox',{name:'投影类型',exact:true});
    await projectionChoice.filter({hasText:/^spatial$/}).waitFor();
    await projectionChoice.click();
    await page.getByRole('option',{name:'UMAP',exact:true}).click();
    await page.getByText(/正在准备.*点位/).waitFor({state:'hidden',timeout:30_000});
    await page.getByText('1 个无效点已跳过',{exact:true}).waitFor();
    const canvas=page.locator('canvas[data-x-domain][data-y-domain][data-x-range][data-y-range]').and(page.getByLabel('细胞降维散点图',{exact:true}));
    await canvas.waitFor();
    await page.getByText(/正在准备.*点位/).waitFor({state:'hidden',timeout:30_000});
    assert.equal(await page.getByRole('alert').count(),0);
    const point=await canvas.evaluate(element=>{
      const scale=(axis,value)=>{
        const [start,end]=JSON.parse(element.getAttribute(`data-${axis}-domain`));
        const [first,last]=JSON.parse(element.getAttribute(`data-${axis}-range`));
        return first+(value-start)*(last-first)/(end-start);
      };
      const rect=element.getBoundingClientRect();
      return {x:rect.x+scale('x',-2),y:rect.y+scale('y',-1)};
    });
    await page.mouse.move(point.x,point.y);await page.getByTestId('point-tooltip').getByText('CELL-A',{exact:true}).waitFor();
    await page.screenshot({path:'test-results/desktop/desktop-h5ad.png'});
    await page.getByRole('tab',{name:'基因',exact:true}).click();
    const gene=page.getByRole('combobox',{name:'搜索基因',exact:true});
    await gene.fill('MS4A1');
    await gene.press('Enter');
    await page.getByText('Untitled · Mean',{exact:true}).waitFor();
    await page.getByRole('list',{name:'基因集成员',exact:true}).getByText('MS4A1',{exact:true}).waitFor();
    await page.getByRole('link',{name:'ppBrowser 首页',exact:true}).click();
    await recentFixture.press('Enter');
    await page.getByRole('menuitem',{name:'空间对齐',exact:true}).click();
    await page.getByText('spatial 已就绪 · 4 个点位',{exact:true}).waitFor();
    await page.getByRole('button',{name:'更多对齐操作',exact:true}).click();
    await page.getByRole('menuitem',{name:'关闭当前数据集',exact:true}).click();
    await page.waitForURL(/#\/$/);
  } finally {
    await page.evaluate(value=>value===null?localStorage.removeItem('ppbrowser:recent'):localStorage.setItem('ppbrowser:recent',value),oldRecent);
    await page.reload();
  }
  assert.deepEqual(errors,[]);assert.equal(await hash(),before);
  console.log('Desktop smoke passed: real h5ad → binary IPC → WebGL + barcode Hover; dense expression; spatial; close; file unchanged.');
} finally {await browser.close()}
