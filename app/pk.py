"""WebSocket 多人抢答 PK 引擎（1v1 / 百人课堂 / 3 秒幽灵兜底）

服务端权威：发题时间、答案判定、连击与分数均在服务端计算。
增强能力：30 秒断线重连、迟到补题、每人选项乱序、答题限流、课堂排行榜合并广播、
自定义题、按维度筛题、切屏异常记录、完赛重开。前端只提交显示选项下标。
"""
from __future__ import annotations

import asyncio
import json
import random
import time
import uuid
from dataclasses import dataclass, field

from fastapi import WebSocket, WebSocketDisconnect

from . import db, grading
from .pack_data import GHOST_TRACE, PACK_ID, QUESTION_MAP, PK_POOL, public_question

ROUND_LIMIT_MS = 15_000
ROUNDS_PER_MATCH = 5
GHOST_WAIT_SEC = 3.0
ROOM_MAX = 100
RECONNECT_GRACE_SEC = 30.0
ANSWER_MIN_INTERVAL_SEC = 0.15
BOARD_COALESCE_SEC = 0.5


@dataclass
class Player:
    pid: str
    nickname: str
    token: str
    user_id: str = ""
    ws: WebSocket | None = None
    is_ghost: bool = False
    connected: bool = True
    score: int = 0
    combo: int = 0
    correct: int = 0
    answered: bool = False
    last_points: int = 0
    last_elapsed_ms: int | None = None
    option_order: list[int] = field(default_factory=list)
    integrity_events: list[dict] = field(default_factory=list)
    last_answer_at: float = 0.0
    disconnected_at: float = 0.0

    def public(self, reveal: bool = False) -> dict:
        d = {"pid": self.pid, "nickname": self.nickname, "score": self.score,
             "combo": self.combo, "correct": self.correct, "is_ghost": self.is_ghost,
             "connected": self.connected, "integrity_count": len(self.integrity_events)}
        if reveal:
            d["last_points"] = self.last_points
            d["last_elapsed_ms"] = self.last_elapsed_ms
        return d

    def reset_score(self) -> None:
        self.score = self.combo = self.correct = 0
        self.answered = False
        self.last_points = 0
        self.last_elapsed_ms = None
        self.option_order = []
        self.integrity_events = []


@dataclass
class Room:
    code: str
    mode: str = "1v1"
    pack_id: str = PACK_ID
    players: dict[str, Player] = field(default_factory=dict)
    state: str = "lobby"
    q_ids: list[str] = field(default_factory=list)
    index: int = 0
    started_at: float = 0.0
    question_started_at: float = 0.0
    round_task: asyncio.Task | None = None
    ghost_task: asyncio.Task | None = None
    board_task: asyncio.Task | None = None
    matchmake_task: asyncio.Task | None = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    match_id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    ghost_used: bool = False
    rounds: list[dict] = field(default_factory=list)
    custom: dict[str, dict] = field(default_factory=dict)
    filters: dict = field(default_factory=dict)

    async def send(self, p: Player, payload: dict) -> None:
        if p.ws is None or not p.connected:
            return
        try:
            await p.ws.send_text(json.dumps(payload, ensure_ascii=False))
        except Exception:
            pass

    async def broadcast(self, payload: dict) -> None:
        await asyncio.gather(*[self.send(p, payload) for p in list(self.players.values())],
                             return_exceptions=True)

    def leaderboard(self) -> list[dict]:
        board = sorted(self.players.values(), key=lambda p: (-p.score, -p.correct))
        return [p.public() for p in board[:10]]

    def real_count(self) -> int:
        return sum(1 for p in self.players.values() if not p.is_ghost and p.connected)

    def question_by_id(self, qid: str) -> dict:
        return self.custom.get(qid) or QUESTION_MAP[qid]

    def pool(self) -> list[str]:
        ids = list(PK_POOL) + list(self.custom.keys())
        dimension = self.filters.get("dimension")
        kind = self.filters.get("kind")
        if dimension and dimension != "all":
            ids = [qid for qid in ids if self.question_by_id(qid).get("dimension") == dimension]
        if kind == "scene":
            ids = [qid for qid in ids if self.question_by_id(qid).get("type") == "scene"]
        return ids or list(PK_POOL)

    def queue_board(self) -> None:
        if self.mode != "class":
            return
        if self.board_task and not self.board_task.done():
            return
        self.board_task = asyncio.create_task(self._flush_board())

    async def _flush_board(self) -> None:
        await asyncio.sleep(BOARD_COALESCE_SEC)
        await self.broadcast({"type": "leaderboard", "leaderboard": self.leaderboard(),
                              "member_count": self.real_count()})


