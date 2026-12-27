-- ============================================================
-- 智境学堂 · 一底座六表 DDL（history-arena / SQLite）
-- 历史题材包与地理/天文/物理包共用同一套表结构，字段零变更
-- ============================================================
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- 1) 用户表：账号、角色
CREATE TABLE IF NOT EXISTS users (
    user_id      TEXT PRIMARY KEY,
    nickname     TEXT NOT NULL,
    role         TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'teacher')),
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2) 题材包表：pack_spec 全量落库，实现热插拔
CREATE TABLE IF NOT EXISTS topic_packs (
    pack_id        TEXT PRIMARY KEY,
    title          TEXT NOT NULL,
    subject        TEXT NOT NULL,
    version        TEXT NOT NULL,
    spec_json      TEXT NOT NULL,
    knowledge_json TEXT NOT NULL DEFAULT '{}',
    video_path     TEXT,
    enabled        INTEGER NOT NULL DEFAULT 1,
    installed_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 3) 仿真动作日志：每一次时间轴/落点操作留痕，用于过程性校验
CREATE TABLE IF NOT EXISTS sim_action_logs (
    log_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      TEXT NOT NULL,
    pack_id      TEXT NOT NULL,
    task_id      TEXT NOT NULL,
    session_id   TEXT NOT NULL,
    action_type  TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    passed       INTEGER NOT NULL DEFAULT 0,
    score        INTEGER NOT NULL DEFAULT 0,
    dwell_ms     INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_logs_session ON sim_action_logs(session_id);
CREATE INDEX IF NOT EXISTS idx_logs_user_task ON sim_action_logs(user_id, task_id);

-- 4) 考卷会话：FSM 状态 + 试卷快照 + 后端权威得分
CREATE TABLE IF NOT EXISTS exam_sessions (
    session_id   TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL,
    pack_id      TEXT NOT NULL,
    mode         TEXT NOT NULL DEFAULT 'solo' CHECK (mode IN ('solo', 'pk')),
    fsm_state    TEXT NOT NULL DEFAULT 'EXPLORING',
    paper_json   TEXT NOT NULL,
    answer_json  TEXT,
    score        INTEGER,
    radar_json   TEXT,
    nonce        TEXT NOT NULL,
    started_at   TEXT NOT NULL DEFAULT (datetime('now')),
    submitted_at TEXT
);

-- 5) PK 对局：逐题耗时、连击、幽灵兜底标记
CREATE TABLE IF NOT EXISTS pk_matches (
    match_id    TEXT PRIMARY KEY,
    room_code   TEXT NOT NULL,
    pack_id     TEXT NOT NULL,
    mode        TEXT NOT NULL CHECK (mode IN ('1v1', 'class')),
    players_json TEXT NOT NULL,
    rounds_json  TEXT NOT NULL DEFAULT '[]',
    ghost_used  INTEGER NOT NULL DEFAULT 0,
    winner_id   TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pk_room ON pk_matches(room_code);

-- 6) 学情画像：五维雷达 + 错题归因
CREATE TABLE IF NOT EXISTS mastery_profiles (
    user_id     TEXT NOT NULL,
    pack_id     TEXT NOT NULL,
    radar_json  TEXT NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 0,
    wrong_json  TEXT NOT NULL DEFAULT '[]',
    updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (user_id, pack_id)
);
