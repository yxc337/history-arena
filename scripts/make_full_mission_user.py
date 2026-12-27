"""造一个 6/6 主线全完成的测试账号，用于浏览器验证主线通关彩蛋。

用法：python scripts/make_full_mission_user.py [http://127.0.0.1:8000]
输出：user_id（写入 localStorage zj_uid 后即可在浏览器复现全通关状态）
"""
from __future__ import annotations

import asyncio
import json
import sys
import time
import uuid
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.pack_data import DYNASTIES, QUESTION_MAP, TASK_MAP

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000"


def target(task_id):
    return TASK_MAP[task_id]["target"]


def main() -> str:
    uid = f"full_{uuid.uuid4().hex[:6]}"
    c = httpx.Client(base_url=BASE, timeout=30)
    s = c.post("/api/session/start", json={"user_id": uid, "nickname": "全通关同学"}).json()
    sid = s["session_id"]
    c.post(f"/api/session/{sid}/transition", json={"target": "LAB_TASK"})

    # 秦朝定位（时空启程）
    t = target("lab_time_qin")
    c.post("/api/lab/submit", json={"session_id": sid, "task_id": "lab_time_qin",
                                    "year": t["year_range"][0] + 1,
                                    "lat": t["lat"], "lon": t["lon"], "dwell_ms": 6500})

    # 19 站丝路（丝路凿空 + 陆海通商）
    journey = c.get("/api/lab/journey", params={"session_id": sid}).json()["journey"]
    cur = journey
    while cur["next_task"]:
        task = cur["next_task"]
        tt = target(task["task_id"])
        r = c.post("/api/lab/submit", json={"session_id": sid, "task_id": task["task_id"],
                                            "year": task["year_range"][0] + 1,
                                            "lat": tt["lat"], "lon": tt["lon"],
                                            "dwell_ms": 6500}).json()
        cur = r["journey"]

    # 单人测评全对（战役研判 3 题）
    c.post(f"/api/session/{sid}/transition", json={"target": "EXAM_PK"})
    paper = c.get("/api/exam/paper", params={"session_id": sid}).json()
    answers = {q["id"]: QUESTION_MAP[q["id"]]["answer"] for q in paper["questions"]}
    c.post("/api/exam/submit", json={"session_id": sid, "nonce": paper["nonce"],
                                     "answers": answers, "elapsed_sec": 80})

    # 贸易通关徽章（商旅智选）
    c.post("/api/upgrade/badge", json={"user_id": uid, "badge_id": "trade_rich"})

    # 真人 PK 首胜（同场竞技）：双客户端，甲快答乙不答
    asyncio.run(_pk_win(uid))

    m = c.get(f"/api/upgrade/mission/{uid}").json()
    assert m["stats"]["mission_done"] == m["stats"]["mission_total"] == 6, m["stats"]
    print(uid)
    return uid


async def _pk_win(uid: str) -> None:
    import websockets

    room = f"full{uuid.uuid4().hex[:6]}"
    ws_base = BASE.replace("http", "ws")

    async def winner():
        uri = f"{ws_base}/ws/pk/{room}?nickname=全通关同学&mode=1v1&user_id={uid}"
        async with websockets.connect(uri, open_timeout=10) as ws:
            deadline = time.time() + 90
            while time.time() < deadline:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=deadline - time.time()))
                if msg["type"] == "question":
                    await ws.send(json.dumps({"type": "answer", "choice": 0}))
                if msg["type"] == "finished":
                    return

    async def loser():
        uri = f"{ws_base}/ws/pk/{room}?nickname=陪练&mode=1v1&user_id=sparring_{uuid.uuid4().hex[:4]}"
        async with websockets.connect(uri, open_timeout=10) as ws:
            deadline = time.time() + 90
            while time.time() < deadline:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=deadline - time.time()))
                if msg["type"] == "start":
                    return  # 开局即退出，不答题：甲成为唯一得分者，稳拿真人胜场

    await asyncio.gather(winner(), loser())


if __name__ == "__main__":
    main()