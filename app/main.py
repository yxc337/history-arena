"""智境学堂 · 历史卷：一底座 + 历史题材包 的 FastAPI 服务入口

路由分层：
  /api/pack/*      题材包元数据（含 3D 场景数据）
  /api/session/*   FSM 会话（状态裁决在服务端）
  /api/lab/*       实操任务判分（后端 Python 权威计算）
  /api/exam/*      测评卷与交卷（nonce 幂等 + 前端零得分信任）
  /api/ai/*        双向 3D 联动 AI 导师（SSE）
  /ws/pk/*         WebSocket 多人抢答 PK
"""
from __future__ import annotations

import csv
import io
import json
import time
import uuid
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request, WebSocket
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from . import ai_tutor, db, grading, upgrade
from .fsm import FSMError, STATES, check_transition
from .pack_data import (DYNASTIES, PACK_ID, PACK_SPEC, QUESTION_MAP, ROUTES,
                        SILKROAD_NODES, TASKS, TASK_MAP, public_question)
from .battles import BATTLES
from .pk import arena

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "static"

app = FastAPI(title="智境学堂 · 历史时空竞技场", version="1.8.0",
              description="一底座 + 历史题材包：3D 仿真 / FSM 判分 / 多人 PK / 双向 AI 导师")
app.mount("/static", StaticFiles(directory=STATIC), name="static")


@app.on_event("startup")
def _startup() -> None:
    db.init_db()
    upgrade.extend_schema()


@app.exception_handler(FSMError)
async def _fsm_handler(_: Request, exc: FSMError) -> JSONResponse:
    return JSONResponse(status_code=exc.status,
                        content={"detail": exc.message, "code": exc.code})


# ================================================================ 请求模型
class LoginIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: str = Field(min_length=1, max_length=40)
    nickname: str = Field(default="", max_length=24)
    role: str = "student"


class SessionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: str
    nickname: str = ""
    pack_id: str = PACK_ID


class TransitionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    target: str


class LabSubmitIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: str
    task_id: str
    year: float = Field(ge=-3000, le=2100)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    dwell_ms: int = Field(default=0, ge=0, le=3_600_000)


class LabHintIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: str
    task_id: str
    dwell_ms: int = Field(default=0, ge=0, le=3_600_000)


class LabRestartIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: str


class ExamRestartIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: str


class ExamSubmitIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    session_id: str
    nonce: str
    answers: dict[str, int]
    elapsed_sec: float = Field(default=0, ge=0, le=7200)


class BadgeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: str
    badge_id: str


class PkResetIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: str


class ReviewPracticeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    user_id: str = Field(min_length=1, max_length=40)
    answers: dict[str, int]


# ================================================================ 基础
@app.get("/api/health")
def health() -> dict:
    return {"ok": True, "pack": PACK_ID, "version": PACK_SPEC["version"],
            "states": list(STATES), "time": time.time()}


@app.get("/api/packs")
def packs() -> dict:
    return {"packs": db.list_packs()}


@app.post("/api/users/login")
def login(body: LoginIn) -> dict:
    user = db.upsert_user(body.user_id, body.nickname or body.user_id, body.role)
    user.pop("rank_tier", None)
    return {"user": user, "mastery": db.get_mastery(body.user_id, PACK_ID)}


@app.get("/api/pack/{pack_id}")
def pack_detail(pack_id: str) -> dict:
    pack = db.get_pack(pack_id)
    if not pack:
        raise HTTPException(404, "题材包未安装")
    return {
        "pack": pack,
        "scene": {
            "dynasties": DYNASTIES,
            "routes": ROUTES,
            "nodes": SILKROAD_NODES,
            "battles": BATTLES,
            "timeline": {"min_year": -260, "max_year": 1949},
        },
        "tasks": [{k: v for k, v in t.items() if k != "target"} | {
            "target_label": t["target"]["label"],
            "year_range": t["target"]["year_range"],
        } for t in TASKS],
    }


