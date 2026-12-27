"""验收脚本：一次跑完 4 项硬验收（防作弊 / 判分 / 交卷 / PK 幽灵兜底）

用法：python3 scripts/smoke_test.py [http://127.0.0.1:8000]
"""
from __future__ import annotations

import json
import sys
import time
import uuid
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.pack_data import DYNASTIES

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000"
PASS, FAIL = "\033[92m✔\033[0m", "\033[91m✘\033[0m"
report: list[tuple[bool, str]] = []


def check(ok: bool, label: str, extra: str = "") -> None:
    report.append((ok, label))
    print(f"{PASS if ok else FAIL} {label}" + (f"  →  {extra}" if extra else ""))


def main() -> int:
    uid = f"stu_{uuid.uuid4().hex[:6]}"
    c = httpx.Client(base_url=BASE, timeout=20)

    check(c.get("/api/health").json()["ok"], "服务健康检查")

    pack = c.get("/api/pack/history_dynasty_silkroad").json()
    check(len(pack["scene"]["dynasties"]) == len(DYNASTIES)
          and all(d.get("map_year") is not None and d.get("map_period") and d.get("map_note")
                  and len(d["polygon"]) >= 40 and d.get("features")
                  for d in pack["scene"]["dynasties"])
          and len(pack["scene"].get("battles", [])) == 29
          and all(b.get("background") and b.get("course") and b.get("significance")
                  and b.get("key_points") and len(b.get("routes", [])) >= 2
                  for b in pack["scene"]["battles"])
          and all(any(b["dynasty_id"] == d["id"] for b in pack["scene"]["battles"])
                  for d in pack["scene"]["dynasties"])
          and len(pack["tasks"]) == 26,
          f"题材包加载 {len(DYNASTIES)} 个精修朝代疆域",
          f"{len(pack['tasks'])} 个实操任务 / 29 场重大战役 / 时期与专题图层完整")

    s = c.post("/api/session/start", json={"user_id": uid, "nickname": "验收同学"}).json()
    sid = s["session_id"]
    check(s["fsm_state"] == "EXPLORING", "会话创建于 EXPLORING")

    # ① 越级考试拦截
    r = c.get("/api/exam/paper", params={"session_id": sid})
    check(r.status_code == 403 and r.json()["code"] in ("FSM_VIOLATION", "FSM_LAB_REQUIRED"),
          "越级进考试被 403 拦截", r.json().get("code", ""))

    c.post(f"/api/session/{sid}/transition", json={"target": "LAB_TASK"})
    task = c.get("/api/lab/next", params={"session_id": sid}).json()["task"]
    check(task["task_id"].startswith("lab_"), "拿到实操任务", task["title"])

    # ② 判分：先故意答错（时间 + 空间都偏），再按靶心作答
    wrong = c.post("/api/lab/submit", json={
        "session_id": sid, "task_id": task["task_id"], "year": 1900,
        "lat": 10.0, "lon": 10.0, "dwell_ms": 4200}).json()
    check(wrong["result"]["passed"] is False and wrong["result"]["score"] == 30,
          "错误操作判 30 分", wrong["result"]["verdict"])

    # 用题库里的靶心数据（服务端不信任前端，这里只是模拟"答对"的观测量）
    right = c.post("/api/lab/submit", json={
        "session_id": sid, "task_id": task["task_id"],
        "year": task["year_range"][0] + 1,
        "lat": _target_lat(task["task_id"]), "lon": _target_lon(task["task_id"]),
        "dwell_ms": 6500}).json()
    check(right["result"]["passed"] and right["unlock"]["exam_unlocked"],
          "正确操作判 100 分并解锁测评", right["result"]["verdict"])

    # 丝路引导：新用户从长安开始，达标后按顺序进入兰州
    journey = c.get("/api/lab/journey", params={"session_id": sid}).json()["journey"]
    check(journey["total"] == 19 and journey["completed"] == 0 and
          journey["next_task"]["task_id"] == "lab_node_n_changan",
          "丝路引导从长安开始", f"共 {journey['total']} 站，陆路→海路连续解锁")
    first = journey["next_task"]
    first_pass = c.post("/api/lab/submit", json={
        "session_id": sid, "task_id": first["task_id"],
        "year": first["year_range"][0] + 1,
        "lat": _target_lat(first["task_id"]), "lon": _target_lon(first["task_id"]),
        "dwell_ms": 6500}).json()
    check(first_pass["journey"]["completed"] == 1 and
          first_pass["journey"]["next_task"]["task_id"] == "lab_node_n_lanzhou",
          "长安达标后解锁下一段", "下一站：兰州；后续路线保持隐藏")

    # 提示按钮对应的服务端能力：自动给出正确落点，以 60 分辅助完成并推进路线
    hinted = c.post("/api/lab/hint", json={
        "session_id": sid, "task_id": first_pass["journey"]["next_task"]["task_id"],
        "dwell_ms": 1800}).json()
    check(hinted["assisted"] and hinted["result"]["score"] == 60 and
          hinted["journey"]["completed"] == 2 and
          hinted["journey"]["next_task"]["task_id"] == "lab_node_n_liangzhou" and
          hinted["answer_point"]["label"] == "兰州",
          "提示自动落点并解锁兰州", "提示完成 60 分；长安、兰州保留，下一站凉州")

    # 顺序完成其余 17 站，验证陆海全线及海上尾段均能解锁
    full_journey = hinted
    for _ in range(17):
        current = full_journey["journey"]["next_task"]
        full_journey = c.post("/api/lab/submit", json={
            "session_id": sid, "task_id": current["task_id"],
            "year": current["year_range"][0] + 1,
            "lat": _target_lat(current["task_id"]), "lon": _target_lon(current["task_id"]),
            "dwell_ms": 6500}).json()
    check(full_journey["journey"]["complete"] and
          full_journey["journey"]["route_progress"] == {"land": 1.0, "sea": 1.0} and
          full_journey["journey"]["next_task"] is None,
          "19 站顺序完成并解锁全部丝路", "陆路 100% / 海路 100%，含亚历山大港尾段")

    restarted = c.post("/api/lab/restart", json={"session_id": sid}).json()
    old_journey = c.get("/api/lab/journey", params={"session_id": sid}).json()["journey"]
    check(restarted["journey"]["completed"] == 0 and
          restarted["journey"]["next_task"]["task_id"] == "lab_node_n_changan" and
          restarted["session_id"] != sid and old_journey["completed"] == 19,
          "重做实操开启独立新轮次", "新轮次从长安 0/19 开始，旧轮次与历史成绩保留")
    sid = restarted["session_id"]
    c.post(f"/api/session/{sid}/transition", json={"target": "LAB_TASK"})
    first_redo = restarted["journey"]["next_task"]
    c.post("/api/lab/submit", json={
        "session_id": sid, "task_id": first_redo["task_id"],
        "year": first_redo["year_range"][0] + 1,
        "lat": _target_lat(first_redo["task_id"]), "lon": _target_lon(first_redo["task_id"]),
        "dwell_ms": 6500})

    # ③ 前端伪造分数字段 → 422
    r = c.post("/api/exam/submit", json={"session_id": sid, "nonce": "x",
                                         "answers": {}, "score": 100})
    check(r.status_code == 422, "伪造 score 字段被 Pydantic 拦下（422）")

    paper = c.get("/api/exam/paper", params={"session_id": sid}).json()
    check(paper["fsm_state"] == "EXAM_PK" and len(paper["questions"]) == 10,
          "解锁后拿到 10 题考卷")
    check(all("answer" not in q and "explain" not in q for q in paper["questions"]),
          "考卷已脱敏（不下发答案与解析）")

    # 故意答错 1 题，其余按正确项作答
    answers = {}
    for i, q in enumerate(paper["questions"]):
        answers[q["id"]] = 0 if i == 0 else _answer_of(q["id"])

    res = c.post("/api/exam/submit", json={
        "session_id": sid, "nonce": paper["nonce"],
        "answers": answers, "elapsed_sec": 96}).json()
    check(res["fsm_state"] == "REVIEW" and 0 < res["score"] < 100,
          f"后端权威判分 {res['score']} 分", json.dumps(res["radar"], ensure_ascii=False))

    # ④ 重复提交 → 409
    r = c.post("/api/exam/submit", json={"session_id": sid, "nonce": paper["nonce"],
                                         "answers": answers, "elapsed_sec": 90})
    check(r.status_code == 409, "重复交卷被 409 拦截（nonce 幂等）")

    battle_ids = [q["id"] for q in paper["questions"] if q["id"].startswith("q_b_")]
    check(len(battle_ids) >= 3 and all(answers[qid] == _answer_of(qid) for qid in battle_ids),
          "单人试卷包含 3 道可判分战役题", "、".join(battle_ids))

    battle_mission = c.get(f"/api/upgrade/mission/{uid}").json()
    check(battle_mission["stats"]["battle_correct"] >= 3
          and next(m for m in battle_mission["missions"] if m["id"] == "m_battle")["done"],
          "战役研判按真实答题记录完成", f"已答对 {battle_mission['stats']['battle_correct']} 道")

    retry = c.post("/api/exam/restart", json={"session_id": sid})
    check(retry.status_code == 200 and retry.json()["session_id"] != sid
          and retry.json()["previous_score"] == res["score"],
          "交卷后可创建独立新测评", "旧成绩保留，新会话独立")
    retry_sid = retry.json()["session_id"]
    paper2 = c.get("/api/exam/paper", params={"session_id": retry_sid}).json()
    answers2 = {q["id"]: _answer_of(q["id"]) for q in paper2["questions"]}
    retry_res = c.post("/api/exam/submit", json={
        "session_id": retry_sid, "nonce": paper2["nonce"],
        "answers": answers2, "elapsed_sec": 88})
    old_result = c.get(f"/api/exam/result/{sid}").json()
    check(retry_res.status_code == 200 and retry_res.json()["score"] == 100
          and paper2["nonce"] != paper["nonce"] and old_result["score"] == res["score"],
          "第二轮测评可正常交卷", f"第二轮 {retry_res.json().get('score')} 分，第一轮 {old_result['score']} 分")

    m = c.get(f"/api/mastery/{uid}").json()
    check(len(m["radar"]) == 5 and m["attempts"] == 2, "五维雷达记录两轮测评",
          json.dumps(m["radar"], ensure_ascii=False))

    c.post(f"/api/session/{sid}/transition", json={"target": "EXPLORING"})
    c.post(f"/api/session/{sid}/transition", json={"target": "LAB_TASK"})
    for dynasty in DYNASTIES:
        task_id = f"lab_time_{dynasty['id']}"
        target = _target(task_id)
        c.post("/api/lab/submit", json={
            "session_id": sid, "task_id": task_id, "year": target["year_range"][0] + 1,
            "lat": target["lat"], "lon": target["lon"], "dwell_ms": 6500})
    tour = c.get(f"/api/upgrade/mission/{uid}").json()
    check(tour["stats"]["dynasty_done"] == 7 and len(tour["missions"]) == 6
          and tour["stats"]["mission_total"] == 6
          and all(m["id"] != "m_botong" for m in tour["missions"]),
          "七朝学习记录保留且主线仅显示 6 项", "七朝巡礼卡片已移除")

    badge_uid = f"badge_{uuid.uuid4().hex[:6]}"
    c.post("/api/session/start", json={"user_id": badge_uid, "nickname": "首次贸易通关"})
    badge = c.post("/api/upgrade/badge", json={"user_id": badge_uid, "badge_id": "trade_rich"})
    check(badge.status_code == 200 and badge.json().get("granted") is True,
          "首次贸易通关可为新玩家写入徽章", "无历史能力画像时也不会触发数据库错误")
    mission_data = c.get(f"/api/upgrade/mission/{badge_uid}").json()
    check(len(mission_data["missions"]) == 6 and mission_data["stats"]["trade_done"] is True
          and next(m for m in mission_data["missions"] if m["id"] == "m_trade")["done"]
          and mission_data["stats"]["mission_total"] == 6,
          "成长与主线使用七朝/丝路/战役/贸易/PK真实进度")

    ghost_uid = f"ghost_{uuid.uuid4().hex[:6]}"
    ok = _pk_test(ghost_uid)
    check(ok, "WebSocket 1v1 + 3 秒幽灵兜底跑完整场")
    ghost_mission = c.get(f"/api/upgrade/mission/{ghost_uid}").json()
    check(ghost_mission["stats"]["pk_wins"] == 0
          and not next(m for m in ghost_mission["missions"] if m["id"] == "m_pk")["done"],
          "幽灵兜底局不计入同场竞技胜场")

    uid_a = f"pka_{uuid.uuid4().hex[:6]}"
    uid_b = f"pkb_{uuid.uuid4().hex[:6]}"
    real_ok, winner_uid = _pk_real_test(uid_a, uid_b, c)
    check(real_ok, "真人 1v1 全场无幽灵介入且胜者绑定真实账号", f"胜者 {winner_uid}")
    if winner_uid:
        win_mission = c.get(f"/api/upgrade/mission/{winner_uid}").json()
        check(win_mission["stats"]["pk_wins"] >= 1
              and next(m for m in win_mission["missions"] if m["id"] == "m_pk")["done"],
              "同场竞技按真人对局胜利完成")

    failed = [label for good, label in report if not good]
    print("\n" + "=" * 62)
    print(f"验收结果：{len(report) - len(failed)}/{len(report)} 通过")
    if failed:
        print("未通过：", "；".join(failed))
    return 0 if not failed else 1


