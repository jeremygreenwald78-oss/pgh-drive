#!/usr/bin/env python3
"""World pipeline v0: OSM (.osm/.pbf) + DEM (GeoTIFF) -> compact game data.

Usage:
  python3 pipeline/build_world.py --osm data/raw/demo.osm --dem data/raw/dem_demo.tif \
      --bbox 40.422,-80.035,40.455,-79.985 --out public/world/demo

Outputs (in --out):
  meta.json       grid, water level, spawn, bbox, source versions
  terrain.bin     uint16 heights (physics-ready; tunnel holes and river beds lowered)
  terrain_flags.bin uint8 per vertex: bit0 water, bit1 tunnel hole (do not render)
  roads.json      road polylines with name, class, oneway, lanes, width, bridge/tunnel, x/n/h points
  buildings.json  footprints with base elevation and height
  report.json     validation report (also printed)
"""
import argparse, json, math, os, re, sys, time, hashlib
from collections import defaultdict

import numpy as np
import osmium
import rasterio
from pyproj import Transformer
from scipy.sparse import lil_matrix
from scipy.sparse.linalg import spsolve
from shapely.geometry import Polygon

sys.path.insert(0, os.path.dirname(__file__))
from geo import ll_to_local, local_to_ll, ORIGIN_LAT, ORIGIN_LON  # noqa: E402

# ---------------------------------------------------------------- road classes
# class: (two-way lanes, one-way lanes, lane width m, extra width m, minimap/draw rank)
ROAD_CLASSES = {
    "motorway": (4, 2, 3.65, 2.5, 9), "motorway_link": (2, 1, 3.65, 1.5, 7),
    "trunk": (4, 2, 3.5, 1.5, 8), "trunk_link": (2, 1, 3.5, 1.0, 6),
    "primary": (4, 2, 3.3, 1.0, 7), "primary_link": (2, 1, 3.3, 1.0, 5),
    "secondary": (2, 2, 3.3, 1.5, 6), "secondary_link": (2, 1, 3.2, 1.0, 4),
    "tertiary": (2, 1, 3.1, 1.5, 5), "tertiary_link": (2, 1, 3.1, 1.0, 3),
    "unclassified": (2, 1, 3.0, 1.0, 3), "residential": (2, 1, 3.0, 1.0, 3),
    "living_street": (1, 1, 3.2, 0.5, 2), "service": (1, 1, 3.4, 0.4, 1),
}
SKIP_SERVICE = {"driveway", "parking_aisle", "drive-through", "emergency_access"}
SKIP_ACCESS = {"no", "private"}
SMOOTH_SIGMA = {"motorway": 15.0, "motorway_link": 12.0, "trunk": 14.0, "trunk_link": 10.0, "primary": 11.0,
                "primary_link": 9.0, "secondary": 10.0, "secondary_link": 8.0, "tertiary": 8.0}  # metres; others 6
TUNNEL_CLEARANCE = 9.0   # m of terrain removed above a tunnel road near portals
CELL_DEFAULT = 4.0       # terrain grid spacing (m)
H_QUANT = 0.02           # terrain height quantisation (m)


def num(s, default=None):
    if s is None:
        return default
    m = re.match(r"\s*([0-9]+(?:\.[0-9]+)?)\s*(m|ft|')?", str(s))
    if not m:
        return default
    v = float(m.group(1))
    if m.group(2) in ("ft", "'"):
        v *= 0.3048
    return v


