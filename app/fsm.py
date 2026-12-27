"""底座 FSM 状态机：EXPLORING → LAB_TASK → EXAM_PK → REVIEW

任何越级请求都在服务端拦截，前端状态条只是显示，不参与裁决。
"""
from __future__ import annotations

from dataclasses import dataclass

STATES = ("EXPLORING", "LAB_TASK", "EXAM_PK", "REVIEW")

TRANSITIONS = {
    "EXPLORING": {"LAB_TASK"},
    "LAB_TASK": {"EXPLORING", "EXAM_PK"},
    "EXAM_PK": {"REVIEW", "LAB_TASK"},   # LAB_TASK = 主动放弃本场
    "REVIEW": {"EXPLORING", "EXAM_PK"},
}


@dataclass
class FSMError(Exception):
    status: int
    code: str
    message: str

    def __str__(self) -> str:  # pragma: no cover
        return f"{self.code}: {self.message}"


def check_transition(current: str, target: str, *, passed_labs: int = 0,
                     exam_submitted: bool = False) -> str:
    if target not in STATES:
        raise FSMError(400, "FSM_UNKNOWN_STATE", f"未知状态 {target}")
    if target == current:
        return target
    if target not in TRANSITIONS.get(current, set()):
        raise FSMError(403, "FSM_VIOLATION",
                       f"不允许从 {current} 直接进入 {target}，请按 EXPLORING→LAB_TASK→EXAM_PK→REVIEW 顺序操作")
    if target == "EXAM_PK" and passed_labs < 1:
        raise FSMError(403, "FSM_LAB_REQUIRED", "需先完成至少 1 项实操任务并达标，才能解锁测评")
    if current == "EXAM_PK" and target == "REVIEW" and not exam_submitted:
        raise FSMError(409, "FSM_EXAM_OPEN", "本场测评尚未提交，无法进入复盘")
    return target
