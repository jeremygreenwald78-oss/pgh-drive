// Headless render + drive test. Usage: node tests/render.test.mjs [world] [outdir]
import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
const world = process.argv[2] || 'synthetic', out = process.argv[3] || 'tests/shots';
const srv = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 2500));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--window-size=1280,720'] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || m.text().startsWith('[pgh]')) console.log('console:', m.text()); if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => { console.log('pageerror:', e.message); errors.push(e.message); });
const t0 = Date.now();
await page.goto(`http://localhost:4173/?world=${world}&autostart`, { waitUntil: 'load' });
await page.waitForFunction('window.__pgh && window.__pgh.ready', { timeout: 120000 });
console.log('ready after', (Date.now() - t0) / 1000, 's (swiftshader, no GPU)');
await new Promise((r) => setTimeout(r, 1500));
await page.screenshot({ path: `${out}/0_spawn.jpg`, quality: 80 });
await page.keyboard.down('KeyW');
for (let i = 1; i <= 3; i++) {
  await new Promise((r) => setTimeout(r, 6000));
  await page.screenshot({ path: `${out}/${i}_drive.jpg`, quality: 80 });
  console.log('hud:', await page.$eval('#speed', (e) => e.textContent), 'mph,', await page.$eval('#street', (e) => e.textContent));
}
await page.keyboard.up('KeyW');
await page.keyboard.press('Backquote');
await new Promise((r) => setTimeout(r, 1200));
console.log('stats:', await page.$eval('#fps', (e) => e.textContent));
await page.screenshot({ path: `${out}/4_stats.jpg`, quality: 80 });
await browser.close(); srv.kill();
console.log(errors.length ? `ERRORS: ${errors.length}` : 'no page errors');
