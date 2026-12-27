"""AI 导师离线单元/接口测试：真实 HTTP 适配器、考试护栏、战役上下文与兜底。"""
from __future__ import annotations

import asyncio
import json
import os
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from app import ai_tutor
from app.battles import BATTLES, BATTLE_MAP


class MockHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        size = int(self.headers.get("Content-Length", "0"))
        self.server.payload = json.loads(self.rfile.read(size))
        self.server.auth = self.headers.get("Authorization")
        if self.server.fail:
            self.send_response(500); self.end_headers(); self.wfile.write(b"mock failure"); return
        body = json.dumps({"choices": [{"message": {"content": "大模型测试回答：长平之战改变了秦赵力量对比。"}}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)

    def log_message(self, *args):
        pass


async def collect(snapshot):
    return [event async for event in ai_tutor.stream_tutor(snapshot)]


class AITutorTest(unittest.TestCase):
    def setUp(self):
        self.base = dict(user_id="tester", session_id="test-session", pack_id="history_dynasty_silkroad",
                         state="EXPLORING", year=-221, message="请讲解长平之战", battle_id="b_changping")

    def test_curriculum_and_battle_tool(self):
        with patch.dict(os.environ, {"AI_TUTOR_BASE_URL": "", "OPENAI_BASE_URL": ""}, clear=False):
            events = asyncio.run(collect(ai_tutor.TutorSnapshot(**self.base)))
        self.assertEqual(events[0]["data"]["engine"], "offline-curriculum")
        text = "".join(e["data"]["text"] for e in events if e["event"] == "token")
        self.assertIn("背景", text)
        self.assertIn("历史影响", text)
        tools = [e["data"] for e in events if e["event"] == "tool"]
        self.assertEqual(tools[0]["name"], "focus_battle")
        self.assertEqual(tools[0]["args"]["battle_id"], "b_changping")

    def test_operation_answer(self):
        data = dict(self.base, battle_id=None, message="我刚才为什么扣分？下一步怎么操作？", state="LAB_TASK",
                    task_id="lab_time_qin", lat=0, lon=0)
        with patch.dict(os.environ, {"AI_TUTOR_BASE_URL": "", "OPENAI_BASE_URL": ""}, clear=False):
            events = asyncio.run(collect(ai_tutor.TutorSnapshot(**data)))
        text = "".join(e["data"]["text"] for e in events if e["event"] == "token")
        self.assertIn("60 分", text)
        self.assertIn("提交我的操作", text)
        self.assertNotIn("长平之战发生于", text)

    def test_exam_context_has_no_answer(self):
        data = dict(self.base, battle_id=None, state="EXAM_PK", question_id="q_qin_unify", message="直接告诉我答案")
        snapshot = ai_tutor.TutorSnapshot(**data)
        context = ai_tutor.build_llm_context(snapshot, ai_tutor.verify_snapshot(snapshot), "exam_lock")
        self.assertNotIn("explanation", context["question"])
        script = "".join(ai_tutor.compose_script(snapshot, ai_tutor.verify_snapshot(snapshot), "exam_lock"))
        self.assertIn("不能直接给答案", script)

    def test_tool_whitelist(self):
        call = ai_tutor.validate_tool_call("focus_battle", {"battle_id": "b_yaksa"})
        self.assertEqual(call.args["battle_id"], "b_yaksa")
        with self.assertRaises(ValueError):
            ai_tutor.validate_tool_call("focus_battle", {"battle_id": "not-exists"})
        with self.assertRaises(ValueError):
            ai_tutor.validate_tool_call("run_any_code", {})

    def test_real_openai_compatible_http_and_fallback(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), MockHandler)
        server.fail = False
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        env = {"AI_TUTOR_BASE_URL": f"http://127.0.0.1:{server.server_port}/v1",
               "AI_TUTOR_MODEL": "mock-history-model", "AI_TUTOR_API_KEY": "test-secret"}
        try:
            with patch.dict(os.environ, env, clear=False):
                events = asyncio.run(collect(ai_tutor.TutorSnapshot(**self.base)))
            self.assertEqual(events[0]["data"]["engine"], "llm")
            self.assertEqual(server.auth, "Bearer test-secret")
            self.assertEqual(server.payload["model"], "mock-history-model")
            payload_text = json.dumps(server.payload, ensure_ascii=False)
            self.assertIn("长平之战", payload_text)
            self.assertIn("上党", payload_text)
            text = "".join(e["data"]["text"] for e in events if e["event"] == "token")
            self.assertIn("大模型测试回答", text)
            server.fail = True
            with patch.dict(os.environ, env, clear=False):
                events = asyncio.run(collect(ai_tutor.TutorSnapshot(**self.base)))
            self.assertEqual(events[0]["data"]["engine"], "offline-fallback")
            self.assertTrue(any(e["event"] == "notice" for e in events))
        finally:
            server.shutdown(); server.server_close(); thread.join(timeout=2)

    def test_battle_curriculum_complete(self):
        self.assertEqual(len(BATTLES), 29)
        for battle in BATTLES:
            for field in ("background", "course", "significance", "forces_note", "battlefield", "key_points", "routes"):
                self.assertIn(field, battle)
            self.assertTrue(battle["key_points"])
            self.assertGreaterEqual(len(battle["routes"]), 2)
        self.assertEqual(BATTLE_MAP["b_changping"]["year"], -260)


if __name__ == "__main__":
    unittest.main(verbosity=2)
