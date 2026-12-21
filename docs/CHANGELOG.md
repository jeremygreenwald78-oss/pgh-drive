# Changelog

## 0.1.0 build #1: real Pittsburgh (2026-12-21, 13:45)
Data: OSM Overpass extract 2026-12-21T18:07Z (33 MB) + USGS 3DEP exportImage 2000x1700 (2.5e-5° ≈ 2.1 m pixels).
Pipeline (7 s): 2,586 road ways / 283.8 km, 1,133 one-way ways, 232 bridge ways, 30 tunnel ways, 8,421 buildings
(25 outlines replaced by building:parts), 325 traffic signals, river level 216.35 m (18.7% of the map), max ground grade 35%.
Spawn found automatically: inbound Penn-Lincoln Parkway West in the Fort Pitt Tunnel, heading 55°.
Download: 1.8 MB gz code + 1.9 MB gz city data.

Fixed on real data:
- Chase camera jumped onto the hilltop when the car was in a tunnel.
- Fort Pitt Tunnel portal blocked by a building over the cut; buildings over tunnel cuts now sit above the portal.
- OSM building:part support (BNY Mellon, Oxford Centre, Two PNC, Fifth Avenue Place, Koppers spire via min_height).
- Land cover: paved where buildings are dense or OSM says commercial/retail/industrial/railway/parking, green for parks/woods/grass.

Open data issues (from report.json):
- Bridge decks are straight lines between abutments, so the Three Sisters, the David McCullough (16th St) Bridge, I-279 and Parkway East
  bridges show 6.8-7.8 m above the river. Real decks are cambered. Fix in v1 with National Bridge Inventory clearances (no guessing).
- Heinz Street shows a 35% grade; check against the DEM/retaining walls.

## 0.1.0-dev (2026-12-21, 11:10)
- Starter: pipeline v0, terrain/roads/bridges/tunnels/buildings, hatchback physics, chase cam, minimap, share links, Pages deploy.
