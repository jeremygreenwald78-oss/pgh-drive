// Screenshot fixed viewpoints via share links. Usage: node tests/views.test.mjs world outdir name=#@lat,lon,hd ...
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
const [world, out, ...views] = process.argv.slice(2);
const srv = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 2500));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
let errs = 0;
for (const v of views) {
  const [name, hash] = v.split('=');
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  page.on('pageerror', (e) => { errs++; console.log('pageerror', e.message); });
  await page.goto(`http://localhost:4173/?world=${world}&autostart${hash}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__pgh && window.__pgh.ready', { timeout: 120000 });
  await page.keyboard.press('KeyH');
  await new Promise((r) => setTimeout(r, 3500));
  await page.screenshot({ path: `${out}/view_${name}.jpg`, quality: 80 });
  console.log(name, await page.$eval('#street', (e) => e.textContent), await page.$eval('#speed', (e) => e.textContent) + ' mph');
  await page.close();
}
await browser.close(); srv.kill();
console.log(errs ? `ERRORS ${errs}` : 'no page errors');
