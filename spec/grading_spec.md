# 判分契约 GradingSpec v1

> 唯一权威判分实现：`app/grading.py`。前端只上交**原始观测量**（年份、纬度、经度、选项下标），任何分数都在服务端算出。AI 导师的"验算"调用同一批函数，保证"老师讲的"和"系统判的"同一套口径。

## 1. 空间维度：球面大圆角距

$$\theta = \frac{180}{\pi}\cdot 2\arctan\frac{\sqrt{a}}{\sqrt{1-a}},\quad a=\sin^2\frac{\Delta\varphi}{2}+\cos\varphi_1\cos\varphi_2\sin^2\frac{\Delta\lambda}{2}$$

- 单位：度（°）。1° ≈ 111 km（用 Haversine 换算出公里给用户看）。
- 容差 `angular_tolerance_deg` 默认 **3.5°**（约 389 km），这是"朝代都城/丝路节点在球面上的可辨识范围"，比像素级点击宽松，比省份级宽松。
- 不用欧氏经纬差，避免高纬地区（如撒马尔罕 39.6°N）纵向被压缩后误判。

## 2. 时间维度：存续区间 + 容差

```python
def year_gap(year, start, end):
    if start <= year <= end: return 0.0
    return min(abs(year - start), abs(year - end))
```

- 朝代任务容差 **±2 年**；节点任务容差 **±5 年**（丝路节点活跃期长、史家有分歧）。
- 年份用浮点，支持公元前（负数），时间轴 -260…1949。

## 3. 双维判定与分档（实操任务）

| 时间 | 空间 | passed | score | 教学反馈 |
|---|---|---|---|---|
| 达标 | 达标 | true | **100** | 给出时间误差、角距、公里数 |
| 达标 | 不达标 | false | **60** | 提示该地点所在经纬象限，建议先缩小视角 |
| 不达标 | 达标 | false | **60** | 提示节点活跃期，建议拖回时间区间 |
| 不达标 | 不达标 | false | **30** | 引导先定朝代、再沿河西走廊/海岸线定位 |

- `pass_rule = year_pass AND space_pass`：只有双达标才算"过关"，`passed_labs ≥ 1` 才解锁测评（FSM 硬门槛）。
- 判分结果里回传 `answer_point`（靶心坐标）——**只在判分之后下发**，前端不能提前拿到答案。

## 4. 测评判分

$$score = \mathrm{round}\left(100 \times \frac{correct}{total}\right)$$

- 单人卷 8 题（`EXAM_PAPER`），限时 8×90 s；PK 池 12 题（`PK_POOL`）。
- 交卷请求带 `nonce`，成功后立即作废 → 重放一律 **409**。
- 答案键必须在本次卷面题号内，选项下标 0…5，否则 **422**。
- 请求体 `extra="forbid"`：前端若多传 `score`/`correct` 字段直接 422，杜绝"自报分数"。

## 5. 五维学情雷达

| 维度 key | 名称 | 计算 |
|---|---|---|
| `remembering` | 史实识记 | 本卷该维度题目正确率 |
| `spatiotemporal` | 时空定位 | `0.6 × 卷面正确率 + 40 × 实操通过率` |
| `reaction` | 抢答反应 | `55 + 45 × clamp((15 − 平均每题秒数)/12, 0, 1)` |
| `transfer` | 知识迁移 | 场景题正确率；本卷未覆盖给 60 基线，防虚高 |
| `review` | 复盘订正 | 上次错题在本次的正确率；无历史错题时取卷面值 |

- 全部分值 clamp 到 0…100，落库 `mastery_profiles`，跨场次累积 `attempts/wrong`。

## 6. PK 计分

$$P = \mathrm{round}\big((100 + SpeedBonus)\times ComboMult\big),\quad SpeedBonus=\mathrm{round}\Big(60\times\frac{limit-ms}{limit}\Big)$$

- `limit = 15000 ms`，`ms` 用**服务端锚定的出题时间戳**减收包时间戳，前端改本地计时器无效。
- 连击倍率：0–1 连 1.0、2 连 1.2、≥3 连 1.5；答错 0 分且连击清零。
- 幽灵玩家（1v1 无人时 3 秒生成）走**同一套** `_apply_answer`，分数与真人同口径，不做"放水"。

## 7. 防作弊矩阵

| 攻击面 | 拦截点 | 结果 |
|---|---|---|
| 伪造 FSM 状态（直接调交卷/实操） | `check_transition` + 路由内状态校验 | 403 `FSM_VIOLATION` |
| 自己算好分数传给后端 | Pydantic `extra="forbid"` | 422 |
| 重放交卷请求刷分 | `nonce` 一次性 | 409 `DUPLICATE_NONCE` |
| 网络包里翻答案 | `public_question()` 脱敏（删 answer/explain，场景题换纯 polygon） | 卷面不含答案 |
| 脚本 600 ms 刷实操 | `dwell_ms` + 近 5 次均值 <600 ms | 429 限流 |
| 改前端计时器抢速度分 | 服务端时间戳锚定 | 无效 |
| 让 AI 导师在考试中报答案 | 快照 `state` 用 DB 覆盖 + `exam_lock` 护栏 | 只给思路不给答案 |
| AI 导师下发危险指令（跳转外链、改 DOM） | 4 个工具白名单 + 参数类型校验，越权走 `tool_rejected` | 拒绝并记录 |

## 8. 验收基线

`python3 scripts/smoke_test.py` 覆盖 14 项：健康检查、登录、建会话、越级 403、实操双维判分、伪造 score 422、重复交卷 409、考卷脱敏、五维雷达落库、PK 1v1 含幽灵整场、排行榜落库等。全绿才算交付。
