#!/usr/bin/env python3
"""Builds data.js from the SBB mobile backend (MobServ).

Entries with "manual": "manual/x.json" (built by build_manual.py from a hand-written timetable + OSM tracks)
are used as they are. "split": [ids] splits a trip with changes into one segment per ride leg.
Every other entry mirrors the parameters of an sbb.ch connection URL
(stops, day, time, moment, trip=<page>_<index>). For every entry this script calls

  GET /api/timetable/v2/places                       resolve stop names
  GET /api/timetable/v2/trips                        connection search (timetable)
  GET /api/timetable/v2/trips/{id}/itineraries/{n}   all stops of a ride leg
  GET /api/geo/v2/trips/{id}/polyline?geoRouteId=    GeoJSON polyline + stops

and writes everything into data.js (a <script>, so no CORS when opening index.html).

Requires network access to active.vnext.app.sbb.ch and the sbb-android repo
(or SBB_API_KEY) for the HMAC key MobServ expects.

Usage: fetch_data.py [config.json] [out.js]
"""
import base64
import datetime
import hashlib
import hmac
import json
import os
import re
import subprocess
import sys
import urllib.parse
from pathlib import Path

HERE = Path(__file__).parent
BASE = "https://active.vnext.app.sbb.ch"
USER_AGENT = "SBBmobile/12.63.0 Android/14 (Google;Pixel 7)"
APP_TOKEN = "0b8d7c5e-3a41-4f6b-9a52-7d1e2c3b4a69"  # random UUID, the app generates one per install
KEY_FILE = Path.home() / "AndroidStudioProjects/sbb-android/Common/src/main/java/ch/sbb/mobile/android/vnext/common/backend/SecretKeyHolder.kt"


def load_key() -> bytes:
    if os.environ.get("SBB_API_KEY"):
        return os.environ["SBB_API_KEY"].encode()
    src = KEY_FILE.read_text()
    raw = re.search(r'const val KEY = "(.*)"\s*$', src, re.M).group(1)
    return re.sub(r"\\(.)", r"\1", raw).encode()


KEY = load_key()


def get(path, params=None):
    date = datetime.date.today().isoformat()
    sig = base64.b64encode(hmac.new(KEY, (path + date).encode(), hashlib.sha1).digest()).decode()
    url = BASE + path + ("?" + urllib.parse.urlencode(params) if params else "")
    out = subprocess.run(
        ["curl", "-sk", "-m", "60", "-w", "\n%{http_code}", url,
         "-H", f"X-API-AUTHORIZATION: {sig}", "-H", f"X-API-DATE: {date}",
         "-H", f"X-APP-TOKEN: {APP_TOKEN}", "-H", f"User-Agent: {USER_AGENT}",
         "-H", "Accept-Language: en", "-H", "USE-CASE: TIMETABLE"],
        capture_output=True, text=True, check=True).stdout
    body, code = out.rsplit("\n", 1)
    if code != "200":
        sys.exit(f"HTTP {code} for {path}\n{body[:300]}")
    return json.loads(body)


def parse_stop(token):
    name, _, ident = token.replace("+", " ").rpartition("_I")
    return name, ident


def search_trip(entry):
    dep_name, dep_id = parse_stop(entry["from"])
    arr_name, arr_id = parse_stop(entry["to"])
    time = entry["time"].replace("_", ":")
    res = get("/api/timetable/v2/trips", {
        "departureReference": dep_id, "departureName": dep_name,
        "arrivalReference": arr_id, "arrivalName": arr_name,
        "searchDate": entry["day"], "searchTime": time,
        "searchDateTimeType": "ARRIVAL" if entry.get("moment") == "arr" else "DEPARTURE",
    })
    return res["trips"][entry.get("trip", 0)]


def stop_row(c):
    dep, arr = c.get("departureTime"), c.get("arrivalTime")
    return {
        "name": c["displayName"],
        "arr": arr and arr["displayTime"],
        "dep": dep and dep["displayTime"],
        "platform": (c.get("quay") or {}).get("name"),
        "notes": c.get("stopTextDetails") or [],
    }


