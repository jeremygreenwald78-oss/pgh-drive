"""Local game coordinates for Pittsburgh.

Game frame: metres EAST (x) and NORTH (n) from a fixed origin at the Point State Park
fountain, and UP = orthometric elevation in metres (NAVD88, as in the USGS DEM).
Projection: WGS84 ellipsoid, x = dLon * N(lat) * cos(lat), n = M(lat) - M(lat0)
(exact along parallels and meridians; < 0.05% distortion across the 12 km map).
The same formulas live in src/geo.ts so pipeline and game always agree.
"""
import math

A = 6378137.0
F = 1 / 298.257223563
E2 = F * (2 - F)
ORIGIN_LAT = 40.44170   # Point State Park fountain [VERIFY: any fixed point works]
ORIGIN_LON = -80.01240

_e4, _e6 = E2 * E2, E2 ** 3
_C0 = 1 - E2 / 4 - 3 * _e4 / 64 - 5 * _e6 / 256
_C2 = 3 * E2 / 8 + 3 * _e4 / 32 + 45 * _e6 / 1024
_C4 = 15 * _e4 / 256 + 45 * _e6 / 1024
_C6 = 35 * _e6 / 3072


def _merid(phi):
    return A * (_C0 * phi - _C2 * math.sin(2 * phi) + _C4 * math.sin(4 * phi) - _C6 * math.sin(6 * phi))


def _N(phi):
    return A / math.sqrt(1 - E2 * math.sin(phi) ** 2)


_M0 = _merid(math.radians(ORIGIN_LAT))


def ll_to_local(lat, lon):
    phi = math.radians(lat)
    x = math.radians(lon - ORIGIN_LON) * _N(phi) * math.cos(phi)
    n = _merid(phi) - _M0
    return x, n


def local_to_ll(x, n):
    target = n + _M0
    phi = math.radians(ORIGIN_LAT)
    for _ in range(4):
        s = math.sin(phi)
        dM = A * (1 - E2) / (1 - E2 * s * s) ** 1.5
        phi -= (_merid(phi) - target) / dM
    lon = ORIGIN_LON + math.degrees(x / (_N(phi) * math.cos(phi)))
    return math.degrees(phi), lon


if __name__ == "__main__":
    for lat, lon in [(40.40, -80.04), (40.49, -79.89), (40.4417, -80.0124)]:
        x, n = ll_to_local(lat, lon)
        la, lo = local_to_ll(x, n)
        print(f"{lat},{lon} -> x={x:.2f} n={n:.2f} -> {la:.8f},{lo:.8f}")