# ---------------------------------------------------------------- 辅助
def _answer_of(qid: str) -> int:
    from app.pack_data import QUESTION_MAP
    return QUESTION_MAP[qid]["answer"]


def _target(task_id: str) -> dict:
    from app.pack_data import TASK_MAP
    return TASK_MAP[task_id]["target"]


def _target_lat(task_id: str) -> float:
    return _target(task_id)["lat"]


def _target_lon(task_id: str) -> float:
    return _target(task_id)["lon"]


def _pk_test(uid: str) -> bool:
    """单客户端连 1v1 房间，等 3 秒，验证幽灵补位并打完 5 题。"""
    import asyncio

    import websockets

    async def run() -> bool:
        uri = (f"{BASE.replace('http', 'ws')}/ws/pk/smoke{uid[-4:]}?nickname=验收同学&mode=1v1"
               f"&user_id={uid}")
        events: list[str] = []
        async with websockets.connect(uri, open_timeout=10) as ws:
            deadline = time.time() + 45
            while time.time() < deadline:
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=deadline - time.time())
                except asyncio.TimeoutError:
                    break
                msg = json.loads(raw)
                events.append(msg["type"])
                if msg["type"] == "question":
                    await ws.send(json.dumps({"type": "answer", "choice": 0}))
                if msg["type"] == "finished":
                    return ("ghost_joined" in events and "question" in events
                            and len(msg["leaderboard"]) >= 1
                            and msg["ghost_used"] is True)
            return False

    try:
        return asyncio.run(run())
    except Exception as exc:  # pragma: no cover
        print("PK 异常：", exc)
        return False


