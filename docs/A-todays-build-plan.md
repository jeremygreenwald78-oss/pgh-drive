# A. Today's Build Plan — Monday 21 December 2026

**Goal for tonight:** a public link where a friend spawns inside the Fort Pitt Tunnel, drives out into the skyline reveal, crosses a real bridge into Downtown, and climbs to Grandview Avenue on Mount Washington, all on real streets and real terrain.

**Status at 11:10:** the starter code is written and tested on a synthetic test map (pipeline, game client, physics, headless render tests, deploy workflow). The only thing blocking the real demo is **two data files that the owner must download** (section A.4). My workspace cannot reach map servers.

Tags: **[ASSUMPTION]** = a choice I made so we can start; tell me if it's wrong. **[VERIFY]** = may have changed since my knowledge cutoff; check it when you first touch it.

---

## A.1 Decisions

### Engine: **Three.js r0.188 + Rapier 0.21 (WebAssembly physics), TypeScript, Vite 8**

| Criterion | Three.js + Rapier | Babylon.js + Havok | PlayCanvas | Godot 4 web | Unity web |
|---|---|---|---|---|---|
| Start-up / download | Good (≈1.8 MB gz JS today, ≈1 MB after the WASM fix) | Fair (larger core) | Good | Poor (≈10–30 MB engine) | Poor (large runtime) |
| Mid-range phone performance | Good, full control | Good | Good | Fair | Fair |
| Vehicle physics | Rapier raycast vehicle (built in, tested) | Havok, good | Ammo/own | Built-in VehicleBody | Wheel colliders |
| Claude writes and debugs it as plain code | **Best** (no editor) | Good | Needs editor for most work | Needs editor | Needs editor |
| Streaming a 12 km map | Our own code (full control) | Our own code | Our own code | Awkward on web | Awkward on web |
| Licence / cost | MIT + Apache-2.0, $0 | Apache-2.0, $0 | MIT engine, editor freemium | MIT, $0 | Proprietary, free tier |

**Why:** we write everything as plain code, so we iterate fastest (Pillar 3, instant and shareable). Load time is the smallest. Rapier's vehicle controller already passes the physics tests (A.6). **Main alternative:** Babylon.js, which has more built in but is heavier. **Main risk:** Three.js is a renderer, not an engine, so streaming, LOD and audio are ours to build. They are small and well understood, and I write them.

### Platform for today: **desktop (Chrome, Edge, Firefox) with keyboard or gamepad**

Today is about tuning feel and accuracy, which is fastest with a keyboard and GPU headroom. Mobile arrives in v1 (Dec 23): touch controls, quality presets and the iOS Safari memory limits. The demo already caps pixel ratio at 1.5 and avoids shadows, so it won't need a rewrite for phones.

### Today's vehicle: **slot 1, compact hatchback "Mon Valley Hopper"** (fictional)
It is nimble Downtown, can still climb Mount Washington, and is easy for anyone to drive. It's a procedural low-poly model for now; a Blender GLB replaces it in v1.

### Working title for today: **"Pittsburgh Left"** [ASSUMPTION]
It's on the title screen and easy to change. Five options with reasoning come in B.

---

## A.2 The demo area

| | |
|---|---|
| **Bounding box** | **S 40.422, W −80.035, N 40.455, E −79.985** (WGS84) |
| **Size** (computed) | 4.24 km east–west × 3.66 km north–south = **15.5 km²** |
| **Neighbourhoods inside** (expected) | Downtown / the Point, North Shore (stadium area), Station Square, Mount Washington incl. Grandview Ave, the western South Side Flats, a slice of the West End |
| **Bridges inside** (expected) | Fort Pitt, Fort Duquesne, West End, the Three Sisters (6th, 7th and 9th St), Smithfield Street, Liberty, Panhandle (transit) |
| **Tunnels inside** (expected) | Fort Pitt Tunnel (both portals), the north portal of the Liberty Tunnels |
| **Spawn** | Inbound I-376 inside the Fort Pitt Tunnel, about 220 m before the city portal, facing the skyline reveal. Found automatically from OSM, with an override if needed |
| **Exit-test route** | Fort Pitt Tunnel → Fort Pitt Bridge → Downtown (Blvd of the Allies / Grant St) → Smithfield Street Bridge → E Carson St → McArdle Roadway → Grandview Ave [VERIFY the route on the map once the data is in] |

*Expected* means it comes from my knowledge of the city. The pipeline's `report.json` lists what the data actually contains, and that's what we trust.

**Map edge today:** the terrain stops at the box and drops down below river level behind distance fog. Driving within 40 m of the edge pushes the car back gently, with the message "more of Pittsburgh is coming". In v1, a low-detail 30 m terrain ring makes the horizon look real.

