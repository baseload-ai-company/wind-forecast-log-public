"""Daily D+1 weather snapshot for GB wind forecast log.

Scheduled for 07:00 UTC (10:00 Europe/Istanbul); actual fetch time is logged.
Fetches the forecast as it is available at fetch time from Open-Meteo for every
model and point, keeps the hours of D+1 and D+2 (UTC), and writes one
append-only CSV per day. Also snapshots Elexon's latest wind forecast
(benchmark, with publishTime) at the same moment, and refreshes metered wind
outturn (Elexon FUELHH, and B1630 onshore + offshore) for recent delivery days,
frozen at D+5.
Stdlib only. Weather data by Open-Meteo.com (CC BY 4.0).
"""
import csv
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

API = "https://api.open-meteo.com/v1/forecast"
MODELS = [
    "ecmwf_ifs",
    "ukmo_seamless",
    "icon_seamless",
    "meteofrance_seamless",
    "knmi_seamless",
    "dmi_seamless",
    "gfs_seamless",
]
VARIABLES = [
    "wind_speed_10m",
    "wind_speed_80m",
    "wind_speed_100m",
    "wind_speed_120m",
    "wind_direction_100m",
    "wind_gusts_10m",
    "temperature_2m",
    "relative_humidity_2m",
    "surface_pressure",
]
DAILY_CALL_CAP = 8000  # own cap, below Open-Meteo free tier 10,000 calls/day


def load_points(path):
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


def fetch(model, points):
    params = {
        "latitude": ",".join(p["lat"] for p in points),
        "longitude": ",".join(p["lon"] for p in points),
        "hourly": ",".join(VARIABLES),
        "models": model,
        "wind_speed_unit": "ms",
        "timezone": "UTC",
        "forecast_days": 3,
    }
    url = API + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": "baseload-ai-wind-log/1.0"})
    for attempt in range(3):  # transient TLS/timeout errors (seen on DMI) must not cost a clean day
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                data = json.load(r)
            return data if isinstance(data, list) else [data]
        except (urllib.error.URLError, TimeoutError):
            if attempt == 2:
                raise
            time.sleep(15 * (attempt + 1))


ELEXON = "https://data.elexon.co.uk/bmrs/api/v1"
ACTUAL_DAYS_BACK = 5  # actuals are re-fetched until D+5, then frozen (rule 4)