# ================================================================ 会话 / FSM
def _load_session(session_id: str) -> dict:
    s = db.get_exam_session(session_id)
    if not s:
        raise HTTPException(404, "会话不存在")
    return s


def _public_paper(session: dict) -> list[dict]:
    return [public_question(q) for q in session["paper"]["questions"]]


@app.post("/api/session/start")
def session_start(body: SessionIn) -> dict:
    db.init_db()
    db.upsert_user(body.user_id, body.nickname or body.user_id)
    paper_ids = PACK_SPEC.get("exam_paper")  # 允许题材包自定义试卷
    from .pack_data import EXAM_PAPER
    ids = paper_ids or EXAM_PAPER
    paper = {"id": uuid.uuid4().hex[:8], "pack_id": body.pack_id,
             "questions": [QUESTION_MAP[i] for i in ids]}
    sid = uuid.uuid4().hex
    nonce = uuid.uuid4().hex
    db.create_exam_session(session_id=sid, user_id=body.user_id, pack_id=body.pack_id,
                           mode="solo", paper=paper, nonce=nonce)
    return {"session_id": sid, "fsm_state": "EXPLORING", "pack_id": body.pack_id,
            "state_path": list(STATES),
            "unlock": {"passed_labs": 0, "exam_unlocked": False}}


@app.get("/api/session/{session_id}")
def session_get(session_id: str) -> dict:
    s = _load_session(session_id)
    passed = db.passed_task_count(session_id, s["user_id"], s["pack_id"])
    return {"session_id": session_id, "fsm_state": s["fsm_state"], "score": s["score"],
            "unlock": {"passed_labs": passed, "exam_unlocked": passed >= 1}}


@app.post("/api/session/{session_id}/transition")
def session_transition(session_id: str, body: TransitionIn) -> dict:
    s = _load_session(session_id)
    passed = db.passed_task_count(session_id, s["user_id"], s["pack_id"])
    new_state = check_transition(s["fsm_state"], body.target, passed_labs=passed,
                                exam_submitted=s["score"] is not None)
    db.set_fsm_state(session_id, new_state)
    return {"fsm_state": new_state, "passed_labs": passed}


# ================================================================ 实操任务
def _public_task(task: dict) -> dict:
    return {k: v for k, v in task.items() if k != "target"} | {
        "target_label": task["target"]["label"],
        "year_range": task["target"]["year_range"],
    }


def _silk_journey(session: dict) -> dict:
    """陆路 → 海路的连续解锁进度；跳关记录不会提前点亮中间路线。"""
    passed = set(db.passed_task_ids(session["user_id"], session["pack_id"], "lab_node_",
                                    session_id=session["session_id"]))
    completed_node_ids = []
    for node in SILKROAD_NODES:
        if f"lab_node_{node['id']}" not in passed:
            break
        completed_node_ids.append(node["id"])

    completed_set = set(completed_node_ids)
    route_progress = {}
    for route_key, route in ROUTES.items():
        route_nodes = [n for n in SILKROAD_NODES if n["route"] == route_key]
        done = [n for n in route_nodes if n["id"] in completed_set]
        if not done:
            route_progress[route_key] = 0.0
        elif len(done) >= len(route_nodes):
            # 海上最后一个任务节点是亚丁，同时解锁到亚历山大港的尾段。
            route_progress[route_key] = 1.0
        else:
            last = done[-1]
            nearest = min(range(len(route["path"])), key=lambda i: (
                (route["path"][i][0] - last["lat"]) ** 2 +
                (route["path"][i][1] - last["lon"]) ** 2))
            route_progress[route_key] = round(nearest / (len(route["path"]) - 1), 6)

    completed = len(completed_node_ids)
    next_node = SILKROAD_NODES[completed] if completed < len(SILKROAD_NODES) else None
    next_task = TASK_MAP[f"lab_node_{next_node['id']}"] if next_node else None
    return {
        "completed": completed,
        "total": len(SILKROAD_NODES),
        "current_step": min(completed + 1, len(SILKROAD_NODES)),
        "complete": completed == len(SILKROAD_NODES),
        "completed_node_ids": completed_node_ids,
        "route_progress": route_progress,
        "next_task": _public_task(next_task) if next_task else None,
    }