def _pk_real_test(uid_a: str, uid_b: str, client: httpx.Client) -> tuple[bool, str]:
    """双客户端真人 1v1：全场不应出现幽灵；完赛后胜者应绑定真实 user_id。"""
    import asyncio

    import websockets

    room = f"real{uuid.uuid4().hex[:6]}"

    async def play(uid: str, nick: str) -> tuple[bool, dict | None]:
        uri = (f"{BASE.replace('http', 'ws')}/ws/pk/{room}?nickname={nick}&mode=1v1"
               f"&user_id={uid}")
        events: list[str] = []
        async with websockets.connect(uri, open_timeout=10) as ws:
            deadline = time.time() + 60
            while time.time() < deadline:
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=deadline - time.time())
                except asyncio.TimeoutError:
                    break
                msg = json.loads(raw)
                events.append(msg["type"])
                if msg["type"] == "question":
                    await ws.send(json.dumps({"type": "answer", "choice": 0}))
                if msg["type"] == "finished":
                    ok = ("ghost_joined" not in events and "ghost_removed" not in events
                          and msg["ghost_used"] is False and len(msg["leaderboard"]) == 2)
                    return ok, msg
            return False, None

    async def run() -> tuple[bool, dict | None]:
        a, b = await asyncio.gather(play(uid_a, "真人甲"), play(uid_b, "真人乙"))
        return (a[0] and b[0]), a[1] or b[1]

    try:
        ok, _ = asyncio.run(run())
    except Exception as exc:  # pragma: no cover
        print("真人 PK 异常：", exc)
        return False, ""
    if not ok:
        return False, ""
    matches = client.get("/api/pk/history", params={"limit": 10}).json()["matches"]
    match = next((m for m in matches if m["room_code"] == room), None)
    if not match or match["ghost_used"] != 0 or match["winner_id"] not in (uid_a, uid_b):
        return False, ""
    return True, match["winner_id"]


if __name__ == "__main__":
    raise SystemExit(main())
