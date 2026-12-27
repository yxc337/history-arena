"""扩展层：成就徽章、成长曲线、班级学情报告（在一底座六表之上增量扩展）

设计原则：
  - 不改原有六表 DDL，通过防御性 ALTER TABLE 补列，旧库平滑升级；
  - 所有统计口径都来自 sim_action_logs / exam_sessions / pk_matches，后端权威计算；
  - 前端只读取汇总结果，不回传分数。
"""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime

from . import db
from .pack_data import DYNASTIES, PACK_ID, QUESTION_MAP

# 朝代实操任务总数（与 pack_data 中 DYNASTIES 一一对应）
DYNASTY_TASK_TOTAL = len(DYNASTIES)
SILKROAD_NODE_TOTAL = 19

# 徽章库：id 稳定，desc 为课堂展示文案
BADGE_LIBRARY = [
    {"id": "first_pass", "name": "初出茅庐", "desc": "首次完成一项实操定位", "icon": "🏅"},
    {"id": "full_score", "name": "满分达人", "desc": "实操任务取得满分 100 分", "icon": "🎖️"},
    {"id": "silk_road_all", "name": "丝路行者", "desc": "完成全部丝路节点定位", "icon": "🐪"},
    {"id": "all_dynasty", "name": "通史博闻", "desc": f"完成全部 {DYNASTY_TASK_TOTAL} 个朝代实操定位", "icon": "📜"},
    {"id": "pk_3win", "name": "三连胜", "desc": "PK 对局累计获胜 3 场", "icon": "🔥"},
    {"id": "trade_rich", "name": "富甲一方", "desc": "丝路贸易经营挑战达成现金目标", "icon": "💰"},
    {"id": "battle_master", "name": "战役研判", "desc": "在测评中答对 3 道重大战役题", "icon": "⚔️"},
]


def extend_schema() -> None:
    """防御性补列：列已存在则忽略。旧库直接启动即可。"""
    with db.conn() as c:
        for ddl in (
            "ALTER TABLE mastery_profiles ADD COLUMN badges_json TEXT NOT NULL DEFAULT '[]'",
            "ALTER TABLE mastery_profiles ADD COLUMN growth_history TEXT NOT NULL DEFAULT '[]'",
            "ALTER TABLE mastery_profiles ADD COLUMN missions_json TEXT NOT NULL DEFAULT '[]'",
            "ALTER TABLE mastery_profiles ADD COLUMN pk_reset_at TEXT",
        ):
            try:
                c.execute(ddl)
            except sqlite3.OperationalError:
                pass


def _battle_correct_ids(user_id: str, pack_id: str) -> set[str]:
    """按已交测评的真实答题记录统计战役题，不信任前端上报。"""
    correct = set()
    with db.conn() as c:
        rows = c.execute(
            "SELECT paper_json, answer_json FROM exam_sessions "
            "WHERE user_id=? AND pack_id=? AND score IS NOT NULL",
            (user_id, pack_id)).fetchall()
    for row in rows:
        paper = json.loads(row["paper_json"] or "{}")
        answers = json.loads(row["answer_json"] or "{}")
        for q in paper.get("questions", []):
            if q.get("id", "").startswith("q_b_") and answers.get(q["id"]) == q.get("answer"):
                correct.add(q["id"])
    return correct