@app.get("/api/lab/journey")
def lab_journey(session_id: str) -> dict:
    return {"journey": _silk_journey(_load_session(session_id))}


@app.post("/api/lab/restart")
def lab_restart(body: LabRestartIn) -> dict:
    """开启独立实操轮次：旧轮次、成绩与成长记录保留，新丝路从长安开始。"""
    old = _load_session(body.session_id)
    user = db.get_user(old["user_id"])
    fresh = session_start(SessionIn(user_id=old["user_id"],
                                    nickname=user["nickname"] if user else old["user_id"],
                                    pack_id=old["pack_id"]))
    fresh["journey"] = _silk_journey(_load_session(fresh["session_id"]))
    return fresh


@app.get("/api/lab/next")
def lab_next(session_id: str, task_id: str | None = None) -> dict:
    s = _load_session(session_id)
    if s["fsm_state"] != "LAB_TASK":
        raise FSMError(403, "FSM_VIOLATION", "当前不在 LAB_TASK 状态，请先进入实操模式")
    tasks = TASKS
    if task_id:
        tasks = [t for t in TASKS if t["task_id"] == task_id]
        if not tasks:
            raise HTTPException(404, "任务不存在")
    # 未指定时按"少练优先"推荐，保证每次进来都有活干
    else:
        tasks = sorted(TASKS, key=lambda t: (db.task_attempts(s["user_id"], s["pack_id"], t["task_id"]),
                                             t["difficulty"] != "普通"))
    task = tasks[0]
    return {"task": _public_task(task),
            "attempts": db.task_attempts(s["user_id"], s["pack_id"], task["task_id"])}


@app.post("/api/lab/submit")
def lab_submit(body: LabSubmitIn) -> dict:
    s = _load_session(body.session_id)
    if s["fsm_state"] != "LAB_TASK":
        raise FSMError(403, "FSM_VIOLATION", "当前不在 LAB_TASK 状态，禁止提交实操")
    task = TASK_MAP.get(body.task_id)
    if not task:
        raise HTTPException(404, "任务不存在")

    # 过程性校验：<600ms 就交卷视为异常节奏（如脚本刷分），累计 5 次直接限流
    suspicious = body.dwell_ms > 0 and body.dwell_ms < 600
    if suspicious:
        stats = db.action_stats(s["user_id"], s["pack_id"])
        if stats["total"] >= 4 and stats["avg_dwell"] and stats["avg_dwell"] < 600:
            raise HTTPException(429, "节奏异常：连续多次在 600ms 内提交，已临时限流")

    result = grading.grade_lab(task, body.year, body.lat, body.lon)
    db.add_action_log(user_id=s["user_id"], pack_id=s["pack_id"], task_id=body.task_id,
                      session_id=body.session_id, action_type=task["type"],
                      payload={"year": body.year, "lat": round(body.lat, 4),
                               "lon": round(body.lon, 4), "suspicious": suspicious},
                      passed=result["passed"], score=result["score"], dwell_ms=body.dwell_ms)

    passed_labs = db.passed_task_count(body.session_id, s["user_id"], s["pack_id"])
    return {"result": result, "suspicious": suspicious,
            "answer_point": {"lat": task["target"]["lat"], "lon": task["target"]["lon"],
                             "label": task["target"]["label"]},
            "unlock": {"passed_labs": passed_labs, "exam_unlocked": passed_labs >= 1},
            "journey": _silk_journey(s)}


