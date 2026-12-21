import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
const srv = spawn('npx', ['vite', 'preview', '--port', '4173', '--strictPort'], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 2500));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
await page.goto(`http://localhost:4173/?world=demo&autostart${process.argv[2] || ''}`);
await page.waitForFunction('window.__pgh && window.__pgh.ready', { timeout: 120000 });
await new Promise((r) => setTimeout(r, 2000));
console.log(await page.evaluate(() => {
  const g = window.__pgh, t = g.car.body.translation(), n = -t.z;
  const near = [];
  for (const r of g.roads.roads) for (let k = 0; k < r.p.length; k += 3) { const d = Math.hypot(r.p[k] - t.x, r.p[k + 1] - n); if (d < 40) { near.push([r.id, r.n, r.c, r.tu, r.br, r.ly, r.p[k + 2].toFixed(1), d.toFixed(1)].join(' ')); break; } }
  return JSON.stringify({ car: [t.x.toFixed(1), t.y.toFixed(1), n.toFixed(1)], terrainH: g.terrain.heightAt(t.x, n).toFixed(1), cam: g.chase.cam.position.toArray().map((v) => v.toFixed(1)), spawn: g.meta.spawn, near }, null, 1);
}));
await browser.close(); srv.kill();