def evaluate_badges(user_id: str, pack_id: str = PACK_ID) -> list[dict]:
    """依据真实操作记录判定徽章解锁情况，返回完整徽章墙（含未解锁项）。"""
    with db.conn() as c:
        dyn_tasks = {r["task_id"] for r in c.execute(
            "SELECT DISTINCT task_id FROM sim_action_logs WHERE user_id=? AND pack_id=? "
            "AND passed=1 AND task_id LIKE 'lab_time_%'",
            (user_id, pack_id)).fetchall()}
        node_tasks = {r["task_id"] for r in c.execute(
            "SELECT DISTINCT task_id FROM sim_action_logs WHERE user_id=? AND pack_id=? "
            "AND passed=1 AND task_id LIKE 'lab_node_%'",
            (user_id, pack_id)).fetchall()}
        full_score = c.execute(
            "SELECT COUNT(*) AS n FROM sim_action_logs WHERE user_id=? AND pack_id=? "
            "AND passed=1 AND score>=100", (user_id, pack_id)).fetchone()["n"]
        pk_wins = c.execute(
            "SELECT COUNT(*) AS n FROM pk_matches WHERE winner_id=? AND finished_at IS NOT NULL",
            (user_id,)).fetchone()["n"]

        # 已存徽章时间（保留首次解锁时间，不覆盖）
        stored = {}
        row = c.execute(
            "SELECT badges_json FROM mastery_profiles WHERE user_id=? AND pack_id=?",
            (user_id, pack_id)).fetchone()
        if row and row["badges_json"]:
            for b in json.loads(row["badges_json"]):
                stored[b["id"]] = b.get("unlock_time")

    rules = {
        "first_pass": bool(dyn_tasks or node_tasks),
        "full_score": full_score >= 1,
        "silk_road_all": len(node_tasks) >= SILKROAD_NODE_TOTAL,
        "all_dynasty": len(dyn_tasks) >= DYNASTY_TASK_TOTAL,
        "pk_3win": pk_wins >= 3,
        "trade_rich": False,   # 由贸易通关结算补登
        "battle_master": len(_battle_correct_ids(user_id, pack_id)) >= 3,
    }

    out = []
    now = datetime.now().strftime("%Y-%m-%d %H:%M")
    for badge in BADGE_LIBRARY:
        unlocked = bool(rules.get(badge["id"])) or badge["id"] in stored
        unlock_time = stored.get(badge["id"]) or (now if unlocked else None)
        out.append({**badge, "unlocked": unlocked, "unlock_time": unlock_time})
    return out


def missions(user_id: str, pack_id: str = PACK_ID) -> dict:
    """主线任务线：依据真实实操 / PK 记录实时计算进度，后端权威判定。"""
    with db.conn() as c:
        dyn_tasks = {r["task_id"] for r in c.execute(
            "SELECT DISTINCT task_id FROM sim_action_logs WHERE user_id=? AND pack_id=? "
            "AND passed=1 AND task_id LIKE 'lab_time_%'",
            (user_id, pack_id)).fetchall()}
        node_tasks = {r["task_id"] for r in c.execute(
            "SELECT DISTINCT task_id FROM sim_action_logs WHERE user_id=? AND pack_id=? "
            "AND passed=1 AND task_id LIKE 'lab_node_%'",
            (user_id, pack_id)).fetchall()}
        stored_row = c.execute(
            "SELECT badges_json, pk_reset_at FROM mastery_profiles WHERE user_id=? AND pack_id=?",
            (user_id, pack_id)).fetchone()
        stored_badges = json.loads(stored_row["badges_json"]) if stored_row and stored_row["badges_json"] else []
        pk_reset = (stored_row["pk_reset_at"] if stored_row else None) or ""
        # 同场竞技只统计真人对局：幽灵兜底局（ghost_used=1）不计入胜场；清空 PK 后只算重置时间之后的对局
        pk_wins = c.execute(
            "SELECT COUNT(*) AS n FROM pk_matches WHERE winner_id=? AND finished_at IS NOT NULL "
            "AND ghost_used=0 AND (?='' OR finished_at > ?)",
            (user_id, pk_reset, pk_reset)).fetchone()["n"]
        # 同场竞技完成与否以“最近一场真人对局”的胜负判定：胜方才完成，败方不显示完成
        pk_latest_win = False
        for r in c.execute(
                "SELECT winner_id, players_json FROM pk_matches "
                "WHERE finished_at IS NOT NULL AND ghost_used=0 AND (?='' OR finished_at > ?) "
                "ORDER BY finished_at DESC LIMIT 80", (pk_reset, pk_reset)).fetchall():
            try:
                pl = json.loads(r["players_json"])
            except Exception:
                continue
            if any(p.get("user_id") == user_id for p in pl):
                pk_latest_win = (r["winner_id"] == user_id)
                break

    battle_count = len(_battle_correct_ids(user_id, pack_id))
    trade_done = any(b.get("id") == "trade_rich" for b in stored_badges)
    total = DYNASTY_TASK_TOTAL
    plan = [
        {"id": "m_qin", "icon": "🏛️", "title": "时空启程", "action": "dynasty", "action_text": "去定位",
         "task_id": "lab_time_qin",
         "desc": "完成秦朝疆域与都城定位，熟悉年份和落点双维操作", "done": "lab_time_qin" in dyn_tasks,
         "progress": int("lab_time_qin" in dyn_tasks), "target": 1},
        {"id": "m_silk", "icon": "🐪", "title": "丝路凿空", "action": "silk", "action_text": "去解锁",
         "desc": "在实操中依次点亮 5 个丝路站点", "done": len(node_tasks) >= 5,
         "progress": min(len(node_tasks), 5), "target": 5},
        {"id": "m_silk_all", "icon": "🌊", "title": "陆海通商", "action": "silk", "action_text": "继续丝路",
         "desc": "贯通陆上 12 站与海上 7 站，观看全线彩蛋", "done": len(node_tasks) >= SILKROAD_NODE_TOTAL,
         "progress": min(len(node_tasks), SILKROAD_NODE_TOTAL), "target": SILKROAD_NODE_TOTAL},
        {"id": "m_battle", "icon": "⚔️", "title": "战役研判", "action": "battle", "action_text": "去战役测评",
         "desc": "结合战役地图学习，并在单人测评中答对 3 道战役题；可重复测评补足", "done": battle_count >= 3,
         "progress": min(battle_count, 3), "target": 3},
        {"id": "m_trade", "icon": "💰", "title": "商旅智选", "action": "trade", "action_text": "去经营",
         "desc": "研究跨城价差与路线成本，达成一次丝路贸易现金目标", "done": trade_done,
         "progress": int(trade_done), "target": 1},
        {"id": "m_pk", "icon": "🏆", "title": "同场竞技", "action": "pk", "action_text": "去 PK",
         "desc": "与真人对手同场竞技并取胜；按最近一场真人对局判定，胜方完成、败方不完成", "done": pk_latest_win,
         "progress": int(pk_latest_win), "target": 1},
    ]
    done_count = sum(1 for m in plan if m["done"])
    next_mission = next((m for m in plan if not m["done"]), None)
    return {"missions": plan, "dynasty_total": total, "node_total": SILKROAD_NODE_TOTAL,
            "stats": {"dynasty_done": len(dyn_tasks), "silk_done": len(node_tasks),
                      "battle_correct": battle_count, "pk_wins": pk_wins,
                      "trade_done": trade_done, "mission_done": done_count,
                      "mission_total": len(plan)},
            "next_mission": next_mission}