@app.post("/api/lab/hint")
def lab_hint(body: LabHintIn) -> dict:
    """学生主动请求提示：后端给出靶点并按“辅助完成”记录，仍由权威进度解锁。"""
    s = _load_session(body.session_id)
    if s["fsm_state"] != "LAB_TASK":
        raise FSMError(403, "FSM_VIOLATION", "当前不在 LAB_TASK 状态，不能使用实操提示")
    task = TASK_MAP.get(body.task_id)
    if not task or task["type"] != "node":
        raise HTTPException(404, "当前丝路节点任务不存在")

    target = task["target"]
    year = target["year_range"][0] + 1
    result = grading.grade_lab(task, year, target["lat"], target["lon"])
    result["score"] = 60
    result["assisted"] = True
    result["verdict"] = f"提示完成：已自动定位{target['label']}，本节点与对应路线已解锁。"
    result["next_hint"] = "观察提示落点与已点亮路段，点击下一站继续。"
    db.add_action_log(user_id=s["user_id"], pack_id=s["pack_id"], task_id=body.task_id,
                      session_id=body.session_id, action_type=task["type"] + "_hint",
                      payload={"year": year, "lat": target["lat"], "lon": target["lon"],
                               "hint_used": True, "suspicious": False},
                      passed=result["passed"], score=result["score"], dwell_ms=body.dwell_ms)
    passed_labs = db.passed_task_count(body.session_id, s["user_id"], s["pack_id"])
    return {"result": result, "suspicious": False, "assisted": True,
            "answer_point": {"lat": target["lat"], "lon": target["lon"],
                             "label": target["label"], "year": year},
            "unlock": {"passed_labs": passed_labs, "exam_unlocked": passed_labs >= 1},
            "journey": _silk_journey(s)}


# ================================================================ 测评
@app.get("/api/exam/paper")
def exam_paper(session_id: str) -> dict:
    s = _load_session(session_id)
    passed = db.passed_task_count(session_id, s["user_id"], s["pack_id"])
    new_state = check_transition(s["fsm_state"], "EXAM_PK", passed_labs=passed,
                                 exam_submitted=s["score"] is not None)
    if new_state != s["fsm_state"]:
        db.set_fsm_state(session_id, new_state)
    return {"session_id": session_id, "fsm_state": new_state,
            "paper_id": s["paper"]["id"], "nonce": s["nonce"],
            "limit_sec": 8 * 90, "questions": _public_paper(s)}


@app.post("/api/exam/restart")
def exam_restart(body: ExamRestartIn) -> dict:
    """已交卷玩家开启独立新测评；旧试卷、答案与成长记录完整保留。"""
    old = _load_session(body.session_id)
    if old["score"] is None:
        raise FSMError(409, "EXAM_NOT_SUBMITTED", "当前测评尚未交卷，请先完成本场测评")
    user = db.get_user(old["user_id"])
    fresh = session_start(SessionIn(user_id=old["user_id"],
                                    nickname=user["nickname"] if user else old["user_id"],
                                    pack_id=old["pack_id"]))
    # 重复测评的解锁资格来自已完成的上一轮，无需重做实操，也不伪造新实操记录。
    db.set_fsm_state(fresh["session_id"], "EXAM_PK")
    return {"session_id": fresh["session_id"], "fsm_state": "EXAM_PK",
            "previous_session_id": old["session_id"], "previous_score": old["score"],
            "unlock": {"passed_labs": 1, "exam_unlocked": True}}


