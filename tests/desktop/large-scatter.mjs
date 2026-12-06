import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
const browser=await chromium.connectOverCDP(process.env.CDP_URL||'http://127.0.0.1:9224');
try {
  const page=browser.contexts()[0].pages().find(p=>p.url().includes('tauri.localhost'));
  assert(page,'Start the release app with a WebView2 CDP port first.');
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  await page.getByRole('tab',{name:'演示数据',exact:true}).click();
  await page.getByRole('button',{name:/PBMC 合成演示.*1,000,000/}).click();
  await expect(page).toHaveURL(/#\/explore$/);
  await expect(page.getByLabel('细胞降维散点图')).toBeVisible();
  await expect(page.getByText(/正在准备.*点位/)).toBeHidden({timeout:60_000});
  const box=await page.getByLabel('细胞降维散点图').boundingBox();assert(box);
  let picked=false;
  for(let y=.2;y<.8&&!picked;y+=.1)for(let x=.2;x<.8&&!picked;x+=.08){
    await page.mouse.move(box.x+box.width*x,box.y+box.height*y);await page.waitForTimeout(30);
    picked=await page.getByTestId('point-tooltip').isVisible();
  }
  assert(picked,'Native release point picking failed');
  await expect(page.getByTestId('point-tooltip')).toContainText('DEMO-');
  const axes=page.locator('.plot-axes'),before=await axes.innerText();
  await page.getByRole('button',{name:'放大',exact:true}).click();await expect(axes).not.toHaveText(before);
  await page.getByRole('link',{name:'空间对齐',exact:true}).click();await expect(page).toHaveURL(/#\/alignment$/);
  await expect(page.getByText('spatial 已就绪 · 1,000,000 个点位',{exact:true})).toBeVisible();
  await page.goBack();await expect(page).toHaveURL(/#\/explore$/);
  await page.getByRole('button',{name:'文件操作',exact:true}).click();
  await page.getByRole('menuitem',{name:'关闭当前数据集',exact:true}).click();
  await expect(page).toHaveURL(/#\/$/);assert.deepEqual(errors,[]);
  console.log('Production WebView2 passed: one million points, Worker spatial index, Hover, zoom, spatial route and history; no JS/CSP errors.');
} finally {await browser.close()}
