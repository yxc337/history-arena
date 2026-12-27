"""SQLite 持久层：一底座六表，历史题材只写数据不改结构。"""
from __future__ import annotations

import json
import os
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = Path(os.environ.get("ARENA_DB", ROOT / "data" / "arena.db"))
SCHEMA_PATH = ROOT / "spec" / "schema.sql"

_init_lock = threading.Lock()
_initialized = False


@contextmanager
def conn():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DB_PATH, timeout=10, check_same_thread=False)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys = ON")
    try:
        yield c
        c.commit()
    finally:
        c.close()


def init_db(force: bool = False) -> None:
    """建表 + 写入题材包元数据（幂等）。"""
    global _initialized
    with _init_lock:
        if _initialized and not force:
            return
        ddl = SCHEMA_PATH.read_text(encoding="utf-8")
        with conn() as c:
            c.executescript(ddl)
        _initialized = True
    from .pack_data import PACK_SPEC, KNOWLEDGE  # 延迟导入避免循环

    with conn() as c:
        c.execute(
            """INSERT INTO topic_packs(pack_id, title, subject, version, spec_json,
                                       knowledge_json, video_path, enabled)
               VALUES(?,?,?,?,?,?,?,1)
               ON CONFLICT(pack_id) DO UPDATE SET
                 title=excluded.title, spec_json=excluded.spec_json,
                 knowledge_json=excluded.knowledge_json, version=excluded.version""",
            (PACK_SPEC["pack_id"], PACK_SPEC["title"], PACK_SPEC["subject"],
             PACK_SPEC["version"], json.dumps(PACK_SPEC, ensure_ascii=False),
             json.dumps(KNOWLEDGE, ensure_ascii=False),
             PACK_SPEC["assets"]["intro_video"]),
        )


# ------------------------------------------------------------------ users
def upsert_user(user_id: str, nickname: str, role: str = "student") -> dict:
    with conn() as c:
        c.execute(
            """INSERT INTO users(user_id, nickname, role) VALUES(?,?,?)
               ON CONFLICT(user_id) DO UPDATE SET last_seen_at=datetime('now'),
                 nickname=excluded.nickname""",
            (user_id, nickname, role),
        )
        row = c.execute("SELECT * FROM users WHERE user_id=?", (user_id,)).fetchone()
    return dict(row)


def get_user(user_id: str) -> dict | None:
    with conn() as c:
        row = c.execute("SELECT * FROM users WHERE user_id=?", (user_id,)).fetchone()
    return dict(row) if row else None


# ------------------------------------------------------------- pack / pack spec
def get_pack(pack_id: str) -> dict | None:
    with conn() as c:
        row = c.execute("SELECT * FROM topic_packs WHERE pack_id=?", (pack_id,)).fetchone()
    if not row:
        return None
    d = dict(row)
    d["spec"] = json.loads(d.pop("spec_json"))
    d["knowledge"] = json.loads(d.pop("knowledge_json"))
    return d


def list_packs() -> list[dict]:
    with conn() as c:
        rows = c.execute(
            "SELECT pack_id, title, subject, version, enabled FROM topic_packs ORDER BY installed_at"
        ).fetchall()
    return [dict(r) for r in rows]


# ------------------------------------------------------------------ action logs
def add_action_log(*, user_id, pack_id, task_id, session_id, action_type,
                   payload: dict, passed: bool, score: int, dwell_ms: int) -> int:
    with conn() as c:
        cur = c.execute(
            """INSERT INTO sim_action_logs(user_id, pack_id, task_id, session_id, action_type,
                                           payload_json, passed, score, dwell_ms)
               VALUES(?,?,?,?,?,?,?,?,?)""",
            (user_id, pack_id, task_id, session_id, action_type,
             json.dumps(payload, ensure_ascii=False), int(passed), score, dwell_ms),
        )
        return int(cur.lastrowid)


def passed_task_count(session_id: str, user_id: str, pack_id: str) -> int:
    with conn() as c:
        row = c.execute(
            """SELECT COUNT(DISTINCT task_id) AS n FROM sim_action_logs
               WHERE session_id=? AND user_id=? AND pack_id=? AND passed=1""",
            (session_id, user_id, pack_id),
        ).fetchone()
    return int(row["n"] or 0)


def passed_task_ids(user_id: str, pack_id: str, prefix: str | None = None,
                    session_id: str | None = None) -> list[str]:
    """返回真实达标任务；丝路可按当前实操轮次隔离，支持独立重做。"""
    sql = """SELECT DISTINCT task_id FROM sim_action_logs
             WHERE user_id=? AND pack_id=? AND passed=1"""
    params: list[str] = [user_id, pack_id]
    if session_id:
        sql += " AND session_id=?"
        params.append(session_id)
    if prefix:
        sql += " AND task_id LIKE ?"
        params.append(prefix + "%")
    with conn() as c:
        return [r["task_id"] for r in c.execute(sql, params).fetchall()]


def task_attempts(user_id: str, pack_id: str, task_id: str) -> int:
    with conn() as c:
        row = c.execute(
            """SELECT COUNT(*) AS n FROM sim_action_logs
               WHERE user_id=? AND pack_id=? AND task_id=?""",
            (user_id, pack_id, task_id),
        ).fetchone()
    return int(row["n"] or 0)


def action_stats(user_id: str, pack_id: str) -> dict:
    with conn() as c:
        row = c.execute(
            """SELECT COUNT(*) AS total,
                      COALESCE(SUM(passed),0) AS passed,
                      COALESCE(AVG(dwell_ms),0) AS avg_dwell,
                      COALESCE(AVG(score),0) AS avg_score
               FROM sim_action_logs WHERE user_id=? AND pack_id=?""",
            (user_id, pack_id),
        ).fetchone()
    return dict(row)