@app.post("/api/exam/submit")
def exam_submit(body: ExamSubmitIn) -> dict:
    s = _load_session(body.session_id)
    # 先验 nonce：交卷成功后 nonce 立即作废，任何重放都落到 409
    if not s["nonce"] or body.nonce != s["nonce"]:
        raise FSMError(409, "DUPLICATE_NONCE", "本场测评已提交或凭证失效（重复提交被拦截）")
    if s["fsm_state"] != "EXAM_PK":
        raise FSMError(403, "FSM_VIOLATION", "当前不在 EXAM_PK 状态，禁止交卷")

    paper = s["paper"]["questions"]
    valid_ids = {q["id"] for q in paper}
    if any(k not in valid_ids for k in body.answers):
        raise HTTPException(422, "答案包含本卷不存在的题号")
    if any(not isinstance(v, int) or v < 0 or v > 5 for v in body.answers.values()):
        raise HTTPException(422, "选项下标非法")

    result = grading.grade_exam(paper, body.answers, body.elapsed_sec)
    stats = db.action_stats(s["user_id"], s["pack_id"])
    prev = db.get_mastery(s["user_id"], s["pack_id"])
    radar = grading.compute_radar(result, stats, prev["wrong"] if prev else None)

    db.save_exam_result(body.session_id, body.answers, result["score"], radar)
    db.mark_nonce_used(body.session_id)
    db.upsert_mastery(s["user_id"], s["pack_id"], radar, result["wrong"])

    return {"score": result["score"], "correct": result["correct"], "total": result["total"],
            "fsm_state": "REVIEW", "details": result["details"],
            "radar": grading.radar_label(radar), "wrong": result["wrong"]}


@app.get("/api/exam/result/{session_id}")
def exam_result(session_id: str) -> dict:
    s = _load_session(session_id)
    details = []
    if s["score"] is not None:
        details = grading.grade_exam(s["paper"]["questions"], s["answers"], 0)["details"]
    return {"fsm_state": s["fsm_state"], "score": s["score"], "radar": s["radar"],
            "answers": s["answers"], "details": details, "submitted_at": s["submitted_at"]}


@app.get("/api/mastery/{user_id}")
def mastery(user_id: str, pack_id: str = PACK_ID) -> dict:
    m = db.get_mastery(user_id, pack_id)
    if not m:
        raise HTTPException(404, "暂无学情画像")
    return {"user_id": user_id, "attempts": m["attempts"], "radar": m["radar"],
            "wrong": m["wrong"], "updated_at": m["updated_at"]}


# ================================================================ 错题本 / 重练
@app.get("/api/review/wrong/{user_id}")
def wrong_book(user_id: str, pack_id: str = PACK_ID) -> dict:
    m = db.get_mastery(user_id, pack_id)
    ids = [qid for qid in (m["wrong"] if m else []) if qid in QUESTION_MAP]
    return {"questions": [public_question(QUESTION_MAP[qid]) for qid in ids], "total": len(ids)}


@app.post("/api/review/practice")
def review_practice(body: ReviewPracticeIn, pack_id: str = PACK_ID) -> dict:
    m = db.get_mastery(body.user_id, pack_id)
    if not m:
        raise HTTPException(404, "暂无错题本")
    wrong_ids = [qid for qid in m["wrong"] if qid in QUESTION_MAP]
    if any(qid not in wrong_ids for qid in body.answers):
        raise HTTPException(422, "答案包含错题本之外的题号")
    details = []
    resolved = []
    for qid, picked in body.answers.items():
        if not isinstance(picked, int) or not 0 <= picked < 4:
            raise HTTPException(422, "选项下标非法")
        q = QUESTION_MAP[qid]
        ok = picked == q["answer"]
        if ok:
            resolved.append(qid)
        details.append({"id": qid, "stem": q["stem"], "picked": picked,
                        "answer": q["answer"], "correct": ok, "explain": q["explain"]})
    remaining = [qid for qid in wrong_ids if qid not in resolved]
    review_score = round(100 * len(resolved) / len(body.answers)) if body.answers else 0
    db.update_wrong(body.user_id, pack_id, remaining, review_score)
    return {"score": review_score, "resolved": resolved, "remaining": remaining,
            "details": details, "total": len(remaining)}