def grant_badge(user_id: str, pack_id: str, badge_id: str) -> bool:
    """本地游戏（贸易/拼图）完成后补登徽章；已存在则不重复。"""
    with db.conn() as c:
        row = c.execute(
            "SELECT badges_json FROM mastery_profiles WHERE user_id=? AND pack_id=?",
            (user_id, pack_id)).fetchone()
        badges = json.loads(row["badges_json"]) if row and row["badges_json"] else []
        if any(b["id"] == badge_id for b in badges):
            return False
        meta = next((b for b in BADGE_LIBRARY if b["id"] == badge_id), None)
        if not meta:
            return False
        badges.append({**meta, "unlock_time": datetime.now().strftime("%Y-%m-%d %H:%M")})
        c.execute(
            """INSERT INTO mastery_profiles(user_id, pack_id, radar_json, badges_json, growth_history)
               VALUES(?,?,'[]',?,'[]')
               ON CONFLICT(user_id, pack_id) DO UPDATE SET badges_json=excluded.badges_json""",
            (user_id, pack_id, json.dumps(badges, ensure_ascii=False)))
    return True


def reset_pk(user_id: str, pack_id: str = PACK_ID) -> str:
    """清空该账号的多人 PK 战绩：记录重置时间，此后主线“同场竞技”与胜场只统计重置之后的对局。"""
    with db.conn() as c:
        c.execute(
            """INSERT INTO mastery_profiles(user_id, pack_id, radar_json, badges_json, growth_history, pk_reset_at)
               VALUES(?,?,'[]','[]','[]',datetime('now'))
               ON CONFLICT(user_id, pack_id) DO UPDATE SET pk_reset_at=datetime('now')""",
            (user_id, pack_id))
        row = c.execute(
            "SELECT pk_reset_at FROM mastery_profiles WHERE user_id=? AND pack_id=?",
            (user_id, pack_id)).fetchone()
    return row["pk_reset_at"] if row else ""