def _fuelhh(d):
    q = urllib.parse.urlencode({"settlementDateFrom": (d - timedelta(days=1)).isoformat(),
                                "settlementDateTo": (d + timedelta(days=1)).isoformat(),
                                "fuelType": "WIND", "format": "json"})
    req = urllib.request.Request(ELEXON + "/datasets/FUELHH?" + q, headers={"User-Agent": "baseload-ai-wind-log/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        js = json.load(r)
    rows = js.get("data", js) if isinstance(js, dict) else js
    return [{"startTime": x["startTime"], "generation": x["generation"]} for x in rows]


def _b1630(d):
    """B1630 actual generation per type: Wind Onshore + Wind Offshore summed per half-hour (MW)."""
    q = urllib.parse.urlencode({"from": (d - timedelta(days=1)).isoformat(), "to": (d + timedelta(days=1)).isoformat(),
                                "settlementPeriodFrom": 1, "settlementPeriodTo": 50, "format": "json"})
    req = urllib.request.Request(ELEXON + "/generation/actual/per-type/wind-and-solar?" + q, headers={"User-Agent": "baseload-ai-wind-log/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        js = json.load(r)
    rows = js.get("data", js) if isinstance(js, dict) else js
    acc, parts = {}, {}
    for x in rows:
        if str(x.get("psrType", "")).startswith("Wind"):
            acc[x["startTime"]] = acc.get(x["startTime"], 0) + float(x["quantity"])
            parts[x["startTime"]] = parts.get(x["startTime"], 0) + 1
    return [{"startTime": t, "generation": v} for t, v in acc.items() if parts[t] == 2]  # both onshore and offshore present


SOURCES = {  # folder -> (fetcher, label, days back to keep refreshing/backfilling)
    "actuals": (_fuelhh, "Elexon FUELHH WIND (MW)", ACTUAL_DAYS_BACK),
    "actuals_b1630": (_b1630, "Elexon B1630 Wind Onshore + Offshore (MW)", 30),
}


def collect_actuals(root, now):
    """Metered GB wind outturn per UTC delivery day, one folder per source under forecasts/.

    FUELHH: transmission-metered wind by fuel type. B1630: actual generation per type (onshore + offshore),
    added 21 Dec 2026 because WINDFOR's scope matches it better than FUELHH. A day is re-fetched each run until
    it is ACTUAL_DAYS_BACK days old and complete (48 half-hours), then written with frozen=true and never touched
    again; older days missing from a source are backfilled once. Isolated: a failure never blocks the weather log.
    """
    today = now.date()
    out = {}
    for folder, (fetch_fn, label, back_max) in SOURCES.items():
        for back in range(1, back_max + 1):
            d = today - timedelta(days=back)
            path = os.path.join(root, "forecasts", folder, f"{d:%Y}", f"{d:%m}", f"{d.isoformat()}.json")
            key = folder + ":" + d.isoformat()
            try:
                with open(path, encoding="utf-8") as f:
                    if json.load(f).get("frozen"):
                        continue
            except (OSError, ValueError):
                pass
            try:
                data = sorted((x for x in fetch_fn(d) if str(x["startTime"])[:10] == d.isoformat()), key=lambda x: x["startTime"])
                if not data:  # never overwrite with an empty response
                    out[key] = "empty"
                    continue
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "w", encoding="utf-8") as f:
                    json.dump({"delivery_day": d.isoformat(), "fetched_at_utc": now.isoformat(timespec="seconds"),
                               "frozen": back >= ACTUAL_DAYS_BACK and len(data) == 48, "source": label,
                               "periods": len(data), "data": data}, f, indent=1)
                out[key] = f"ok {len(data)}"
            except Exception as e:  # noqa: BLE001
                out[key] = "error " + str(e)[:120]
    return out


def main():
    root = os.path.dirname(os.path.abspath(__file__))
    points = load_points(os.path.join(root, "points.csv"))
    now = datetime.now(timezone.utc)
    print("actuals:", json.dumps(collect_actuals(root, now)))
    d1 = (now + timedelta(days=1)).date()
    keep = {d1.isoformat(), (d1 + timedelta(days=1)).isoformat()}

    calls_planned = len(MODELS) * len(points)
    if calls_planned > DAILY_CALL_CAP:
        sys.exit(f"Planned {calls_planned} calls exceeds cap {DAILY_CALL_CAP}")

    rows, log = [], {"fetched_at_utc": now.isoformat(timespec="seconds"),
                     "points": len(points), "models": {}}
    for model in MODELS:
        try:
            results = fetch(model, points)
        except (urllib.error.URLError, ValueError, TimeoutError) as e:
            detail = getattr(e, "read", lambda: b"")()
            log["models"][model] = {"status": "error", "detail": str(e) + " " + detail.decode("utf-8", "ignore")[:300]}
            continue
        n = 0
        for p, res in zip(points, results):
            h = res.get("hourly", {})
            for i, t in enumerate(h.get("time", [])):
                if t[:10] not in keep:
                    continue
                row = {"fetched_at_utc": log["fetched_at_utc"], "model": model,
                       "point_id": p["point_id"], "lat": p["lat"], "lon": p["lon"], "time_utc": t}
                for v in VARIABLES:
                    vals = h.get(v)
                    row[v] = "" if vals is None or vals[i] is None else vals[i]
                rows.append(row)
                n += 1
        log["models"][model] = {"status": "ok", "rows": n}
        time.sleep(1)

    day = now.date()
    out_dir = os.path.join(root, "forecasts", f"{day:%Y}", f"{day:%m}")
    os.makedirs(out_dir, exist_ok=True)
    base = os.path.join(out_dir, f"{day.isoformat()}")
    if os.path.exists(base + ".csv"):
        print("Append-only: today's snapshot already exists, not overwriting (actuals above still refreshed)")
        return
    fields = ["fetched_at_utc", "model", "point_id", "lat", "lon", "time_utc"] + VARIABLES
    with open(base + ".csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=fields)
        w.writeheader()
        w.writerows(rows)

    # Benchmark snapshot: Elexon latest wind forecast as seen at fetch time.
    # Endpoint requires from/to. Isolated so a failure never blocks the weather log.
    try:
        bm_params = urllib.parse.urlencode({
            "from": now.strftime("%Y-%m-%dT%H:%MZ"),
            "to": (now + timedelta(days=3)).strftime("%Y-%m-%dT00:00Z"),
            "format": "json",
        })
        bm_url = "https://data.elexon.co.uk/bmrs/api/v1/forecast/generation/wind/latest?" + bm_params
        req = urllib.request.Request(bm_url, headers={"User-Agent": "baseload-ai-wind-log/1.0"})
        with urllib.request.urlopen(req, timeout=60) as r:
            bm = r.read()
        with open(base + ".windfor.json", "wb") as f:
            f.write(bm)
        log["benchmark"] = {"status": "ok", "bytes": len(bm)}
    except Exception as e:  # noqa: BLE001
        log["benchmark"] = {"status": "error", "detail": str(e)[:300]}

    with open(base + ".log.json", "w", encoding="utf-8") as f:
        json.dump(log, f, indent=1)

    # Site index (forecasts/index.json): one summary row per snapshot day, read by the website.
    idx_path = os.path.join(root, "forecasts", "index.json")
    try:
        with open(idx_path, encoding="utf-8") as f:
            idx = json.load(f)
    except (OSError, ValueError):
        idx = {"days": []}
    ok_models = sum(1 for v in log["models"].values() if v.get("status") == "ok" and v.get("rows") == 960)
    entry = {"day": day.isoformat(), "fetched_at_utc": log["fetched_at_utc"], "models_ok": ok_models,
             "models": len(log["models"]), "benchmark": log.get("benchmark", {}).get("status", "none")}
    idx["days"] = sorted([d for d in idx.get("days", []) if d.get("day") != entry["day"]] + [entry], key=lambda d: d["day"])
    idx["updated"] = log["fetched_at_utc"]
    with open(idx_path, "w", encoding="utf-8") as f:
        json.dump(idx, f, indent=1)
    print(json.dumps(log))
    if not rows:
        sys.exit("No rows fetched")


if __name__ == "__main__":
    main()