---

## A.3 Hour-by-hour (Monday 21 Dec, 11:30–18:00)

| Time | Owner | Claude | Done when |
|---|---|---|---|
| **11:30–12:00** | Download the 2 data files (A.4). Create the GitHub repo and turn on Pages (A.5). Upload the files here and send me the repo name | Answer questions. Prepare the real-data run | Files received, repo exists |
| **12:00–12:45** | Break / wait | Run the pipeline on the real data. Fix data problems: bridge deck heights, Fort Pitt Bridge double deck, tunnel cuts, missing names. Read `report.json`. Push **build #1** | Public link loads the real city |
| **12:45–13:15** | **Playtest #1** (A.8 checklist, 20 min). Send bugs as `L` share links plus one line each | Start the real-data visual pass (colours, road widths, bridge looks) | Bug list in chat |
| **13:15–14:15** | Lunch. Then **Higgsfield**: title-screen key art (16:9) and a social preview card (1200×630), "Pittsburgh skyline from Grandview at golden hour, stylized low-poly, no logos or text". Save the prompts | Fix the playtest bugs. Tune the car on the real hills: hill-hold, grip, Fort Pitt Bridge ramps | Build #2 deployed |
| **14:15–15:15** | **Playtest #2** on a second browser or computer. Screen-record a 20 s clip of the tunnel reveal | Tier 2 landmarks: PPG Place glass colour, Three Sisters "Aztec Gold", Fort Pitt Tunnel portal, Duquesne Incline upper station as a simple block. Load-time pass | Build #3 deployed |
| **15:15–16:15** | **Playtest #3**: run the exit-test route twice and note the fps (press <kbd>`</kbd>) | Performance: terrain LOD if under 60 fps, Rapier WASM size fix, building merge check. Bug fixes | 60 fps on the owner's laptop |
| **16:15–17:15** | Buffer. Rest | Buffer: whatever is red on the list | — |
| **17:15–17:45** | Send the link to 2–3 friends (preferably Pittsburghers) | Final deploy, tag `demo-0.1`, changelog | **Exit criterion met** |
| **17:45–18:00** | Start the v1 downloads (A.4, "tonight") so they're ready in the morning | Plan for Dec 22 | — |

Owner effort is about 3 hours active; Claude's is about 6 hours of build-test-fix cycles. **Cycle rule:** every working state is committed and deployed, so there's always a playable link.

### Cut list for today (drop in this order if we run late)
1. Arch superstructure on long bridges (decks stay)
2. Building collisions (cars pass through buildings)
3. Buildings on the minimap
4. Lane markings
5. Share-link key
6. Title-screen polish

**Never cut:** real streets and terrain, the car's feel, the public link, OSM attribution, frame rate.

---

## A.4 Data download instructions (Owner)

Two files, about 15–60 MB in total. You don't need to install anything; a browser is enough. Zip the files before uploading them here.

### File 1: OpenStreetMap data for the demo box → `demo.osm`
1. Open this link in Chrome or Edge (it takes 10–60 s, then downloads or shows XML):
   **https://overpass-api.de/api/map?bbox=-80.035,40.422,-79.985,40.455**
   - If it shows a page of XML instead of downloading, press <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+<kbd>S</kbd> and save it as **`demo.osm`**.
   - Command-line alternative (Windows 10+, macOS and Linux all have curl):
     `curl -o demo.osm "https://overpass-api.de/api/map?bbox=-80.035,40.422,-79.985,40.455"`
2. Expect **20–80 MB** [ASSUMPTION]. The first lines should contain `<osm version="0.6"`. If the file is tiny and says "runtime error" or "too many requests", wait 2 minutes and retry once.
3. Fallback if Overpass keeps failing: go to **https://overpass-turbo.eu**, paste `nwr(40.422,-80.035,40.455,-79.985); (._;>;); out meta;`, click **Run**, then **Export → raw OSM data**. Second fallback: **https://extract.bbbike.org** with the same box, format "Protocolbuffer (PBF)" (it emails you a link; takes about 10–30 min). [VERIFY both]

### File 2: USGS 3DEP elevation for the demo box → `dem_demo.tif`
1. Open this link (one GeoTIFF of about 2 m pixels, float32, about 14 MB):
   **https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?bbox=-80.035,40.422,-79.985,40.455&bboxSR=4326&imageSR=4326&size=2000,1700&format=tiff&pixelType=F32&noData=-9999&interpolation=RSP_BilinearInterpolation&f=image**
