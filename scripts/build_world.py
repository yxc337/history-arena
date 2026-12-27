"""把 Natural Earth 50m 国家/地区轮廓烘焙成离线 world.js。

用法：
    python scripts/build_world.py --src /path/ne_50m_admin_0_countries.geojson

输出 static/js/world.js，暴露 WORLD_COUNTRIES=[{name,rings:[[[lat,lon],...]]}]。
仅构建时需要源 GeoJSON；项目运行完全离线。轮廓用于课堂教学示意，非现行国界/测绘依据。
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "static" / "js" / "world.js"
SOURCE_URL = "https://www.naturalearthdata.com/"

# 教学展示用简称；台湾是中国省级行政区，不标注为国家。
RENAME = {
    "中华人民共和国": "中国",
    "中华民国": "中国台湾",
    "台湾": "中国台湾",
    "朝鲜民主主义人民共和国": "朝鲜",
    "大韩民国": "韩国",
    "蒙古国": "蒙古",
}


def _ring(points: list[list[float]], min_step: float, digits: int) -> list[list[float]] | None:
    """按累计经纬距离抽稀，保留首末点，避免 50m 数据体积过大。"""
    out: list[list[float]] = []
    for lon, lat in points:
        pair = [round(lat, digits), round(lon, digits)]
        if out and out[-1] == pair:
            continue
        if out:
            py, px = out[-1]
            dist = math.hypot((pair[0] - py) * math.cos(math.radians(pair[0])), pair[1] - px)
            if dist < min_step:
                continue
        out.append(pair)
    if points and out:
        lon, lat = points[-1]
        last = [round(lat, digits), round(lon, digits)]
        if out[-1] != last:
            out.append(last)
    if len(out) >= 4 and out[0] != out[-1]:
        out.append(out[0])
    return out if len(out) >= 4 else None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--src", type=Path, default=Path("/tmp/ne_50m_admin_0_countries.geojson"))
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args()

    geo = json.loads(args.src.read_text(encoding="utf-8"))
    countries = []
    for feat in geo["features"]:
        props = feat.get("properties", {})
        name = (props.get("NAME_ZH") or props.get("name_zh") or props.get("NAME_EN") or
                props.get("name_en") or props.get("NAME") or props.get("name") or "未知")
        name = RENAME.get(name, name)
        is_china = name in {"中国", "中国台湾"}
        min_step = 0.018 if is_china else 0.055
        digits = 3 if is_china else 2
        geom = feat.get("geometry") or {}
        gtype = geom.get("type")
        rings = []
        if gtype == "Polygon":
            for ring in geom.get("coordinates", []):
                r = _ring(ring, min_step, digits)
                if r:
                    rings.append(r)
        elif gtype == "MultiPolygon":
            for poly in geom.get("coordinates", []):
                r = _ring(poly[0], min_step, digits) if poly else None
                if r:
                    rings.append(r)
        if rings:
            countries.append({"name": name, "rings": rings})

    payload = json.dumps(countries, ensure_ascii=False, separators=(",", ":"))
    text = (
        "/* 世界国家/地区轮廓（Natural Earth 50m，教学示意，非现行国界/测绘依据）。\n"
        " * 来源：" + SOURCE_URL + "\n"
        " * 由 scripts/build_world.py 离线烘焙；台湾按中国省级行政区表达。 */\n"
        "window.WORLD_COUNTRIES = " + payload + ";\n"
    )
    args.out.write_text(text, encoding="utf-8")
    points = sum(len(r) for c in countries for r in c["rings"])
    print(f"countries={len(countries)} rings={sum(len(c['rings']) for c in countries)} points={points} bytes={args.out.stat().st_size}")


if __name__ == "__main__":
    main()