def build_segment(entry):
    trip = search_trip(entry)
    tid, geo_id = trip["meta"]["id"], trip["meta"].get("geoRouteId")
    s, h = trip["summary"], trip["header"]
    legs = []
    for leg in trip["detail"]["legs"]:
        key = leg["rokasLegIdentifier"]
        if leg["type"] != "PtRideLeg":
            legs.append({"type": "change", "key": key, "label": leg.get("displayName", "Change")})
            continue
        itin = get("/" + leg["itineraryPath"])
        stops = [stop_row(c) for c in itin["content"] if c["type"] == "PHYSICAL_STOP"]
        td = leg["firstTransportDesignation"]
        dep, arr = leg["departureStopPoint"], leg["arrivalStopPoint"]
        legs.append({
            "type": "ride", "key": key,
            "product": td["transportDisplayName"], "number": td.get("transportExtraInfo"),
            "insignia": td.get("transportInsigniaIcon"), "vehicleIcon": td.get("vehicleIcon"),
            "marketingName": leg.get("marketingName"), "direction": leg.get("direction"),
            "from": dep["displayName"], "to": arr["displayName"],
            "dep": dep["departureTime"]["displayTime"], "arr": arr["arrivalTime"]["displayTime"],
            "depAt": dep["departureTime"]["timeAimed"], "arrAt": arr["arrivalTime"]["timeAimed"],
            "depPlatform": (dep.get("quay") or {}).get("name"),
            "arrPlatform": (arr.get("quay") or {}).get("name"),
            "attributes": leg.get("serviceAttributeIcons", []),
            "stops": stops,
        })
    legend = {i["icon"]: i["localizedDescription"] for i in trip["detail"].get("legend", {}).get("others", [])}

    geo = {"lines": [], "stops": []}
    if geo_id:
        poly = get(f"/api/geo/v2/trips/{tid}/polyline", {"geoRouteId": geo_id})
        for f in poly["features"]:
            p, g = f["properties"], f["geometry"]
            if g["type"] == "LineString" and p.get("generalization") == 0:
                geo["lines"].append({"leg": p["legId"], "coords": [[round(x, 5), round(y, 5)] for x, y in g["coordinates"]]})
            elif g["type"] == "Point" and p.get("type") == "place":
                geo["stops"].append({"leg": p.get("legId"), "name": p.get("stopPlaceName") or p.get("label"),
                                     "kind": p.get("placeType"), "coord": [round(c, 5) for c in g["coordinates"]]})
    return {
        "id": entry.get("id") or f"{entry['day']}-{len(tid) % 97}",
        "title": entry.get("title"),
        "from": s["departureDisplayName"], "to": s["arrivalDisplayName"],
        "depAt": s["departureAnchor"]["timeAimed"], "arrAt": s["arrivalAnchor"]["timeAimed"],
        "dep": h["departureDisplayTime"], "arr": h["arrivalDisplayTime"],
        "durationMin": s["duration"]["durationInMinutes"], "duration": s["duration"]["localizedLabel"],
        "changes": sum(1 for l in legs if l["type"] == "change"),
        "legend": legend, "legs": legs, "geo": geo,
        "url": entry.get("url"), "linkLabel": "Open on sbb.ch",
    }


def shift_segment(seg, n):
    """Moves a built segment by whole days (same trains/times, other date)."""
    import datetime as dt
    mv = lambda iso: (dt.datetime.fromisoformat(iso) + dt.timedelta(days=n)).isoformat()
    seg["depAt"], seg["arrAt"] = mv(seg["depAt"]), mv(seg["arrAt"])
    for l in seg["legs"]:
        if l.get("depAt"): l["depAt"] = mv(l["depAt"])
        if l.get("arrAt"): l["arrAt"] = mv(l["arrAt"])


def split_trip(seg, ids):
    """Splits a trip with changes into one segment per ride leg (same link, geometry and stops per leg)."""
    import datetime as dt
    rides = [l for l in seg["legs"] if l["type"] == "ride"]
    if len(rides) != len(ids):
        sys.exit(f"split: {seg['id']} has {len(rides)} ride legs, got {len(ids)} ids")
    parts = []
    for sid, leg in zip(ids, rides):
        stops = [dict(s) for s in seg["geo"]["stops"] if s["leg"] == leg["key"]]
        for k, s in enumerate(stops):
            s["kind"] = "origin" if k == 0 else "destination" if k == len(stops) - 1 else "middle"
        dur = round((dt.datetime.fromisoformat(leg["arrAt"]) - dt.datetime.fromisoformat(leg["depAt"])).total_seconds() / 60)
        parts.append({
            **seg, "id": sid, "title": f"{leg['from']} → {leg['to']}", "from": leg["from"], "to": leg["to"],
            "depAt": leg["depAt"], "arrAt": leg["arrAt"], "dep": leg["dep"], "arr": leg["arr"],
            "durationMin": dur, "duration": f"{dur // 60} h {dur % 60} min", "changes": 0,
            "legs": [leg], "geo": {"lines": [l for l in seg["geo"]["lines"] if l["leg"] == leg["key"]], "stops": stops},
        })
    return parts