class Arena:
    def __init__(self) -> None:
        self.rooms: dict[str, Room] = {}

    def room(self, code: str, mode: str = "1v1") -> Room:
        if code not in self.rooms:
            self.rooms[code] = Room(code=code, mode=mode)
        return self.rooms[code]

    async def handle(self, ws: WebSocket, code: str, nickname: str, mode: str,
                     token: str = "", user_id: str = "") -> None:
        await ws.accept()
        room = self.room(code, mode)
        cap = ROOM_MAX if room.mode == "class" else 2

        player = None
        if token:
            player = next((p for p in room.players.values()
                           if not p.is_ghost and p.token == token and not p.connected), None)
        if player is None and room.real_count() >= cap:
            await ws.send_text(json.dumps({"type": "error", "code": "ROOM_FULL"}, ensure_ascii=False))
            await ws.close()
            return

        reconnected = player is not None
        if player is None:
            pid = uuid.uuid4().hex[:8]
            player = Player(pid=pid, nickname=nickname or f"选手{pid[:4]}",
                            token=token or uuid.uuid4().hex, user_id=user_id, ws=ws)
            room.players[pid] = player
        else:
            player.ws = ws
            player.connected = True
            player.disconnected_at = 0.0
            if nickname:
                player.nickname = nickname
            if user_id:
                player.user_id = user_id

        await room.send(player, {"type": "joined", "pid": player.pid, "token": player.token,
                                 "room": code, "mode": room.mode, "reconnected": reconnected,
                                 "ghost_wait_sec": GHOST_WAIT_SEC,
                                 "reconnect_grace_sec": RECONNECT_GRACE_SEC,
                                 "member_count": room.real_count()})
        if room.state == "lobby":
            await room.broadcast({"type": "lobby", "room": code, "mode": room.mode,
                                  "players": [p.public() for p in room.players.values()],
                                  "member_count": room.real_count(),
                                  "leaderboard": room.leaderboard()})
        else:
            await room.broadcast({"type": "leaderboard", "leaderboard": room.leaderboard(),
                                  "member_count": room.real_count()})

        # 迟到 / 重连补发当前题目；揭秘阶段同时补发结果。
        if room.state in ("playing", "reveal") and room.index < len(room.q_ids):
            q = room.question_by_id(room.q_ids[room.index])
            if not player.option_order:
                player.option_order = list(range(len(q["options"])))
                random.shuffle(player.option_order)
            await self._send_question(room, player, q)
            if room.state == "reveal":
                await self._send_reveal(room, player, q)
        elif room.state == "finished":
            board = sorted(room.players.values(), key=lambda p: -p.score)
            await room.send(player, {"type": "finished", "match_id": room.match_id,
                                     "winner": board[0].pid if board else None,
                                     "ghost_used": room.ghost_used,
                                     "leaderboard": [p.public(reveal=True) for p in board],
                                     "rounds": room.rounds})

        if room.mode == "1v1" and room.real_count() >= 2:
            # 匹配到真人：幽灵立即退场，其分数不再计入本场与排行榜
            await self._dismiss_ghost(room)
            if room.state == "lobby":
                if room.matchmake_task and not room.matchmake_task.done():
                    room.matchmake_task.cancel()
                asyncio.create_task(self._start(room))
        elif room.mode == "1v1" and room.state == "lobby":
            self._ensure_matchmake(room)

        try:
            while True:
                raw = await ws.receive_text()
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    continue
                await self._on_message(room, player, msg)
        except (WebSocketDisconnect, Exception):
            pass
        finally:
            await self._drop(room, player.pid)

    def _ensure_matchmake(self, room: Room) -> None:
        if room.matchmake_task and not room.matchmake_task.done():
            return
        room.matchmake_task = asyncio.create_task(self._matchmake(room))

    async def _dismiss_ghost(self, room: Room) -> None:
        """真人对手到位后移除幽灵：停任务、清分数、刷新排行榜。"""
        ghost = room.players.pop("ghost", None)
        if ghost is None:
            return
        if room.ghost_task and not room.ghost_task.done():
            room.ghost_task.cancel()
        room.ghost_used = False
        await room.broadcast({"type": "ghost_removed",
                              "reason": "已匹配到真人对手，幽灵退场且其分数不计入本场",
                              "leaderboard": room.leaderboard(),
                              "member_count": room.real_count()})

    async def _matchmake(self, room: Room) -> None:
        deadline = time.monotonic() + GHOST_WAIT_SEC
        while time.monotonic() < deadline:
            if room.real_count() >= 2:
                await self._start(room)
                return
            await asyncio.sleep(0.2)
        if room.real_count() == 1 and room.state == "lobby":
            ghost = Player(pid="ghost", nickname="幽灵对手（历史答题回放）",
                           token="ghost", is_ghost=True, connected=False)
            room.players["ghost"] = ghost
            room.ghost_used = True
            await room.broadcast({"type": "ghost_joined", "after_sec": GHOST_WAIT_SEC,
                                  "reason": "3 秒内未匹配到真人，已启用幽灵兜底"})
            await self._start(room)

    async def _start(self, room: Room, filters: dict | None = None) -> None:
        if room.state != "lobby":
            return
        room.state = "playing"
        if filters:
            room.filters = filters
        pool = room.pool()
        random.shuffle(pool)
        room.q_ids = pool[:ROUNDS_PER_MATCH]
        room.index = 0
        room.rounds = []
        for p in room.players.values():
            p.reset_score()
        db.create_match(match_id=room.match_id, room_code=room.code, pack_id=room.pack_id,
                        mode=room.mode,
                        players=[{**p.public(), "user_id": p.user_id}
                                 for p in room.players.values()],
                        ghost_used=room.ghost_used)
        await room.broadcast({"type": "start", "rounds": len(room.q_ids),
                              "limit_ms": ROUND_LIMIT_MS, "match_id": room.match_id,
                              "players": [p.public() for p in room.players.values()]})
        await asyncio.sleep(0.6)
        await self._next_round(room)

    async def _next_round(self, room: Room) -> None:
        if room.index >= len(room.q_ids):
            await self._finish(room)
            return
        q = room.question_by_id(room.q_ids[room.index])
        for p in room.players.values():
            p.answered = False
            p.last_points = 0
            p.last_elapsed_ms = None
            p.option_order = list(range(len(q["options"])))
            if not p.is_ghost:
                random.shuffle(p.option_order)
        room.question_started_at = time.monotonic()
        room.state = "playing"

        await asyncio.gather(*[self._send_question(room, p, q)
                               for p in list(room.players.values()) if p.connected],
                             return_exceptions=True)
        if room.ghost_used and "ghost" in room.players:
            room.ghost_task = asyncio.create_task(self._ghost_play(room, q))
        room.round_task = asyncio.create_task(self._round_timeout(room))

    async def _send_question(self, room: Room, player: Player, q: dict) -> None:
        public = public_question(q)
        if player.option_order and len(player.option_order) == len(public["options"]):
            public["options"] = [public["options"][i] for i in player.option_order]
        await room.send(player, {
            "type": "question", "index": room.index, "total": len(room.q_ids),
            "limit_ms": ROUND_LIMIT_MS, "server_ts": time.time(), "question": public,
        })

    async def _ghost_play(self, room: Room, q: dict) -> None:
        trace = GHOST_TRACE[room.index % len(GHOST_TRACE)]
        await asyncio.sleep(max(0.4, trace["elapsed_ms"] / 1000))
        if room.state != "playing" or room.index >= len(room.q_ids):
            return
        if room.q_ids[room.index] != q["id"]:
            return
        ghost = room.players.get("ghost")
        if not ghost or ghost.answered:
            return
        choice = q["answer"] if trace["correct"] else (q["answer"] + 1) % len(q["options"])
        await self._apply_answer(room, ghost, choice, synthetic_elapsed=trace["elapsed_ms"])

    async def _round_timeout(self, room: Room) -> None:
        await asyncio.sleep(ROUND_LIMIT_MS / 1000)
        await self._reveal(room)

    async def _on_message(self, room: Room, player: Player, msg: dict) -> None:
        t = msg.get("type")
        if t == "answer":
            choice = msg.get("choice")
            if isinstance(choice, int):
                await self._apply_answer(room, player, choice)
        elif t == "start" and room.mode == "class" and room.state == "lobby":
            if room.real_count() >= 1:
                filters = msg.get("filters") if isinstance(msg.get("filters"), dict) else {}
                await self._start(room, filters)
        elif t == "restart" and room.state == "finished":
            await self._restart(room)
        elif t == "add_question" and room.mode == "class" and room.state == "lobby":
            self._add_custom_question(room, msg)
            await room.broadcast({"type": "custom_added", "count": len(room.custom)})
        elif t == "teacher_sync":
            lat, lon = msg.get("lat"), msg.get("lon")
            if isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
                await room.broadcast({"type": "teacher_sync", "lat": lat, "lon": lon,
                                      "dynasty": msg.get("dynasty"), "label": msg.get("label")})
        elif t == "integrity":
            event = str(msg.get("event", "unknown"))[:32]
            player.integrity_events.append({"event": event, "round": room.index,
                                            "ts": time.time()})
            if len(player.integrity_events) in (1, 3):
                await room.send(player, {"type": "integrity_warning",
                                         "count": len(player.integrity_events),
                                         "message": "已记录切屏/失焦，请保持当前答题页面"})
        elif t == "ping":
            await room.send(player, {"type": "pong"})

    def _add_custom_question(self, room: Room, msg: dict) -> None:
        stem = str(msg.get("stem", "")).strip()[:160]
        options = msg.get("options")
        answer = msg.get("answer")
        if not stem or not isinstance(options, list) or len(options) != 4:
            return
        options = [str(x).strip()[:60] for x in options]
        if any(not x for x in options) or not isinstance(answer, int) or not 0 <= answer < 4:
            return
        qid = "custom_" + uuid.uuid4().hex[:8]
        room.custom[qid] = {"id": qid, "type": "choice", "dimension": "remembering",
                            "stem": stem, "options": options, "answer": answer,
                            "explain": str(msg.get("explain", "教师自定义题"))[:240]}

    async def _apply_answer(self, room: Room, player: Player, choice: int,
                            synthetic_elapsed: float | None = None) -> None:
        should_reveal = False
        async with room.lock:
            now = time.monotonic()
            if room.state != "playing" or player.answered or not player.connected and not player.is_ghost:
                return
            if not player.is_ghost and now - player.last_answer_at < ANSWER_MIN_INTERVAL_SEC:
                return
            player.last_answer_at = now
            q = room.question_by_id(room.q_ids[room.index])
            if not 0 <= choice < len(q["options"]):
                return
            original = player.option_order[choice] if player.option_order else choice
            elapsed_ms = int(synthetic_elapsed) if synthetic_elapsed is not None else int(
                (now - room.question_started_at) * 1000)
            elapsed_ms = min(elapsed_ms, ROUND_LIMIT_MS)
            ok = original == q["answer"]

            points = grading.pk_points(ok, elapsed_ms, player.combo)
            player.score += points
            player.correct += int(ok)
            player.combo = player.combo + 1 if ok else 0
            player.answered = True
            player.last_points = points
            player.last_elapsed_ms = elapsed_ms

            await room.send(player, {"type": "answer_result", "correct": ok,
                                     "points": points, "combo": player.combo,
                                     "score": player.score})
            await room.broadcast({"type": "answered", "pid": player.pid,
                                  "nickname": player.nickname, "score": player.score,
                                  "points": points, "combo": player.combo,
                                  "is_ghost": player.is_ghost})
            if room.mode == "class":
                room.queue_board()
            else:
                await room.broadcast({"type": "leaderboard",
                                      "leaderboard": room.leaderboard(),
                                      "member_count": room.real_count()})
            should_reveal = room.mode != "class" and all(
                p.answered or not p.connected for p in room.players.values())

        if should_reveal:
            if room.round_task and not room.round_task.done():
                room.round_task.cancel()
            await self._reveal(room)

    async def _send_reveal(self, room: Room, player: Player, q: dict) -> None:
        displayed_answer = q["answer"]
        if player.option_order and q["answer"] in player.option_order:
            displayed_answer = player.option_order.index(q["answer"])
        await room.send(player, {"type": "reveal", "index": room.index,
                                 "answer": displayed_answer, "explain": q["explain"],
                                 "leaderboard": room.leaderboard(),
                                 "players": [p.public(reveal=True) for p in room.players.values()]})

    async def _reveal(self, room: Room) -> None:
        async with room.lock:
            if room.state != "playing":
                return
            room.state = "reveal"
            q = room.question_by_id(room.q_ids[room.index])
            room.rounds.append({
                "index": room.index, "q_id": q["id"], "answer": q["answer"],
                "players": {pid: {"score": p.score, "points": p.last_points,
                                  "elapsed_ms": p.last_elapsed_ms, "answered": p.answered,
                                  "integrity_count": len(p.integrity_events)}
                            for pid, p in room.players.items()},
            })
        await asyncio.gather(*[self._send_reveal(room, p, q)
                               for p in list(room.players.values()) if p.connected],
                             return_exceptions=True)
        current = asyncio.current_task()
        if room.ghost_task and room.ghost_task is not current and not room.ghost_task.done():
            room.ghost_task.cancel()
        await asyncio.sleep(2.0)
        room.index += 1
        await self._next_round(room)

    async def _finish(self, room: Room) -> None:
        room.state = "finished"
        board = sorted(room.players.values(), key=lambda p: -p.score)
        winner = board[0] if board else None
        # 胜者绑定真实账号 user_id（无账号时退回 pid），供主线“同场竞技”权威统计
        winner_id = (winner.user_id or winner.pid) if winner else None
        room.ghost_used = any(p.is_ghost for p in room.players.values())
        db.finish_match(room.match_id, room.rounds, winner_id, ghost_used=room.ghost_used)
        await room.broadcast({"type": "finished", "match_id": room.match_id,
                              "winner": winner.pid if winner else None,
                              "ghost_used": room.ghost_used,
                              "leaderboard": [p.public(reveal=True) for p in board],
                              "rounds": room.rounds})
        asyncio.create_task(self._reap(room.code, 120))

    async def _restart(self, room: Room) -> None:
        for task in (room.round_task, room.ghost_task, room.matchmake_task):
            if task and not task.done():
                task.cancel()
        room.players = {pid: p for pid, p in room.players.items()
                        if p.connected and not p.is_ghost}
        for p in room.players.values():
            p.reset_score()
        room.state = "lobby"
        room.q_ids = []
        room.index = 0
        room.rounds = []
        room.ghost_used = False
        room.match_id = uuid.uuid4().hex[:12]
        await room.broadcast({"type": "lobby", "room": room.code, "mode": room.mode,
                              "players": [p.public() for p in room.players.values()],
                              "member_count": room.real_count(),
                              "leaderboard": room.leaderboard(), "restarted": True})
        if room.mode == "1v1":
            if room.real_count() >= 2:
                await self._start(room)
            else:
                self._ensure_matchmake(room)

    async def _reap(self, code: str, delay: float) -> None:
        await asyncio.sleep(delay)
        room = self.rooms.get(code)
        if room and room.state == "finished" and room.real_count() == 0:
            self.rooms.pop(code, None)

    async def _drop(self, room: Room, pid: str) -> None:
        p = room.players.get(pid)
        if not p or p.is_ghost:
            return
        p.connected = False
        p.ws = None
        p.disconnected_at = time.monotonic()
        await room.broadcast({"type": "left", "pid": pid,
                              "players": [x.public() for x in room.players.values()],
                              "member_count": room.real_count(),
                              "leaderboard": room.leaderboard(),
                              "reconnect_grace_sec": RECONNECT_GRACE_SEC})
        asyncio.create_task(self._reap_player(room, pid))

    async def _reap_player(self, room: Room, pid: str) -> None:
        await asyncio.sleep(RECONNECT_GRACE_SEC)
        p = room.players.get(pid)
        if p and not p.connected and not p.is_ghost:
            room.players.pop(pid, None)
        if room.real_count() == 0 and not any(p.is_ghost for p in room.players.values()):
            if room.state == "lobby" or time.monotonic() - (p.disconnected_at if p else 0) >= 0:
                self.rooms.pop(room.code, None)


arena = Arena()