# ================================================================ 扩展：成长 / 教师报告
@app.get("/api/upgrade/profile/{user_id}")
def upgrade_profile(user_id: str, pack_id: str = PACK_ID) -> dict:
    m = db.get_mastery(user_id, pack_id)
    return {"user_id": user_id, "attempts": m["attempts"] if m else 0,
            "radar": m["radar"] if m else None,
            "badges": upgrade.evaluate_badges(user_id, pack_id),
            "missions": upgrade.missions(user_id, pack_id)["missions"]}


@app.get("/api/upgrade/mission/{user_id}")
def upgrade_mission(user_id: str, pack_id: str = PACK_ID) -> dict:
    return upgrade.missions(user_id, pack_id)


@app.get("/api/upgrade/teacher/report")
def upgrade_report(pack_id: str = PACK_ID, role: str = "student") -> dict:
    return upgrade.class_report(pack_id, role)


@app.get("/api/upgrade/teacher/export")
def upgrade_export(kind: str = "scores", pack_id: str = PACK_ID, role: str = "student") -> StreamingResponse:
    report = upgrade.class_report(pack_id, role)
    output = io.StringIO()
    writer = csv.writer(output)
    if kind == "wrong":
        writer.writerow(["题目", "能力维度", "错误次数"])
        rows = [[w["stem"], w.get("dimension") or "", w["count"]] for w in report["wrong_heatmap"]]
        filename = "wrong-questions.csv"
    else:
        writer.writerow(["学生", "成绩", "提交时间"])
        rows = [[s["nickname"], s["score"], s.get("submitted_at") or ""] for s in report["student_scores"]]
        filename = "student-scores.csv"
    for row in rows:
        writer.writerow(["'" + str(v) if str(v).startswith(("=", "+", "-", "@")) else v for v in row])
    content = "\ufeff" + output.getvalue()
    return StreamingResponse(iter([content]), media_type="text/csv; charset=utf-8",
                             headers={"Content-Disposition": f'attachment; filename="{filename}"'})


@app.post("/api/upgrade/badge")
def upgrade_badge(body: BadgeIn) -> dict:
    granted = upgrade.grant_badge(body.user_id, PACK_ID, body.badge_id)
    return {"ok": True, "granted": granted}


@app.post("/api/upgrade/pk-reset")
def upgrade_pk_reset(body: PkResetIn) -> dict:
    reset_at = upgrade.reset_pk(body.user_id, PACK_ID)
    return {"ok": True, "pk_reset_at": reset_at}


# ================================================================ AI 导师
@app.get("/api/ai/tools")
def ai_tools() -> dict:
    return {"whitelist": PACK_SPEC["tools"],
            "note": "导师只能下发白名单 3D 动作，参数经 Pydantic 校验"}


@app.get("/api/ai/status")
def ai_status() -> dict:
    return ai_tutor.llm_status()


@app.post("/api/ai/tutor")
async def ai_tutor_chat(snapshot: ai_tutor.TutorSnapshot) -> StreamingResponse:
    # 状态以防伪造：以数据库中的 FSM 状态为准，快照里的 state 仅作参考
    s = db.get_exam_session(snapshot.session_id)
    if not s:
        raise HTTPException(404, "会话不存在")
    snapshot.state = s["fsm_state"]  # type: ignore[assignment]

    async def gen():
        async for ev in ai_tutor.stream_tutor(snapshot):
            yield ai_tutor.sse_encode(ev["event"], ev["data"])

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ================================================================ PK
@app.get("/api/pk/history")
def pk_history(limit: int = 10) -> dict:
    return {"matches": db.recent_matches(max(1, min(limit, 50)))}


@app.websocket("/ws/pk/{room_code}")
async def pk_socket(ws: WebSocket, room_code: str, nickname: str = "", mode: str = "1v1",
                    token: str = "", user_id: str = "") -> None:
    await arena.handle(ws, room_code, nickname, mode if mode in ("1v1", "class") else "1v1",
                       token, user_id)


# ================================================================ 前端
@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC / "index.html")
