#!/usr/bin/env python3
"""Synthetic test world (river, hill, tunnel, bridge, downtown blocks) for pipeline + client tests.
Writes data/raw/synthetic.osm and data/raw/synthetic_dem.tif covering the demo bbox."""
import math, os, random, sys
import numpy as np
import rasterio
from rasterio.transform import from_bounds

sys.path.insert(0, os.path.dirname(__file__))
from geo import local_to_ll, ll_to_local  # noqa: E402

S, W, N, E = 40.422, -80.035, 40.455, -79.985
os.makedirs("data/raw", exist_ok=True)


def terrain(x, n):
    h = 228 + 0.004 * n  # gentle downtown rise to the north
    hill = np.clip((-520 - n) / 380, 0, 1)  # south of the river: Mount Washington
    h = h * (1 - hill) + (225 + 135 * np.sqrt(hill)) * hill
    river = np.abs(n + 350) < 130
    bank = np.clip((np.abs(n + 350) - 130) / 40, 0, 1)
    h = np.where(river, 216.4, 216.4 + (h - 216.4) * bank)
    return h


# DEM in EPSG:4326, ~1.4 m pixels
w_px, h_px = 3000, 2600
lats = N - (np.arange(h_px) + 0.5) * (N - S) / h_px
lons = W + (np.arange(w_px) + 0.5) * (E - W) / w_px
dem = np.zeros((h_px, w_px), np.float32)
for r, la in enumerate(lats):
    xs = np.array([ll_to_local(la, lo)[0] for lo in (lons[0], lons[-1])])
    x = np.linspace(xs[0], xs[1], w_px)
    n = ll_to_local(la, lons[0])[1]
    dem[r] = terrain(x, np.full(w_px, n))
with rasterio.open("data/raw/synthetic_dem.tif", "w", driver="GTiff", width=w_px, height=h_px, count=1,
                   dtype="float32", crs="EPSG:4326", transform=from_bounds(W, S, E, N, w_px, h_px),
                   nodata=-9999, compress="deflate") as ds:
    ds.write(dem, 1)

nodes, ways = [], []
nid = [1000]


def node(x, n, tags=None):
    nid[0] += 1
    la, lo = local_to_ll(x, n)
    nodes.append((nid[0], la, lo, tags or {}))
    return nid[0]


def way(pts_ids, tags):
    ways.append((len(ways) + 1, pts_ids, tags))


def line(pts, step=25):
    out = []
    for (ax, an), (bx, bn) in zip(pts, pts[1:]):
        k = max(1, int(math.hypot(bx - ax, bn - an) // step))
        for i in range(k):
            out.append((ax + (bx - ax) * i / k, an + (bn - an) * i / k))
    out.append(pts[-1])
    return [node(x, n) for x, n in out]


# Grant St (two-way) with a junction node shared with Smithfield
g1 = line([(-800, 200), (300, 200)])
g2 = line([(300, 200), (1500, 200)])
g2[0] = g1[-1]
way(g1, {"highway": "secondary", "name": "Grant Street"})
way(g2, {"highway": "secondary", "name": "Grant Street"})
node(300, 200, {"highway": "traffic_signals"})
s1 = line([(300, 200), (300, -200)]); s1[0] = g1[-1]
way(s1, {"highway": "primary", "name": "Smithfield Street"})
b1 = line([(300, -200), (300, -560)]); b1[0] = s1[-1]
way(b1, {"highway": "primary", "name": "Smithfield Street", "bridge": "yes", "layer": "1", "bridge:name": "Smithfield Street Bridge"})
c1 = line([(-900, -560), (300, -560), (1400, -560)]); c1[48] = b1[-1]
way(c1, {"highway": "secondary", "name": "East Carson Street"})
m1 = line([(600, -560), (800, -700), (500, -820), (650, -950)]); m1[0] = c1[60]
way(m1, {"highway": "tertiary", "name": "McArdle Roadway"})
gv = line([(-600, -950), (650, -950), (1300, -950)]); gv[50] = m1[-1]
way(gv, {"highway": "residential", "name": "Grandview Avenue"})
# Fort Pitt Tunnel inbound (oneway NE) -> Fort Pitt Bridge
p1 = line([(-1850, -1350), (-1500, -1100)])
way(p1, {"highway": "motorway", "ref": "I 376", "name": "Parkway West", "oneway": "yes", "lanes": "2"})
t1 = line([(-1500, -1100), (-720, -600)]); t1[0] = p1[-1]
way(t1, {"highway": "motorway", "ref": "I 376", "name": "Parkway West", "oneway": "yes", "lanes": "2", "tunnel": "yes", "layer": "-1", "tunnel:name": "Fort Pitt Tunnel"})
fb = line([(-720, -600), (-560, -180)]); fb[0] = t1[-1]
way(fb, {"highway": "motorway", "ref": "I 376", "name": "Fort Pitt Bridge", "oneway": "yes", "lanes": "2", "bridge": "yes", "layer": "1"})
d1 = line([(-560, -180), (-450, 50), (-800, 200)]); d1[0] = fb[-1]; d1[-1] = g1[0]
way(d1, {"highway": "motorway_link", "oneway": "yes", "name": "Fort Pitt Boulevard"})
# downtown grid + buildings
random.seed(4)
blds = []
for bx in range(-500, 1300, 90):
    for bn in range(260, 900, 90):
        hgt = random.choice([12, 18, 25, 40, 70, 120, 160]) if bx < 600 else random.choice([9, 12, 15])
        ids = [node(bx + dx, bn + dn) for dx, dn in [(0, 0), (60, 0), (60, 60), (0, 60)]]
        blds.append((ids + [ids[0]], {"building": "yes", "height": str(hgt)}))
for bx in range(-500, 1200, 45):  # hillside houses
    ids = [node(bx + dx, -1000 + dn) for dx, dn in [(0, 0), (9, 0), (9, -12), (0, -12)]]
    blds.append((ids + [ids[0]], {"building": "house"}))
for ids, t in blds:
    way(ids, t)

with open("data/raw/synthetic.osm", "w") as f:
    f.write('<?xml version="1.0" encoding="UTF-8"?>\n<osm version="0.6" generator="synthetic">\n')
    for i, la, lo, t in nodes:
        if t:
            f.write(f' <node id="{i}" lat="{la:.7f}" lon="{lo:.7f}" version="1">\n')
            for k, v in t.items():
                f.write(f'  <tag k="{k}" v="{v}"/>\n')
            f.write(" </node>\n")
        else:
            f.write(f' <node id="{i}" lat="{la:.7f}" lon="{lo:.7f}" version="1"/>\n')
    for i, ids, t in ways:
        f.write(f' <way id="{i}" version="1">\n')
        for r in ids:
            f.write(f'  <nd ref="{r}"/>\n')
        for k, v in t.items():
            f.write(f'  <tag k="{k}" v="{v}"/>\n')
        f.write(" </way>\n")
    f.write("</osm>\n")
print(f"synthetic: {len(nodes)} nodes, {len(ways)} ways")
