# Pittsburgh Left (working title)

An open-world driving game in a street-accurate Pittsburgh, playable instantly in the browser.
Three.js + Rapier + TypeScript + Vite. World data: OpenStreetMap (ODbL) + USGS 3DEP (public domain).

## Quick start
```bash
npm install
npm run world:synthetic         # test world (no downloads needed)
npm run dev                     # http://localhost:5173/?world=synthetic
```
Real demo area (after downloading `data/raw/demo.osm` and `data/raw/dem_demo.tif`, see docs/A-todays-build-plan.md):
```bash
pip install -r pipeline/requirements.txt
npm run world:demo              # writes public/world/demo/ + report.json
npm run dev                     # http://localhost:5173/
```
Tests: `npm run test:physics`, `node tests/render.test.mjs synthetic tests/shots` (needs Chrome).

Controls: W/A/S/D or arrows, Space handbrake, C camera, R reset, M map zoom, L copy a link to your spot.
Share links: `…/#@lat,lon,heading` drops a player at that exact spot.

Map data © OpenStreetMap contributors, available under the Open Database License. Elevation: USGS 3D Elevation Program.