2. Save it as **`dem_demo.tif`**. Check: about 10–15 MB, and it opens as a grey image in QGIS or most image viewers.
3. If the link errors [VERIFY the service's max image size], change `size=2000,1700` to `size=1000,850` (about 4 m; still fine for today's 4 m terrain grid).
4. Fallback: **https://apps.nationalmap.gov/downloader** → Elevation Products (3DEP) → **1 meter DEM** → draw a box over Downtown and Mount Washington → download the GeoTIFF tile(s) (about 400 MB each; upload only if this chat accepts the size) [VERIFY].

### Upload
Zip both files (`demo.zip`) and attach it to this chat. I process them here; you don't need Python or GDAL on your machine.

### Tonight, for v1 (no rush)
- **OSM for all 24 areas:** https://download.geofabrik.de/north-america/us/pennsylvania-latest.osm.pbf (a few hundred MB [VERIFY]). If that's too large to upload here, use the Overpass link with the v1 box `-80.04,40.40,-79.89,40.49` (it may time out; BBBike is then the fallback).
- **Elevation for all 24 areas:** the same 3DEP link with `bbox=-80.04,40.40,-79.89,40.49` and `size=4000,3200` (about 3 m pixels), or the 1 m DEM tiles from the downloader.
- **Neighbourhood boundaries:** City of Pittsburgh "Neighborhoods" GeoJSON from the Western Pennsylvania Regional Data Center (https://data.wprdc.org) [VERIFY the dataset name].

---

## A.5 Repository and hosting set-up (Owner, about 15 min)

**Hosting today: GitHub Pages** (free for public repos; soft limit of 100 GB/month bandwidth and a 1 GB site [VERIFY]). Cloudflare Pages is the planned move if traffic spikes (see F).

1. Create a GitHub account if you don't have one, then **New repository** → name **`pgh-drive`** → **Public** → don't add a README.
2. Repo **Settings → Pages → Build and deployment → Source: "GitHub Actions"**.
3. Get the code into the repo. Choose one:
   - **Recommended:** send me `your-username/pgh-drive` in chat. I'll connect it with push access (you approve a GitHub prompt) and push the code myself. After that, every fix I make deploys automatically.
   - **Upload:** unzip `pgh-drive.zip` → on the empty repo page click **"uploading an existing file"** → drag in *everything inside* the `pgh-drive` folder → Commit. On macOS, press <kbd>Cmd</kbd>+<kbd>Shift</kbd>+<kbd>.</kbd> in Finder first so the hidden `.github` folder is included.
   - **Git:** `git init && git add . && git commit -m "starter" && git branch -M main && git remote add origin https://github.com/USER/pgh-drive.git && git push -u origin main`
4. About 2 minutes after a push, the **Actions** tab shows a green check, and the game is live at **`https://USER.github.io/pgh-drive/`**.

**Optional local preview** (only if you want to run builds yourself): install Node.js 22 LTS, then run `npm install` and `npm run dev` in the folder → http://localhost:5173/?world=synthetic shows the test map.

---

## A.6 What's already built (tested at 11:05)

| Part | File(s) | What it does | Test result |
|---|---|---|---|
| Coordinates | `pipeline/geo.py`, `src/geo.ts` | Metres east, north and up from the Point State Park fountain; WGS84 ellipsoid; the same maths in Python and TypeScript | Round-trip exact to 1e-8° across the 24-area box. 32-bit floats give < 1 mm precision at 12 km, so no origin rebasing is needed |
| World pipeline v0 | `pipeline/build_world.py` | OSM + DEM → `meta.json`, `terrain.bin` (4 m grid), `roads.json`, `buildings.json`, `report.json`. Road heights from the DEM, smoothed and matched at junctions. **Bridge and tunnel decks interpolated between their ground anchors** (a linear solve over the network). Terrain carved under roads, tunnel portals cut, **river level detected from the flat DEM water surface** | Synthetic map: 0.4 s. The validation report flagged a low bridge as designed |
| Override layer | `data/overrides/overrides.json` | Hand fixes keyed by OSM id (road tags, building heights, node height offsets, dropped ways, spawn) that survive every rebuild | Example file included |
| Game client | `src/main.ts`, `src/world/*`, `src/camera.ts`, `src/ui/minimap.ts` | Terrain (chunked, vertex-coloured), road ribbons with US lane markings, bridges with barriers and a generic arch, tunnels with lighting and portals, extruded buildings with window texture, river plane, golden-hour sky, chase and hood cameras, heading-up minimap, street-name sign, mph speedo, share link (`L`), river and rollover respawn, map-edge push-back | Headless Chrome: loads, drives, renders tunnel / bridge / Downtown / Grandview views with no page errors |
| Vehicle | `src/vehicle/car.ts` | Rapier raycast vehicle: power-limited FWD, speed-sensitive steering, handbrake, aero drag, downforce, hill-hold | `npm run test:physics`: 0–60 mph in 7.6 s; 60–0 mph in 37.1 m; climbs 15% at 45 mph and **30% at 24 mph**; holds on a 20% grade |
| Tests | `tests/physics.test.ts`, `tests/render.test.mjs`, `tests/views.test.mjs` | Physics checks; headless drive with screenshots; fixed-viewpoint screenshots via share links | All pass |
| Deploy | `.github/workflows/deploy.yml` | Typecheck → build → GitHub Pages on every push to `main` | Runs on the first push [VERIFY action versions] |

**Known issues I'll handle today:** the JS bundle is 1.8 MB gzipped because Rapier's "compat" build embeds its WASM as base64 (switching to the separate `.wasm` build saves about 0.8 MB). The terrain draws about 1.3 M triangles at full detail (fine on desktop; LOD is needed for phones in v1). The car is boxy (Blender model in v1).

---

## A.7 Project folder structure

```
pgh-drive/
├── index.html                  title screen, HUD markup and CSS
├── package.json                scripts: dev, build, typecheck, test:physics, world:demo, world:synthetic
├── vite.config.ts / tsconfig.json
├── .github/workflows/deploy.yml
├── docs/                       A–J plans, CHANGELOG.md, licence registers (from B onward)
├── data/
│   ├── raw/                    downloaded source files (gitignored; record versions in report.json)
│   └── overrides/overrides.json   hand fixes that survive regeneration
├── pipeline/                   Python: geo.py, build_world.py, make_synthetic.py, requirements.txt
├── public/world/demo/          generated game data (committed; about 3–8 MB before gzip)
├── src/
│   ├── main.ts                 boot, loop, respawn, HUD wiring
│   ├── geo.ts                  lat/lon ↔ game coordinates
│   ├── input.ts / camera.ts
│   ├── vehicle/car.ts          specs + physics + procedural mesh
│   ├── world/                  terrain.ts, roads.ts, buildings.ts, builder.ts
│   └── ui/minimap.ts
└── tests/                      physics + headless render tests
```
v1 adds `src/world/streaming.ts`, `src/traffic/`, `src/zones/` and `data/vehicles.json` / `data/zones.json` (content as data, not code).

---

## A.8 Playtest checklist (Owner, 20 min per build)

1. **Load:** time from opening the link to the title screen (target < 10 s on home broadband). Note the browser.
2. **Spawn:** are you inside the Fort Pitt Tunnel, inbound, facing the city?
3. **Reveal:** does the exit show the skyline and the Fort Pitt Bridge? Are the bridge deck and ramps at sensible heights, with no gaps or bumps?
4. **Downtown:** are the one-ways right? Do the street names on the green sign match the real streets? Any building blocking a street?
5. **Smithfield Street Bridge → Carson → McArdle → Grandview:** can you climb it? Does the hill feel right? Is the view from Grandview recognisable?
6. **Feel:** steering too twitchy or too slow? Brakes? Score 1–5.
7. **Frame rate:** press <kbd>`</kbd> and note the fps on a straight road Downtown and at the Grandview view.

**Reporting a bug:** press <kbd>L</kbd> at the spot (the link is copied), paste it here, and add one line, e.g. *"`…#@40.4389,-80.0151,45` Stanwix St is one-way the other direction."* A wrong street name or one-way is a real bug.

---

## A.9 First code to write once the data arrives (Claude, in order)

1. Run `npm run world:demo` on the real files. Read `report.json` (road km, bridge and tunnel counts, buildings with heights, issues). Fix anything that crashes on real data (multipolygon buildings, odd tags).
2. **Fort Pitt Bridge double deck and tunnel ramps:** check deck heights against the layer tags and fix with `_node_height_offsets` in overrides where needed.
3. Sample road heights from the raw 2 m DEM instead of the 4 m grid (accuracy).
4. Rapier non-compat WASM (load size) and terrain LOD for far chunks (frame rate).
5. Tier 2 landmark colours and portal dressing. Incline upper stations as blocks.
6. A per-build "accuracy smoke test": the 20 longest named streets exist, every bridge is above the water, the spawn is in a tunnel.

---

## Clarifying questions
None block today's build. I've proceeded on these assumptions; correct any that are wrong:
- [ASSUMPTION] You're on a desktop or laptop with Chrome or Edge, and can spend about 3 hours across today on downloads and playtests.
- [ASSUMPTION] The repo can be **public** (free GitHub Pages needs that; the code is not secret).
- [ASSUMPTION] Uploading about 20–60 MB of zipped data to this chat works. If not, use the smaller DEM size in A.4.

**Next step:** do A.4 and A.5, then send `demo.zip` and your repo name. Say **"continue"** whenever you want B–J; I'll write them while the data runs.