# ---------------------------------------------------------------- OSM reading
class OsmReader(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.roads, self.buildings, self.signals, self.green, self.paved = [], [], [], [], []
        self.node_ll = {}

    def node(self, n):
        if n.tags.get("highway") == "traffic_signals":
            self.signals.append((n.id, n.location.lat, n.location.lon))

    def way(self, w):
        t = w.tags
        hw = t.get("highway")
        if hw in ROAD_CLASSES:
            if hw == "service" and t.get("service") in SKIP_SERVICE:
                return
            if t.get("access") in SKIP_ACCESS or t.get("area") == "yes":
                return
            try:
                nodes = [(nd.ref, nd.location.lat, nd.location.lon) for nd in w.nodes if nd.location.valid()]
            except osmium.InvalidLocationError:
                return
            if len(nodes) < 2:
                return
            self.roads.append({"id": w.id, "tags": dict(t), "nodes": nodes})

    GREEN = {("leisure", "park"), ("leisure", "garden"), ("leisure", "pitch"), ("landuse", "grass"), ("landuse", "recreation_ground"),
             ("landuse", "cemetery"), ("landuse", "forest"), ("landuse", "meadow"), ("natural", "wood"), ("natural", "scrub"),
             ("natural", "grassland"), ("landuse", "village_green")}

    PAVED = {("landuse", "commercial"), ("landuse", "retail"), ("landuse", "industrial"), ("landuse", "railway"),
             ("landuse", "construction"), ("amenity", "parking"), ("area:highway", None), ("place", "square"),
             ("highway", "pedestrian"), ("landuse", "institutional")}

    def area(self, a):
        t = a.tags
        if any((k, t.get(k)) in self.PAVED for k in ("landuse", "amenity", "place", "highway")) or t.get("area:highway"):
            try:
                for outer in a.outer_rings():
                    self.paved.append([(nd.lat, nd.lon) for nd in outer])
            except Exception:
                pass
        if any((k, t.get(k)) in self.GREEN for k in ("leisure", "landuse", "natural")):
            try:
                for outer in a.outer_rings():
                    self.green.append([(nd.lat, nd.lon) for nd in outer])
            except Exception:
                pass
        part = t.get("building:part")
        b = t.get("building")
        if part in (None, "no") and (not b or b == "no"):
            return
        is_part = part not in (None, "no")
        try:
            for outer in a.outer_rings():
                ring = [(nd.lat, nd.lon) for nd in outer]
                if len(ring) >= 4:
                    oid = a.orig_id()
                    self.buildings.append({"id": ("w" if a.from_way() else "r") + str(oid), "tags": dict(t), "ring": ring, "part": is_part})
                break  # outer ring only for v0
        except Exception:
            return


# ---------------------------------------------------------------- DEM -> local grid
def build_grid(dem_path, bbox, cell):
    s, w, n, e = bbox
    xs, ns = zip(*[ll_to_local(la, lo) for la, lo in [(s, w), (s, e), (n, w), (n, e)]])
    x0, x1 = math.ceil(max(xs[0], xs[2])), math.floor(min(xs[1], xs[3]))
    n0, n1 = math.ceil(max(ns[0], ns[1])), math.floor(min(ns[2], ns[3]))
    nx = int((x1 - x0) // cell) + 1
    ny = int((n1 - n0) // cell) + 1
    gx = x0 + np.arange(nx) * cell
    gn = n0 + np.arange(ny) * cell
    X, N = np.meshgrid(gx, gn)  # shape (ny, nx), row j = north index
    # local -> lat/lon (vectorised inverse of geo.py)
    lat = np.empty_like(X)
    lon = np.empty_like(X)
    for j in range(ny):
        la, _ = local_to_ll(0.0, float(gn[j]))
        lat[j, :] = la
    # x depends on lat: invert row by row
    from geo import _N  # noqa
    for j in range(ny):
        phi = math.radians(lat[j, 0])
        lon[j, :] = ORIGIN_LON + np.degrees(X[j, :] / (_N(phi) * math.cos(phi)))
    with rasterio.open(dem_path) as ds:
        tr = Transformer.from_crs("EPSG:4326", ds.crs, always_xy=True)
        px, py = tr.transform(lon.ravel(), lat.ravel())
        data = ds.read(1).astype(np.float64)
        nod = ds.nodata
        inv = ~ds.transform
        col, row = inv * (np.asarray(px), np.asarray(py))
        version = {"dem_file": os.path.basename(dem_path), "dem_crs": str(ds.crs),
                   "dem_res": [abs(ds.transform.a), abs(ds.transform.e)], "dem_shape": list(data.shape)}
    if nod is not None:
        data[data == nod] = np.nan
    data[(data < -100) | (data > 2000)] = np.nan
    h = bilinear(data, np.asarray(col) - 0.5, np.asarray(row) - 0.5).reshape(ny, nx)
    nan = np.isnan(h)
    if nan.any():  # fill gaps with nearest valid
        from scipy.ndimage import distance_transform_edt
        idx = distance_transform_edt(nan, return_distances=False, return_indices=True)
        h = h[tuple(idx)]
    return {"x0": float(x0), "n0": float(n0), "nx": nx, "ny": ny, "cell": cell, "h": h,
            "nan_frac": float(nan.mean()), "version": version}


def bilinear(data, c, r):
    H, W = data.shape
    c = np.clip(c, 0, W - 1.001)
    r = np.clip(r, 0, H - 1.001)
    c0, r0 = np.floor(c).astype(int), np.floor(r).astype(int)
    fc, fr = c - c0, r - r0
    v00, v01 = data[r0, c0], data[r0, c0 + 1]
    v10, v11 = data[r0 + 1, c0], data[r0 + 1, c0 + 1]
    return (v00 * (1 - fc) * (1 - fr) + v01 * fc * (1 - fr) + v10 * (1 - fc) * fr + v11 * fc * fr)


def sample_grid(G, x, n):
    c = (np.asarray(x, float) - G["x0"]) / G["cell"]
    r = (np.asarray(n, float) - G["n0"]) / G["cell"]
    return bilinear(G["h"], c, r)


def water_level(h):
    v = h[(h > 150) & (h < 300)].ravel()
    hist, edges = np.histogram(v, bins=np.arange(150, 300, 0.1))
    k = int(np.argmax(hist))
    return round(float(edges[k] + 0.05), 2), float(hist[k] / max(1, v.size))


# ---------------------------------------------------------------- geometry helpers
def resample(pts, step):
    """pts: list of (x, n, h). Insert points so no segment exceeds `step`. Returns list + flags(original)."""
    out, orig = [pts[0]], [True]
    for a, b in zip(pts, pts[1:]):
        d = math.hypot(b[0] - a[0], b[1] - a[1])
        k = max(1, int(math.ceil(d / step)))
        for i in range(1, k + 1):
            t = i / k
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t))
            orig.append(i == k)
    return out, orig


def smooth_profile(dist, h, sigma):
    h = np.asarray(h, float)
    if len(h) < 3:
        return h
    out = np.empty_like(h)
    for i in range(len(h)):
        w = np.exp(-0.5 * ((dist - dist[i]) / sigma) ** 2)
        out[i] = (w * h).sum() / w.sum()
    return out


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--osm", required=True)
    ap.add_argument("--dem", required=True)
    ap.add_argument("--bbox", required=True, help="S,W,N,E in degrees")
    ap.add_argument("--out", required=True)
    ap.add_argument("--cell", type=float, default=CELL_DEFAULT)
    ap.add_argument("--overrides", default="data/overrides/overrides.json")
    args = ap.parse_args()
    t0 = time.time()
    bbox = [float(v) for v in args.bbox.split(",")]
    os.makedirs(args.out, exist_ok=True)
    ov = json.load(open(args.overrides)) if os.path.exists(args.overrides) else {}

    # 1. ingest + freeze
    src = {"osm_file": os.path.basename(args.osm), "osm_sha1": sha1(args.osm), "dem_sha1": sha1(args.dem),
           "built_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    rd = OsmReader()
    rd.apply_file(args.osm, locations=True)
    print(f"[ingest] {len(rd.roads)} road ways, {len(rd.buildings)} building areas, {len(rd.signals)} signals")

    G = build_grid(args.dem, bbox, args.cell)
    src.update(G["version"])
    wl, wl_frac = water_level(G["h"])
    print(f"[terrain] grid {G['nx']}x{G['ny']} @ {args.cell} m, nodata {G['nan_frac']:.1%}, water level {wl} m ({wl_frac:.1%} of cells)")
    xmin, nmin = G["x0"], G["n0"]
    xmax, nmax = xmin + (G["nx"] - 1) * G["cell"], nmin + (G["ny"] - 1) * G["cell"]
    inside = lambda x, n: xmin <= x <= xmax and nmin <= n <= nmax  # noqa: E731

    # 2. clean: project, clip to bbox (split ways into inside runs), drop overrides
    drop = set(ov.get("drop_ways", []))
    road_ov = ov.get("roads", {})
    ways = []
    for r in rd.roads:
        if r["id"] in drop:
            continue
        t = dict(r["tags"])
        t.update(road_ov.get(str(r["id"]), {}).get("tags", {}))
        run = []
        for nid, la, lo in r["nodes"]:
            x, n = ll_to_local(la, lo)
            if inside(x, n):
                run.append((nid, x, n))
            else:
                if len(run) >= 2:
                    ways.append(make_way(r["id"], t, run))
                run = []
        if len(run) >= 2:
            ways.append(make_way(r["id"], t, run))

    # 3. heights. ground ways: DEM profile, smoothed; junction nodes averaged
    node_use = defaultdict(list)  # node id -> [(way idx, pos)]
    for wi, w in enumerate(ways):
        for k, nid in enumerate(w["nids"]):
            node_use[nid].append(wi)
    ground_node_h = defaultdict(list)
    for w in ways:
        if w["bridge"] or w["tunnel"]:
            continue
        pts, orig = resample([(x, n, 0.0) for x, n in w["xy"]], 4.0)
        P = np.array(pts)
        d = np.concatenate([[0], np.cumsum(np.hypot(np.diff(P[:, 0]), np.diff(P[:, 1])))])
        hs = smooth_profile(d, sample_grid(G, P[:, 0], P[:, 1]), SMOOTH_SIGMA.get(w["class"], 6.0))
        w["_dense"] = (P, d, hs, orig)
        oi = [i for i, o in enumerate(orig) if o]
        for k, i in enumerate(oi):
            ground_node_h[w["nids"][k]].append(float(hs[i]))
    node_h = {nid: float(np.mean(v)) for nid, v in ground_node_h.items()}

    # bridges + tunnels: harmonic (length-weighted) interpolation between anchor nodes,
    # with OSM layer order enforced where decks overlap (e.g. the double-deck Fort Pitt Bridge).
    syn = [-1]
    for w in ways:  # densify elevated ways (synthetic node ids < 0) so constraints also hold mid-span
        if w["bridge"] or w["tunnel"]:
            nids, xy = [w["nids"][0]], [w["xy"][0]]
            for k in range(1, len(w["nids"])):
                a, b = w["xy"][k - 1], w["xy"][k]
                m = int(math.dist(a, b) // 10)
                for q in range(1, m + 1):
                    t = q / (m + 1)
                    nids.append(syn[0]); syn[0] -= 1
                    xy.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
                nids.append(w["nids"][k]); xy.append(b)
            w["nids"], w["xy"] = nids, xy
    elev_nodes, edges = set(), []
    for w in ways:
        if w["bridge"] or w["tunnel"]:
            for k in range(len(w["nids"]) - 1):
                a, b = w["nids"][k], w["nids"][k + 1]
                L = max(0.5, math.dist(w["xy"][k], w["xy"][k + 1]))
                edges.append((a, b, 1.0 / L))
                elev_nodes.update((a, b))
    nid_xy = {}
    for w in ways:
        for nid, xy in zip(w["nids"], w["xy"]):
            nid_xy[nid] = xy
    base_anchors = {}
    deg = defaultdict(int)
    for a, b, _ in edges:
        deg[a] += 1
        deg[b] += 1
    for nid in elev_nodes:
        if nid in node_h:
            base_anchors[nid] = node_h[nid]
        elif deg[nid] == 1:  # dead end (usually clipped at bbox edge)
            base_anchors[nid] = float(sample_grid(G, [nid_xy[nid][0]], [nid_xy[nid][1]])[0])

    def solve(anchors):
        hh = dict(node_h)
        free = [nid for nid in elev_nodes if nid not in anchors]
        fidx = {nid: i for i, nid in enumerate(free)}
        if free:
            Amat = lil_matrix((len(free), len(free)))
            bvec = np.zeros(len(free))
            for a, b, wgt in edges:
                for u, v in ((a, b), (b, a)):
                    if u in fidx:
                        i = fidx[u]
                        Amat[i, i] += wgt
                        if v in fidx:
                            Amat[i, fidx[v]] -= wgt
                        else:
                            bvec[i] += wgt * anchors[v]
            for nid, i in fidx.items():  # components without anchors: tie weakly to DEM
                Amat[i, i] += 1e-6
                bvec[i] += 1e-6 * float(sample_grid(G, [nid_xy[nid][0]], [nid_xy[nid][1]])[0])
            sol = spsolve(Amat.tocsr(), bvec)
            for nid, i in fidx.items():
                hh[nid] = float(sol[i])
        for nid, v in anchors.items():
            hh[nid] = v
        return hh

    # segment index of every road for overlap tests
    segs = []  # (way idx, k)
    sgrid = defaultdict(list)
    for wi, w in enumerate(ways):
        for k in range(len(w["nids"]) - 1):
            a, b = w["xy"][k], w["xy"][k + 1]
            si = len(segs); segs.append((wi, k))
            for gx in range(int(min(a[0], b[0]) // 20) - 1, int(max(a[0], b[0]) // 20) + 2):
                for gy in range(int(min(a[1], b[1]) // 20) - 1, int(max(a[1], b[1]) // 20) + 2):
                    sgrid[(gx, gy)].append(si)
    way_nodes = [set(w["nids"]) for w in ways]
    anchors = dict(base_anchors)
    deck_fixes = 0
    for it in range(8):
        hh = solve(anchors)
        changed = 0
        for wi, w in enumerate(ways):
            if not (w["bridge"] or w["tunnel"]) or w["tunnel"]:
                continue
            for nid, (x, n) in zip(w["nids"], w["xy"]):
                need = None
                for si in sgrid.get((int(x // 20), int(n // 20)), ()):
                    wj, k = segs[si]
                    o = ways[wj]
                    if wj == wi or o["layer"] >= w["layer"] or o["tunnel"] or (way_nodes[wj] & way_nodes[wi]):
                        continue
                    a, b = o["xy"][k], o["xy"][k + 1]
                    ab = (b[0] - a[0], b[1] - a[1]); L2 = ab[0] ** 2 + ab[1] ** 2 or 1e-9
                    t = max(0.0, min(1.0, ((x - a[0]) * ab[0] + (n - a[1]) * ab[1]) / L2))
                    d = math.hypot(x - a[0] - t * ab[0], n - a[1] - t * ab[1])
                    if d > (w["width"] + o["width"]) / 2 - 0.5:
                        continue
                    ha, hb = hh.get(o["nids"][k]), hh.get(o["nids"][k + 1])
                    if ha is None or hb is None:
                        continue
                    req = ha + (hb - ha) * t + (6.0 if o["bridge"] else 5.0)
                    need = req if need is None else max(need, req)
                if need is not None and hh.get(nid, -1e9) < need - 0.05:
                    if nid in base_anchors and nid not in anchors:
                        continue
                    if nid in base_anchors and anchors.get(nid) == base_anchors[nid] and nid in node_h:
                        continue  # ground-anchored node: leave it (reported by validation)
                    anchors[nid] = need
                    changed += 1
        deck_fixes += changed
        if not changed:
            break
    node_h = hh
    print(f"[decks] layer-order constraints applied to {deck_fixes} nodes in {it + 1} passes")
    for nid, adj in road_ov.get("_node_height_offsets", {}).items():
        node_h[int(nid)] = node_h.get(int(nid), 0) + float(adj)

    # final dense polylines
    out_roads = []
    for w in ways:
        if w["bridge"] or w["tunnel"]:
            pts = [(x, n, node_h.get(nid, 0.0)) for (x, n), nid in zip(w["xy"], w["nids"])]
            dense, _ = resample(pts, 6.0)
            D = np.array(dense)
            dd = np.concatenate([[0], np.cumsum(np.hypot(np.diff(D[:, 0]), np.diff(D[:, 1])))])
            if len(D) > 3:
                sm = smooth_profile(dd, D[:, 2], SMOOTH_SIGMA.get(w["class"], 6.0) * 0.8)
                corr = np.interp(dd, [0, dd[-1]], [D[0, 2] - sm[0], D[-1, 2] - sm[-1]])
                D[:, 2] = sm + corr
                dense = [tuple(r) for r in D]
        else:
            P, d, hs, orig = w["_dense"]
            oi = [i for i, o in enumerate(orig) if o]
            corr = np.array([node_h[w["nids"][k]] - hs[i] for k, i in enumerate(oi)])
            hs = hs + np.interp(d, d[oi], corr)
            dense = [(P[i, 0], P[i, 1], hs[i]) for i in range(len(P))]
            dense = decimate(dense, 0.05, 20.0)
        flat = []
        for x, n, h in dense:
            flat += [round(x, 1), round(n, 1), round(h, 2)]
        out_roads.append({"id": w["id"], "n": w["name"], "c": w["class"], "o": w["oneway"], "l": w["lanes"],
                          "w": w["width"], "br": int(w["bridge"]), "tu": int(w["tunnel"]), "ly": w["layer"],
                          "bn": w["bridge_name"], "a": w["nids"][0], "b": w["nids"][-1], "p": flat})

    # 4. terrain: carve ground roads, cut tunnel portals, lower river beds
    h = G["h"].copy()
    flags = np.zeros(h.shape, np.uint8)
    water = h <= wl + 0.25
    flags[water] |= 1
    h[water] = np.minimum(h[water], wl - 3.0)
    best_d = np.full(h.shape, np.inf)
    target = np.full(h.shape, np.nan)
    hole_target = np.full(h.shape, np.inf)
    bridge_cut = np.full(h.shape, np.inf)
    tun_phys = np.full(h.shape, np.inf)
    road_ceiling = np.full(h.shape, np.inf)  # ground roads: terrain never above road - 0.25  # physics-only trench along tunnels (render terrain unchanged)  # where a hillside rises above a bridge deck (portals, abutments)
    cell = G["cell"]
    for r in out_roads:
        P = np.array(r["p"]).reshape(-1, 3)
        half = r["w"] / 2
        tunnel = r["tu"] == 1
        bridge = bool(r["br"]) and not tunnel
        reach = max(half + (6.0 if tunnel else 2.0 if bridge else 3.0), 1.45 * cell)
        for a, b in zip(P, P[1:]):
            lo_x, hi_x = min(a[0], b[0]) - reach, max(a[0], b[0]) + reach
            lo_n, hi_n = min(a[1], b[1]) - reach, max(a[1], b[1]) + reach
            i0, i1 = max(0, int((lo_x - xmin) / cell)), min(G["nx"] - 1, int((hi_x - xmin) / cell) + 1)
            j0, j1 = max(0, int((lo_n - nmin) / cell)), min(G["ny"] - 1, int((hi_n - nmin) / cell) + 1)
            if i1 < i0 or j1 < j0:
                continue
            gx = xmin + np.arange(i0, i1 + 1) * cell
            gn = nmin + np.arange(j0, j1 + 1) * cell
            GX, GN = np.meshgrid(gx, gn)
            ab = b[:2] - a[:2]
            L2 = max(1e-6, ab @ ab)
            t = np.clip(((GX - a[0]) * ab[0] + (GN - a[1]) * ab[1]) / L2, 0, 1)
            px, pn = a[0] + t * ab[0], a[1] + t * ab[1]
            dist = np.hypot(GX - px, GN - pn)
            ph = a[2] + t * (b[2] - a[2])
            sl = (slice(j0, j1 + 1), slice(i0, i1 + 1))
            if bridge:
                m = (dist <= reach) & (G["h"][sl] > ph - 1.2)
                bridge_cut[sl] = np.where(m, np.minimum(bridge_cut[sl], ph - 1.2), bridge_cut[sl])
                continue
            if tunnel:
                mt = dist <= half + 3.0
                tun_phys[sl] = np.where(mt, np.minimum(tun_phys[sl], ph - 2.5), tun_phys[sl])
                m = (dist <= reach) & (G["h"][sl] < ph + TUNNEL_CLEARANCE)
                hole_target[sl] = np.where(m, np.minimum(hole_target[sl], ph - 2.5), hole_target[sl])
                continue
            m2 = dist <= max(half + 0.4, 1.45 * cell)  # cap even where another road's carve raised the ground
            road_ceiling[sl] = np.where(m2, np.minimum(road_ceiling[sl], ph - 0.25), road_ceiling[sl])
            sd = dist - half  # signed distance outside the road edge
            m = (dist <= reach) & (sd < best_d[sl])
            best_d[sl] = np.where(m, sd, best_d[sl])
            target[sl] = np.where(m, ph, target[sl])
    road_cells = np.isfinite(best_d)
    # weight: 1 up to 0.5 m outside the road edge, fading to 0 at 3 m outside
    wgt = np.zeros(h.shape)
    wgt[road_cells] = np.clip(1 - (best_d[road_cells] - 0.5) / 2.5, 0, 1)
    carved = road_cells & ~water
    h[carved] = h[carved] * (1 - wgt[carved]) + (target[carved] - 0.25) * wgt[carved]
    flags[road_cells & (best_d <= 0.0) & ~water] |= 16  # inside a ground road: physics surface = road surface
    rc = np.isfinite(road_ceiling)
    h[rc] = np.minimum(h[rc], road_ceiling[rc])
    cut = np.isfinite(bridge_cut) & ((flags & 16) == 0)  # never dig a trough where a ground road meets a bridge
    h[cut] = np.minimum(h[cut], bridge_cut[cut])
    holes = np.isfinite(hole_target)
    flags[holes] |= 2
    h[holes] = np.minimum(h[holes], hole_target[holes])
    # 5/6 bridges and water are rendered from roads.json + meta.water_level

    # 7. buildings
    bov = ov.get("buildings", {})
    out_b, n_h = [], 0
    # OSM Simple 3D Buildings: an outline that contains building:parts is not drawn; the parts are.
    from shapely.strtree import STRtree
    from shapely.geometry import Point
    part_pts = [Point(*ll_to_local(*Polygon(b["ring"]).representative_point().coords[0])) for b in rd.buildings if b["part"]]
    tree = STRtree(part_pts) if part_pts else None
    n_skipped_outlines = 0
    from shapely.geometry import LineString
    from shapely.ops import unary_union
    corridors, corr_h = [], []
    for r in out_roads:
        if r["tu"]:
            continue
        P = np.array(r["p"]).reshape(-1, 3)
        if len(P) < 2:
            continue
        corridors.append(LineString(P[:, :2]).buffer(r["w"] / 2, cap_style=2, join_style=2))
        corr_h.append((float(P[:, 2].min()), float(P[:, 2].max())))
    ctree = STRtree(corridors)
    n_clipped = n_raised = 0
    OVER_ROAD = {"roof", "canopy", "carport", "bridge", "skywalk"}
    for b in rd.buildings:
        t = dict(b["tags"])
        t.update(bov.get(b["id"], {}).get("tags", {}))
        ring = [ll_to_local(la, lo) for la, lo in b["ring"]]
        if not any(inside(x, n) for x, n in ring):
            continue
        poly = Polygon(ring)
        if not poly.is_valid:
            poly = poly.buffer(0)
            if poly.geom_type != "Polygon":
                continue
        poly = poly.simplify(0.3)
        if poly.area < 12 and not b["part"]:
            continue
        if not b["part"] and tree is not None:
            hits = tree.query(poly, predicate="contains")
            if len(hits):
                n_skipped_outlines += 1
                continue
        # keep buildings out of the road: clip footprints; structures that mostly cover a road are lifted over it
        lift_to = None
        gh = float(sample_grid(G, [poly.centroid.x], [poly.centroid.y])[0])
        est_top = gh + (num(t.get("height")) or (num(t.get("building:levels")) or 3) * 3.3)
        hits = [i for i in ctree.query(poly) if corridors[i].intersects(poly)
                and corr_h[i][0] < est_top and corr_h[i][1] > gh - 3.0]
        if hits:
            road_union = unary_union([corridors[i] for i in hits])
            rest = poly.difference(road_union)
            if t.get("building") in OVER_ROAD or t.get("layer", "0").lstrip("-").isdigit() and int(t.get("layer", "0")) > 0 \
                    or rest.area < 0.4 * poly.area:
                lift_to = max(corr_h[i][1] for i in hits)
                n_raised += 1
            else:
                if rest.geom_type == "MultiPolygon":
                    rest = max(rest.geoms, key=lambda g: g.area)
                if rest.geom_type != "Polygon" or rest.area < 12:
                    continue
                poly = rest.simplify(0.3)
                n_clipped += 1
        coords = list(poly.exterior.coords)[:-1]
        if Polygon(coords).exterior.is_ccw is False:
            coords.reverse()
        cx, cn = poly.centroid.x, poly.centroid.y
        hs = sample_grid(G, [c[0] for c in coords] + [cx], [c[1] for c in coords] + [cn])
        if float(sample_grid(G, [cx], [cn])[0]) <= wl + 0.3:
            continue  # footprint in the river (barges, piers)
        height = num(t.get("height"))
        if height:
            n_h += 1
        elif num(t.get("building:levels")):
            height = num(t.get("building:levels")) * 3.3 + 1.0
            n_h += 1
        else:
            height = 7.5 if poly.area < 150 else 10.0
        min_h = num(t.get("min_height")) or ((num(t.get("building:min_level")) or 0) * 3.3)
        if min_h >= height:
            min_h = 0.0
        base = float(hs.min()) - 0.5
        if lift_to is not None:  # skywalk / canopy / structure over a street: start 5 m above the highest road under it
            min_h = max(min_h, lift_to + 5.0 - (base + 0.5))
            height = max(height, min_h + 3.5)
        # buildings over a tunnel cut (portal/ventilation buildings) sit on top of the portal, not in the road
        ci = np.clip(((np.array([c[0] for c in coords] + [cx]) - xmin) / cell).round().astype(int), 0, G["nx"] - 1)
        cj = np.clip(((np.array([c[1] for c in coords] + [cn]) - nmin) / cell).round().astype(int), 0, G["ny"] - 1)
        ht = hole_target[cj, ci]
        if np.isfinite(ht).any():
            base = max(base, float(ht[np.isfinite(ht)].max()) + 2.5 + TUNNEL_CLEARANCE)
            n_over_tunnel = locals().get("n_over_tunnel", 0)
        flat = []
        for x, n in coords:
            flat += [round(x, 1), round(n, 1)]
        out_b.append({"id": b["id"], "h": round(height, 1), "b": round(base, 2),
                      "mh": round(min_h, 1), "k": t.get("building") or "part", "nm": t.get("name"), "p": flat})

    # landcover: bit2 = paved (dense buildings), bit3 = green (parks, woods, grass). Unflagged = default grass/scrub.
    from rasterio import features
    from rasterio.transform import Affine
    from scipy.ndimage import uniform_filter
    tf = Affine(cell, 0, xmin - cell / 2, 0, cell, nmin - cell / 2)  # row j = north index
    shp = (G["ny"], G["nx"])
    bl = [Polygon(np.array(b["p"]).reshape(-1, 2)) for b in out_b if len(b["p"]) >= 6]
    bmask = features.rasterize(((g, 1) for g in bl if g.is_valid), out_shape=shp, transform=tf, fill=0, dtype="uint8") if bl else np.zeros(shp, np.uint8)
    density = uniform_filter(bmask.astype(np.float32), size=25)
    pl = []
    for ring in rd.paved:
        try:
            g = Polygon([ll_to_local(la, lo) for la, lo in ring])
            pl.append(g if g.is_valid else g.buffer(0))
        except Exception:
            pass
    pmask = features.rasterize(((g, 1) for g in pl if not g.is_empty), out_shape=shp, transform=tf, fill=0, dtype="uint8") if pl else np.zeros(shp, np.uint8)
    sidewalk = road_cells & (best_d <= 3.5) & (density > 0.04)
    paved = (density > 0.12) | (bmask == 1) | (pmask == 1) | sidewalk
    gl = []
    for ring in rd.green:
        try:
            g = Polygon([ll_to_local(la, lo) for la, lo in ring])
            gl.append(g if g.is_valid else g.buffer(0))
        except Exception:
            pass
    gmask = features.rasterize(((g, 1) for g in gl if not g.is_empty), out_shape=shp, transform=tf, fill=0, dtype="uint8") if gl else np.zeros(shp, np.uint8)
    flags[paved & ~water] |= 4
    flags[(gmask == 1) & ~water & (bmask == 0)] |= 8
    print(f"[landcover] paved {np.mean(flags & 4 > 0):.1%}, green {np.mean(flags & 8 > 0):.1%} of cells ({len(gl)} green areas)")

    # spawn
    spawn = find_spawn(out_roads, ov)
    # write
    hmin = float(np.floor(h.min()))
    q = np.clip(np.round((h - hmin) / H_QUANT), 0, 65535).astype("<u2")
    q.tofile(os.path.join(args.out, "terrain.bin"))
    tp = np.isfinite(tun_phys) & (tun_phys < h)
    idx = np.flatnonzero(tp.ravel()).astype("<u4")
    tq = np.clip(np.round((tun_phys.ravel()[idx] - hmin) / H_QUANT), 0, 65535).astype("<u2")
    with open(os.path.join(args.out, "terrain_tunnels.bin"), "wb") as fh:
        fh.write(np.array([idx.size], "<u4").tobytes()); fh.write(idx.tobytes()); fh.write(tq.tobytes())
    print(f"[tunnels] physics trench cells: {idx.size}")
    flags.tofile(os.path.join(args.out, "terrain_flags.bin"))
    json.dump(out_roads, open(os.path.join(args.out, "roads.json"), "w"), separators=(",", ":"))
    json.dump(out_b, open(os.path.join(args.out, "buildings.json"), "w"), separators=(",", ":"))
    sig = [[round(v, 1) for v in ll_to_local(la, lo)] for _, la, lo in rd.signals]
    meta = {"origin": {"lat": ORIGIN_LAT, "lon": ORIGIN_LON}, "bbox": bbox,
            "grid": {"x0": xmin, "n0": nmin, "nx": G["nx"], "ny": G["ny"], "cell": cell, "hmin": hmin, "q": H_QUANT},
            "water_level": wl, "spawn": spawn, "signals": sig, "sources": src,
            "attribution": "Map data © OpenStreetMap contributors (ODbL). Elevation: USGS 3DEP (public domain)."}
    json.dump(meta, open(os.path.join(args.out, "meta.json"), "w"), indent=1)

    # 10. validation
    rep = validate(out_roads, out_b, n_h, G, wl, spawn, xmax - xmin, nmax - nmin)
    # driveability: final terrain must not rise above any non-tunnel road surface (it blocks the car)
    Gf = dict(G); Gf["h"] = h
    blocked = []
    for r in out_roads:
        if r["tu"]:
            continue
        P = np.array(r["p"]).reshape(-1, 3)
        over = sample_grid(Gf, P[:, 0], P[:, 1]) - P[:, 2]
        k = int(np.argmax(over))
        if over[k] > 0.3:
            blocked.append(f"terrain {over[k]:.1f} m above '{r['n'] or r['c']}' (way {r['id']}) at x={P[k,0]:.0f} n={P[k,1]:.0f}")
    rep["terrain_above_road"] = len(blocked)
    rep["issues"] = blocked[:30] + rep["issues"]
    rep["issue_count"] += len(blocked)
    rep["build_seconds"] = round(time.time() - t0, 1)
    rep["outlines_replaced_by_parts"] = n_skipped_outlines
    rep["buildings_clipped_from_roads"] = n_clipped
    rep["buildings_lifted_over_roads"] = n_raised
    json.dump(rep, open(os.path.join(args.out, "report.json"), "w"), indent=1)
    print(json.dumps(rep, indent=1))
    sizes = {f: os.path.getsize(os.path.join(args.out, f)) for f in os.listdir(args.out)}
    print("[out] " + ", ".join(f"{k} {v/1e6:.2f} MB" for k, v in sorted(sizes.items())))


def make_way(wid, t, run):
    hw = t["highway"]
    two, one, lane_w, extra, _ = ROAD_CLASSES[hw]
    ow = t.get("oneway")
    oneway = 1 if ow in ("yes", "true", "1") else -1 if ow == "-1" else 0
    if ow is None and (hw in ("motorway", "motorway_link") or t.get("junction") in ("roundabout", "circular")):
        oneway = 1
    nids = [r[0] for r in run]
    xy = [(r[1], r[2]) for r in run]
    if oneway == -1:
        nids.reverse(); xy.reverse(); oneway = 1
    lanes = int(num(t.get("lanes"), 0) or 0) or (one if oneway else two)
    width = num(t.get("width")) or lanes * lane_w + extra
    layer = int(num(t.get("layer"), 0) or 0) if not str(t.get("layer", "0")).startswith("-") else -int(num(t.get("layer")[1:], 1))
    return {"id": wid, "name": t.get("name") or t.get("ref") or "", "class": hw, "oneway": oneway, "lanes": lanes,
            "width": round(min(width, 22.0), 1), "bridge": t.get("bridge") not in (None, "no"),
            "tunnel": t.get("tunnel") not in (None, "no", "building_passage"), "layer": layer,
            "bridge_name": t.get("bridge:name") or t.get("tunnel:name") or "", "nids": nids, "xy": xy,
            "oneway_": oneway}


def decimate(pts, tol_h, max_seg):
    """Drop interior points that are collinear in plan (and height) to within tol."""
    if len(pts) <= 2:
        return pts
    out = [pts[0]]
    for i in range(1, len(pts) - 1):
        a, b, c = out[-1], pts[i], pts[i + 1]
        seg = math.dist(a[:2], c[:2])
        if seg > max_seg:
            out.append(b); continue
        t = math.dist(a[:2], b[:2]) / max(seg, 1e-6)
        dx = (a[0] + (c[0] - a[0]) * t) - b[0]
        dn = (a[1] + (c[1] - a[1]) * t) - b[1]
        dh = (a[2] + (c[2] - a[2]) * t) - b[2]
        if math.hypot(dx, dn) > 0.15 or abs(dh) > tol_h:
            out.append(b)
    out.append(pts[-1])
    return out


def find_spawn(roads, ov):
    if "spawn" in ov:
        s = ov["spawn"]
        x, n = ll_to_local(s["lat"], s["lon"])
        return {"x": round(x, 1), "n": round(n, 1), "heading": s.get("heading_deg", 0), "source": "override"}
    best = None
    for r in roads:
        label = (r["n"] + " " + r["bn"]).lower()
        if r["tu"] and "fort pitt" in label and r["o"] == 1:
            P = np.array(r["p"]).reshape(-1, 3)
            if P[-1, 1] - P[0, 1] > 0 and P[-1, 0] - P[0, 0] > 0:  # heading NE = inbound to Downtown
                L = np.concatenate([[0], np.cumsum(np.hypot(np.diff(P[:, 0]), np.diff(P[:, 1])))])
                if best is None or L[-1] > best[1]:
                    best = (P, L[-1], L)
    if best is not None:
        P, total, L = best
        s = max(0.0, total - 90.0)
        k = int(np.searchsorted(L, s))
        k = min(max(k, 1), len(P) - 1)
        dx, dn = P[k, 0] - P[k - 1, 0], P[k, 1] - P[k - 1, 1]
        hd = (math.degrees(math.atan2(dx, dn)) + 360) % 360
        return {"x": float(P[k, 0]), "n": float(P[k, 1]), "heading": round(hd, 1), "source": "fort_pitt_tunnel_inbound"}
    # fallback: biggest road nearest origin
    r = min(roads, key=lambda r: math.hypot(r["p"][0], r["p"][1]) - ROAD_CLASSES[r["c"]][4] * 50)
    P = np.array(r["p"]).reshape(-1, 3)
    hd = (math.degrees(math.atan2(P[1, 0] - P[0, 0], P[1, 1] - P[0, 1])) + 360) % 360
    return {"x": float(P[0, 0]), "n": float(P[0, 1]), "heading": round(hd, 1), "source": "fallback_near_origin"}


def validate(roads, blds, n_h, G, wl, spawn, w_m, h_m):
    km = defaultdict(float)
    issues, max_grade = [], 0.0
    for r in roads:
        P = np.array(r["p"]).reshape(-1, 3)
        seg = np.hypot(np.diff(P[:, 0]), np.diff(P[:, 1]))
        km[r["c"]] += seg.sum() / 1000
        if not r["br"] and not r["tu"]:
            ok = seg > 8
            if ok.any():
                g = np.abs(np.diff(P[:, 2]))[ok] / seg[ok]
                gm = float(g.max())
                max_grade = max(max_grade, gm)
                if gm > 0.35:
                    issues.append(f"grade {gm:.0%} on '{r['n']}' (way {r['id']}) - check DEM/bridge tags")
        if r["br"]:
            ground = sample_grid(G, P[:, 0], P[:, 1])
            over_water = ground <= wl + 0.5
            if over_water.any():
                clr = float((P[over_water, 2] - wl).min())
                if clr < 8:
                    issues.append(f"bridge '{r['n'] or r['bn']}' (way {r['id']}) only {clr:.1f} m above water")
        if (P[:, 2] < wl - 0.5).any() and not r["tu"]:
            issues.append(f"road '{r['n']}' (way {r['id']}) dips below river level")
    named = sum(1 for r in roads if r["n"])
    return {"area_km2": round(w_m * h_m / 1e6, 2), "extent_m": [round(w_m), round(h_m)],
            "road_ways": len(roads), "road_km_by_class": {k: round(v, 2) for k, v in sorted(km.items(), key=lambda kv: -kv[1])},
            "road_km_total": round(sum(km.values()), 1), "named_ways_pct": round(100 * named / max(1, len(roads)), 1),
            "oneway_ways": sum(r["o"] for r in roads), "bridge_ways": sum(r["br"] for r in roads),
            "tunnel_ways": sum(r["tu"] for r in roads), "buildings": len(blds),
            "buildings_with_height_pct": round(100 * n_h / max(1, len(blds)), 1), "max_ground_grade_pct": round(100 * max_grade, 1),
            "water_level_m": wl, "spawn": spawn, "issues": issues[:60], "issue_count": len(issues)}


def sha1(p):
    hsh = hashlib.sha1()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            hsh.update(chunk)
    return hsh.hexdigest()[:12]


if __name__ == "__main__":
    main()
