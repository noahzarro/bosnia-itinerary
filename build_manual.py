#!/usr/bin/env python3
"""Builds manual/<name>.json (stops with coordinates + track polyline) from manual/<name>.src.json.

mode "rail" (default): station coordinates and track geometry come from OpenStreetMap via Overpass; the polyline
is the shortest path over railway=rail ways between consecutive stops (not the exact operated route).
mode "road": stops carry explicit "coord": [lon, lat]; the polyline is a driving route from the public OSRM
server (OpenStreetMap road data) through the stops.
Usage: build_manual.py manual/zrs-6425.src.json
"""
import heapq, json, math, subprocess, sys
from pathlib import Path

ENDPOINTS = ["https://overpass.kumi.systems/api/interpreter", "https://overpass-api.de/api/interpreter"]


def overpass(q):
    for url in ENDPOINTS:
        out = subprocess.run(["curl", "-s", "-m", "180", "-A", "bosnia-itinerary/1.0", "--data-urlencode", "data=" + q, url],
                             capture_output=True, text=True).stdout
        try:
            return json.loads(out)
        except ValueError:
            continue
    sys.exit("Overpass unavailable")


def dist(a, b):
    dx = (a[0] - b[0]) * math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot(dx, a[1] - b[1]) * 111320


def road_route(stops):
    pts = ";".join(f"{s['coord'][0]},{s['coord'][1]}" for s in stops)
    out = subprocess.run(["curl", "-s", "-m", "60", f"https://router.project-osrm.org/route/v1/driving/{pts}?overview=full&geometries=geojson"],
                         capture_output=True, text=True).stdout
    r = json.loads(out)
    if r.get("code") != "Ok":
        sys.exit(f"OSRM failed: {out[:200]}")
    route = r["routes"][0]
    line = route["geometry"]["coordinates"]
    step = max(1, len(line) // 1500)
    line = line[::step] + ([line[-1]] if (len(line) - 1) % step else [])
    return [[round(x, 5), round(y, 5)] for x, y in line], route["distance"] / 1000, route["duration"] / 60


def main(src_path):
    src_path = Path(src_path)
    src = json.loads(src_path.read_text())
    if src.get("mode") == "road":
        line, km, minutes = road_route(src["stops"])
        out = {**{k: v for k, v in src.items() if k != "stops"}, "stops": src["stops"], "line": line,
               "routeKm": round(km), "driveMin": round(minutes)}
        dest = src_path.with_name(src_path.name.replace(".src.json", ".json"))
        dest.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
        print(f"wrote {dest} - road route {km:.0f} km, {minutes / 60:.1f} h driving, {len(line)} points")
        return
    names = "|".join(s["osm"] for s in src["stops"])
    st = overpass(f'[out:json][timeout:90];node["railway"~"^(station|halt)$"]["name"~"^({names})$"](42.5,15.5,45.5,19.5);out body;')
    by_name = {}
    for e in st["elements"]:
        by_name.setdefault(e["tags"]["name"], []).append((e["lon"], e["lat"]))
    lons = [c[0] for v in by_name.values() for c in v]; lats = [c[1] for v in by_name.values() for c in v]
    bbox = f"{min(lats) - .25},{min(lons) - .25},{max(lats) + .25},{max(lons) + .25}"
    ways = overpass(f'[out:json][timeout:120];way["railway"="rail"]["service"!~"."]({bbox});out geom;')["elements"]

    graph, pos = {}, {}
    for w in ways:
        g = w["geometry"]
        for a, b, n1, n2 in zip(g, g[1:], w["nodes"], w["nodes"][1:]):
            pos[n1], pos[n2] = (a["lon"], a["lat"]), (b["lon"], b["lat"])
            d = dist(pos[n1], pos[n2])
            graph.setdefault(n1, []).append((n2, d)); graph.setdefault(n2, []).append((n1, d))

    def nearest(c):
        return min(pos, key=lambda n: dist(pos[n], c))

    # first/last stop are fixed; pick the station object closest to the corridor for ambiguous names
    stops = []
    prev = None
    for s in src["stops"]:
        cands = by_name.get(s["osm"])
        if not cands:
            sys.exit(f"no OSM station for {s['osm']}")
        c = min(cands, key=lambda c: dist(c, prev)) if prev else cands[0]
        prev = c
        stops.append({**{k: v for k, v in s.items() if k != "osm"}, "coord": [round(c[0], 5), round(c[1], 5)]})

    def path(a, b):
        dd, prv, pq = {a: 0}, {}, [(0, a)]
        while pq:
            d, n = heapq.heappop(pq)
            if n == b: break
            if d > dd[n]: continue
            for m, w in graph.get(n, []):
                if d + w < dd.get(m, 1e18):
                    dd[m], prv[m] = d + w, n; heapq.heappush(pq, (d + w, m))
        if b not in prv and a != b:
            return None
        out, n = [b], b
        while n != a: n = prv[n]; out.append(n)
        return out[::-1]

    coords, last_node = [], None
    for s1, s2 in zip(stops, stops[1:]):
        a, b = nearest(s1["coord"]), nearest(s2["coord"])
        p = path(a, b)
        if p is None:
            print(f"warn: no track path {s1['name']} -> {s2['name']}, straight line", file=sys.stderr)
            seg = [s1["coord"], s2["coord"]]
        else:
            seg = [list(pos[n]) for n in p]
        coords += seg if not coords else seg[1:]
    coords[0], coords[-1] = stops[0]["coord"], stops[-1]["coord"]
    # drop duplicate points, round
    line, lastc = [], None
    for c in coords:
        c = [round(c[0], 5), round(c[1], 5)]
        if c != lastc: line.append(c); lastc = c
    out = {**{k: v for k, v in src.items() if k != "stops"}, "stops": stops, "line": line}
    dest = src_path.with_name(src_path.name.replace(".src.json", ".json"))
    dest.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    km = sum(dist(a, b) for a, b in zip(line, line[1:])) / 1000
    print(f"wrote {dest} - {len(stops)} stops, {len(line)} points, {km:.1f} km")


if __name__ == "__main__":
    main(sys.argv[1])
