"""权威判分引擎（纯 Python，全部在服务端执行）

设计原则：
1. 前端只提交原始观测量（年份、纬度、经度、选项），永不提交分数；
2. 时间维度用"存续区间 + 容差"，空间维度用球面大圆角距；
3. 同一套函数既服务实验室判分，也服务 AI 导师的"Python 验算"，保证口径一致。
"""
from __future__ import annotations

import math

EARTH_RADIUS_KM = 6371.0088

DIMENSIONS = {
    "remembering": "史实识记",
    "spatiotemporal": "时空定位",
    "reaction": "抢答反应",
    "transfer": "知识迁移",
    "review": "复盘订正",
}


def angular_distance_deg(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """球面大圆角距（度），0 表示完全重合。"""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlam = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlam / 2) ** 2
    a = min(1.0, max(0.0, a))
    return math.degrees(2 * math.atan2(math.sqrt(a), math.sqrt(1 - a)))


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    return angular_distance_deg(lat1, lon1, lat2, lon2) * math.pi / 180.0 * EARTH_RADIUS_KM


def year_gap(year: float, start: int, end: int) -> float:
    """年份落在区间内返回 0，否则返回到最近边界的距离（年）。"""
    if start <= year <= end:
        return 0.0
    return min(abs(year - start), abs(year - end))


def grade_lab(task: dict, year: float, lat: float, lon: float) -> dict:
    """实验室任务判分：时间窗口 + 空间角距，双维度加权。"""
    target = task["target"]
    tol = task.get("tolerance", {})
    year_tol = float(tol.get("year", 2.0))
    angle_tol = float(tol.get("angle", 3.5))

    y_start, y_end = target["year_range"]
    year_err = year_gap(year, y_start, y_end)
    year_pass = year_err <= year_tol

    angle = angular_distance_deg(lat, lon, target["lat"], target["lon"])
    space_pass = angle <= angle_tol
    dist_km = haversine_km(lat, lon, target["lat"], target["lon"])

    passed = bool(year_pass and space_pass)
    score = 100 if passed else (60 if (year_pass or space_pass) else 30)

    # 教学化反馈：先定位错在哪一维，再给下一步动作
    if passed:
        verdict = f"双维度达标：时间误差 {year_err:.1f} 年，空间偏差 {angle:.2f}°（约 {dist_km:.0f} km）。"
        next_hint = "继续挑战下一个时空节点，或进入测评检验掌握度。"
    elif year_pass and not space_pass:
        verdict = f"时间正确，空间偏了 {angle:.2f}°（约 {dist_km:.0f} km）。"
        next_hint = f"注意{target['label']}位于{_quadrant(target['lat'], target['lon'])}，可先缩小视角再落点。"
    elif space_pass and not year_pass:
        verdict = f"位置正确，时间误差 {year_err:.1f} 年。"
        next_hint = f"该节点活跃期为 {y_start}—{y_end} 年（负数表示公元前），把时间轴拖回区间内。"
    else:
        verdict = f"两个维度都未达标：时间误差 {year_err:.1f} 年，空间偏差 {angle:.2f}°（约 {dist_km:.0f} km）。"
        next_hint = "先按提示确定朝代区间，再沿河西走廊/海岸线定位落点。"

    return {
        "task_id": task["task_id"],
        "passed": passed,
        "score": score,
        "year": year,
        "year_error": round(year_err, 2),
        "year_pass": year_pass,
        "angle_deg": round(angle, 3),
        "distance_km": round(dist_km, 1),
        "space_pass": space_pass,
        "target_label": target["label"],
        "target_year_range": [y_start, y_end],
        "verdict": verdict,
        "next_hint": next_hint,
    }


def _quadrant(lat: float, lon: float) -> str:
    ns = "北纬" if lat >= 0 else "南纬"
    ew = "东经" if lon >= 0 else "西经"
    return f"{ns}{abs(lat):.1f}°、{ew}{abs(lon):.1f}°附近"


# ------------------------------------------------------------------ 测评判分
def grade_exam(paper: list[dict], answers: dict[str, int], elapsed_sec: float = 0.0) -> dict:
    """权威判分：paper 为带答案的题目快照，answers 为 {question_id: option_index}。"""
    total = len(paper)
    correct = 0
    per_dim: dict[str, list[int]] = {k: [] for k in DIMENSIONS}
    details = []
    wrong = []

    for q in paper:
        picked = answers.get(q["id"])
        ok = isinstance(picked, int) and picked == q["answer"]
        correct += int(ok)
        per_dim[q["dimension"]].append(int(ok))
        if not ok:
            wrong.append(q["id"])
        details.append({
            "id": q["id"],
            "stem": q["stem"],
            "picked": picked,
            "answer": q["answer"],
            "correct": ok,
            "explain": q["explain"],
            "dimension": q["dimension"],
        })

    score = round(100 * correct / total) if total else 0
    return {
        "total": total,
        "correct": correct,
        "score": score,
        "details": details,
        "wrong": wrong,
        "per_dim": per_dim,
        "elapsed_sec": round(elapsed_sec, 1),
    }


def compute_radar(result: dict, lab_stats: dict | None = None,
                  prev_wrong: list[str] | None = None) -> dict:
    """五维雷达：答题维度得分 + 实操表现 + 复盘订正增量，全部由后端计算。"""
    per_dim = result["per_dim"]
    radar: dict[str, int] = {}
    for key in DIMENSIONS:
        vals = per_dim.get(key) or []
        if vals:
            radar[key] = round(100 * sum(vals) / len(vals))
        else:
            radar[key] = 60  # 本卷未覆盖该维度，给中位基线，避免虚高

    # 实操表现加权到时空定位维度
    if lab_stats and lab_stats.get("total"):
        lab_rate = lab_stats.get("passed", 0) / max(1, lab_stats["total"])
        radar["spatiotemporal"] = round(0.6 * radar["spatiotemporal"] + 40 * lab_rate)

    # 抢答反应：以每题平均用时折算（15 秒/题基准）
    if result["total"]:
        avg_sec = result["elapsed_sec"] / result["total"]
        speed = max(0.0, min(1.0, (15 - avg_sec) / 12))
        radar["reaction"] = round(55 + 45 * speed)

    # 复盘订正：本次答对了多少道"历史错题"
    if prev_wrong:
        hit = [d for d in result["details"] if d["id"] in prev_wrong]
        if hit:
            radar["review"] = round(100 * sum(d["correct"] for d in hit) / len(hit))

    return {k: max(0, min(100, v)) for k, v in radar.items()}


def radar_label(radar: dict) -> list[dict]:
    return [{"key": k, "name": DIMENSIONS[k], "value": radar.get(k, 0)} for k in DIMENSIONS]


# ------------------------------------------------------------------ PK 计分
COMBO_MULT = {0: 1.0, 1: 1.0, 2: 1.2}  # index = 连击数，>=3 取 1.5


def pk_points(is_correct: bool, elapsed_ms: int, combo_before: int, limit_ms: int = 15000) -> int:
    """服务端锚定时间戳计分：Points = round((100 + SpeedBonus) × ComboMult)。"""
    if not is_correct:
        return 0
    speed_bonus = round(60 * max(0.0, (limit_ms - elapsed_ms) / limit_ms))
    mult = COMBO_MULT.get(combo_before, 1.5)
    return round((100 + speed_bonus) * mult)