def build_manual_segment(entry):
    """Segment without SBB data, built by build_manual.py (timetable written by hand + OSM geometry)."""
    import datetime as dt
    m = json.loads((HERE / entry["manual"]).read_text())
    stops = m["stops"]
    first, final = stops[0], stops[-1]
    at = lambda day, t: f"{day}T{t}:00{m['tz']}"
    dep_at, arr_at = at(m["day"], first["dep"]), at(m.get("arrDay", m["day"]), final["arr"])
    dur = round((dt.datetime.fromisoformat(arr_at) - dt.datetime.fromisoformat(dep_at)).total_seconds() / 60)
    d, h, mi = dur // 1440, dur % 1440 // 60, dur % 60
    duration = " ".join(p for p in [d and f"{d} d", h and f"{h} h", mi and not d and f"{mi} min"] if p) or "0 min"
    note = m.get("note")
    if m.get("routeKm"):
        drive = f"{m['driveMin'] // 60} h {m['driveMin'] % 60} min"
        note = " ".join(x for x in [note, f"Driving route {m['routeKm']} km, about {drive} (OpenStreetMap / OSRM)."] if x)
    leg = {
        "type": "ride", "key": "0", "product": m["product"], "number": m.get("number"), "insignia": None,
        "vehicleIcon": m.get("vehicleIcon", "train-right"), "marketingName": m.get("operator"), "direction": final["name"],
        "from": first["name"], "to": final["name"], "dep": first["dep"], "arr": final["arr"],
        "depAt": dep_at, "arrAt": arr_at, "depPlatform": None, "arrPlatform": None, "attributes": [],
        "stops": [{"name": s["name"], "arr": s.get("arr"), "dep": s.get("dep"), "platform": None, "notes": []} for s in stops],
    }
    kinds = ["origin"] + ["middle"] * (len(stops) - 2) + ["destination"]
    return {
        "id": m["id"], "title": m.get("title"), "from": first["name"], "to": final["name"],
        "depAt": dep_at, "arrAt": arr_at, "dep": first["dep"], "arr": final["arr"],
        "durationMin": dur, "duration": duration, "changes": 0, "legend": {}, "legs": [leg],
        "geo": {"lines": [{"leg": "0", "coords": m["line"]}],
                "stops": [{"leg": "0", "name": s["name"], "kind": k, "coord": s["coord"]} for s, k in zip(stops, kinds)]},
        "url": m.get("url"), "linkLabel": f"Open {m['operator']} timetable" if m.get("url") and m.get("operator") else "Open connection",
        "note": note,
    }


def main():
    cfg_path = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "itinerary.json"
    out_path = Path(sys.argv[2]) if len(sys.argv) > 2 else HERE / "data.js"
    cfg = json.loads(cfg_path.read_text())
    segments, zip_flags = [], []
    for i, entry in enumerate(cfg["segments"]):
        entry.setdefault("id", f"seg{i}")
        if "manual" in entry:
            print(f"[{i + 1}/{len(cfg['segments'])}] manual: {entry['manual']}")
            segments.append(build_manual_segment(entry))
            zip_flags.append((entry, segments[-1]))
            continue
        print(f"[{i + 1}/{len(cfg['segments'])}] {entry['from']} -> {entry['to']} {entry['day']} {entry['time']}")
        seg = build_segment(entry)
        if entry.get("shiftDays"):
            shift_segment(seg, entry["shiftDays"])
        parts = split_trip(seg, entry["split"]) if entry.get("split") else [seg]
        for p in parts:
            if entry.get("partShift", {}).get(p["id"]):
                shift_segment(p, entry["partShift"][p["id"]])
        segments.extend(parts)
        zip_flags.extend((entry, p) for p in parts)
    for entry, seg in zip_flags:
        seg["locked"] = bool(entry.get("locked"))
        seg["adjustableEnd"] = bool(entry.get("adjustableEnd"))
    data = {"title": cfg["title"], "generatedAt": datetime.datetime.now().isoformat(timespec="seconds"), "segments": segments}
    out_path.write_text("window.ITINERARY = " + json.dumps(data, ensure_ascii=False, separators=(",", ":")) + ";\n")
    print("wrote", out_path, out_path.stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