def add_growth_record(user_id: str, pack_id: str, dimension: str, score: int) -> list[dict]:
    """追加一条成长曲线记录，最多保留 30 条。返回最新曲线。"""
    with db.conn() as c:
        row = c.execute(
            "SELECT growth_history FROM mastery_profiles WHERE user_id=? AND pack_id=?",
            (user_id, pack_id)).fetchone()
        history = json.loads(row["growth_history"]) if row and row["growth_history"] else []
        history.append({"time": datetime.now().strftime("%Y-%m-%d"),
                        "dimension": dimension, "score": int(score)})
        history = history[-30:]
        c.execute(
            """INSERT INTO mastery_profiles(user_id, pack_id, radar_json, growth_history)
               VALUES(?,?,'[]',?)
               ON CONFLICT(user_id, pack_id) DO UPDATE SET growth_history=excluded.growth_history""",
            (user_id, pack_id, json.dumps(history, ensure_ascii=False)))
    return history


def class_report(pack_id: str = PACK_ID, role: str = "student") -> dict:
    """班级学情：参与人数、知识点画像、高频错题与个性化教学建议。"""
    if role != "teacher":
        from fastapi import HTTPException
        raise HTTPException(403, "仅教师账号可查看班级报告")

    with db.conn() as c:
        rows = c.execute(
            "SELECT e.session_id, e.user_id, e.paper_json, e.answer_json, e.score, "
            "e.submitted_at, u.nickname FROM exam_sessions e "
            "LEFT JOIN users u ON u.user_id=e.user_id "
            "WHERE e.pack_id=? AND e.score IS NOT NULL ORDER BY e.submitted_at DESC",
            (pack_id,)).fetchall()

        wrong: dict[str, int] = {}
        dim_total: dict[str, int] = {}
        dim_correct: dict[str, int] = {}
        scores = []
        students = []
        for r in rows:
            scores.append(r["score"])
            students.append({"nickname": r["nickname"] or r["user_id"],
                             "score": r["score"], "submitted_at": r["submitted_at"]})
            paper = json.loads(r["paper_json"])
            questions = paper.get("questions", [])
            answers = json.loads(r["answer_json"]) if r["answer_json"] else {}
            for q in questions:
                picked = answers.get(q["id"])
                ok = picked == q["answer"]
                dim = q.get("dimension", "remembering")
                dim_total[dim] = dim_total.get(dim, 0) + 1
                dim_correct[dim] = dim_correct.get(dim, 0) + int(ok)
                if not ok:
                    wrong[q["id"]] = wrong.get(q["id"], 0) + 1

    top = sorted(wrong.items(), key=lambda x: x[1], reverse=True)[:10]
    wrong_list = [{
        "qid": qid,
        "stem": QUESTION_MAP[qid]["stem"] if qid in QUESTION_MAP else qid,
        "dimension": QUESTION_MAP[qid].get("dimension") if qid in QUESTION_MAP else None,
        "count": cnt,
    } for qid, cnt in top]
    names = {"remembering": "史实识记", "spatiotemporal": "时空定位",
             "reaction": "抢答反应", "transfer": "知识迁移", "review": "复盘订正"}
    profile = [{"key": k, "name": names.get(k, k),
                "accuracy": round(100 * dim_correct.get(k, 0) / dim_total[k])}
               for k in sorted(dim_total, key=lambda x: dim_correct.get(x, 0) / max(1, dim_total[x]))]
    advice = []
    for item in profile[:2]:
        if item["key"] == "spatiotemporal":
            text = "优先安排朝代疆域定位与丝路节点实操，再用 3D 错题复盘巩固。"
        elif item["key"] == "remembering":
            text = "用朝代时间轴进行高频史实回忆，配合课堂快速抢答。"
        elif item["key"] == "transfer":
            text = "增加丝路贸易与疆域对比任务，引导解释历史现象之间的联系。"
        else:
            text = "针对该维度安排短时专项练习，并在下次报告检查提升幅度。"
        advice.append({"dimension": item["name"], "text": text})

    return {
        "total_students": len({r["user_id"] for r in rows}),
        "total_attempts": len(scores),
        "avg_score": round(sum(scores) / len(scores), 1) if scores else 0,
        "wrong_heatmap": wrong_list,
        "knowledge_profile": profile,
        "learning_advice": advice,
        "student_scores": students[:100],
    }