# ------------------------------------------------------------------ exam session
def create_exam_session(*, session_id, user_id, pack_id, mode, paper, nonce) -> dict:
    with conn() as c:
        c.execute(
            """INSERT INTO exam_sessions(session_id, user_id, pack_id, mode, fsm_state,
                                         paper_json, nonce)
               VALUES(?,?,?,?,'EXPLORING',?,?)""",
            (session_id, user_id, pack_id, mode, json.dumps(paper, ensure_ascii=False), nonce),
        )
    return get_exam_session(session_id)  # type: ignore[return-value]


def get_exam_session(session_id: str) -> dict | None:
    with conn() as c:
        row = c.execute("SELECT * FROM exam_sessions WHERE session_id=?", (session_id,)).fetchone()
    if not row:
        return None
    d = dict(row)
    d["paper"] = json.loads(d.pop("paper_json"))
    d["answers"] = json.loads(d["answer_json"]) if d["answer_json"] else None
    d["radar"] = json.loads(d["radar_json"]) if d["radar_json"] else None
    return d


def set_fsm_state(session_id: str, state: str) -> None:
    with conn() as c:
        c.execute("UPDATE exam_sessions SET fsm_state=? WHERE session_id=?", (state, session_id))


def save_exam_result(session_id: str, answers: dict, score: int, radar: dict) -> None:
    with conn() as c:
        c.execute(
            """UPDATE exam_sessions
               SET answer_json=?, score=?, radar_json=?, fsm_state='REVIEW',
                   submitted_at=datetime('now')
               WHERE session_id=?""",
            (json.dumps(answers, ensure_ascii=False), score,
             json.dumps(radar, ensure_ascii=False), session_id),
        )


def mark_nonce_used(session_id: str) -> None:
    with conn() as c:
        c.execute("UPDATE exam_sessions SET nonce='' WHERE session_id=?", (session_id,))


# ------------------------------------------------------------------ mastery
def get_mastery(user_id: str, pack_id: str) -> dict | None:
    with conn() as c:
        row = c.execute(
            "SELECT * FROM mastery_profiles WHERE user_id=? AND pack_id=?", (user_id, pack_id)
        ).fetchone()
    if not row:
        return None
    d = dict(row)
    d["radar"] = json.loads(d["radar_json"])
    d["wrong"] = json.loads(d["wrong_json"])
    return d


def upsert_mastery(user_id: str, pack_id: str, radar: dict, wrong: list[str]) -> None:
    old = get_mastery(user_id, pack_id)
    attempts = (old["attempts"] + 1) if old else 1
    with conn() as c:
        c.execute(
            """INSERT INTO mastery_profiles(user_id, pack_id, radar_json, attempts, wrong_json)
               VALUES(?,?,?,?,?)
               ON CONFLICT(user_id, pack_id) DO UPDATE SET
                 radar_json=excluded.radar_json, attempts=excluded.attempts,
                 wrong_json=excluded.wrong_json, updated_at=datetime('now')""",
            (user_id, pack_id, json.dumps(radar, ensure_ascii=False), attempts,
             json.dumps(wrong, ensure_ascii=False)),
        )


def update_wrong(user_id: str, pack_id: str, wrong: list[str], review_score: int | None = None) -> None:
    """错题重练后仅更新错题本与复盘维度，不虚增正式测评次数。"""
    old = get_mastery(user_id, pack_id)
    if not old:
        return
    radar = old["radar"]
    if review_score is not None:
        radar["review"] = max(0, min(100, int(review_score)))
    with conn() as c:
        c.execute(
            "UPDATE mastery_profiles SET wrong_json=?, radar_json=?, updated_at=datetime('now') "
            "WHERE user_id=? AND pack_id=?",
            (json.dumps(wrong, ensure_ascii=False), json.dumps(radar, ensure_ascii=False), user_id, pack_id))


# ------------------------------------------------------------------ pk matches
def create_match(*, match_id, room_code, pack_id, mode, players: list, ghost_used: bool) -> None:
    with conn() as c:
        c.execute(
            """INSERT INTO pk_matches(match_id, room_code, pack_id, mode, players_json, ghost_used)
               VALUES(?,?,?,?,?,?)""",
            (match_id, room_code, pack_id, mode,
             json.dumps(players, ensure_ascii=False), int(ghost_used)),
        )


def finish_match(match_id: str, rounds: list, winner_id: str | None,
                 ghost_used: bool | None = None) -> None:
    with conn() as c:
        if ghost_used is None:
            c.execute(
                """UPDATE pk_matches SET rounds_json=?, winner_id=?, finished_at=datetime('now')
                   WHERE match_id=?""",
                (json.dumps(rounds, ensure_ascii=False), winner_id, match_id),
            )
        else:
            c.execute(
                """UPDATE pk_matches SET rounds_json=?, winner_id=?, ghost_used=?,
                   finished_at=datetime('now') WHERE match_id=?""",
                (json.dumps(rounds, ensure_ascii=False), winner_id, int(ghost_used), match_id),
            )


def recent_matches(limit: int = 20) -> list[dict]:
    with conn() as c:
        rows = c.execute(
            """SELECT match_id, room_code, mode, ghost_used, winner_id, created_at, players_json
               FROM pk_matches WHERE finished_at IS NOT NULL
               ORDER BY created_at DESC LIMIT ?""",
            (limit,),
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        d["players"] = json.loads(d.pop("players_json"))
        out.append(d)
    return out
