# 后续功能规划

> 基于当前架构（Flask + LangChain + DeepSeek + Ant Design X + Spring Boot）的演进方案。  
> 关联文档：[PROJECT_CONTEXT.md](./PROJECT_CONTEXT.md)

---

## 1. 现状与目标

### 1.1 当前能力

| 能力 | 实现方式 | 局限 |
|------|----------|------|
| 流式对话 | `llm.stream()` + SSE | 无服务端会话状态 |
| 单条录入 | `RecordStudent` 工具 + x-card 确认 | 一次只能处理一条 |
| 条件查询 | `QueryStudents` 工具 + 内存过滤 | 无多步联动 |
| 前端状态 | React `useState` | 刷新即丢失 |
| 鉴权 | 无 | 任何人可访问 |

### 1.2 规划目标

| # | 需求 | 核心价值 |
|---|------|----------|
| 1 | LangGraph 工作流 + 批量录入 | 一次自然语言录入多条学生，可控、可追踪 |
| 2 | 持久化会话记忆 | 跨轮、跨刷新保留对话上下文 |
| 3 | 多步 Agent 循环 | 「查→改→确认」等链式业务 |
| 4 | 左侧会话管理（Ant Design X） | 多会话切换、历史回看 |
| 5 | 简单登录认证 | 多用户隔离、接口保护 |
| 6 | SQLite 持久化 | 轻量、与现有 Spring Boot SQLite 一致 |
| 7 | 流式过程中刷新不中断 | 服务端持有生成任务，前端可重连 |

---

## 2. 总体架构演进

```
┌─────────────────────────────────────────────────────────────────┐
│  antdesignx-demo (5173)                                         │
│  ┌──────────────┐  ┌──────────────────────────────────────────┐ │
│  │ Conversations│  │  Chat Area (Bubble / Sender / x-card)    │ │
│  │  (左侧会话)   │  │  + 登录页 / 路由守卫                      │ │
│  └──────────────┘  └──────────────────────────────────────────┘ │
│         │  JWT (localStorage) + conversationId + runId          │
└─────────┼───────────────────────────────────────────────────────┘
          │ Vite proxy /api
          ▼
┌─────────────────────────────────────────────────────────────────┐
│  lang-ai-demo (5001) — 编排层                                     │
│  ┌─────────────┐  ┌──────────────┐  ┌────────────────────────┐ │
│  │ Auth API    │  │ Session API  │  │ LangGraph Agent          │ │
│  │ /auth/*     │  │ /conversations│ │ StateGraph + Checkpointer│ │
│  └─────────────┘  └──────────────┘  │ interrupt / resume       │ │
│         │                │          └────────────────────────┘ │
│         └────────────────┼──────────────────┐                   │
│                          ▼                  ▼                   │
│                   SQLite (agent.db)    requests 转发             │
└──────────────────────────────────────────┼──────────────────────┘
                                           ▼
                              spring-boot-demo (8080, student.db)
```

### 2.1 关键设计原则

1. **会话与 Agent 状态分离**
   - `conversations` / `messages`：面向 UI 的历史记录（人可读）
   - LangGraph `thread_id` + checkpointer：面向 Agent 的运行时状态（工具链、interrupt 点）

2. **流式生成服务端化**
   - 刷新页面不应依赖浏览器里的 `fetch` 连接
   - 生成任务在 Flask 后台跑完并落库；前端通过 `run_id` 订阅或轮询 SSE 续传

3. **SQLite 统一在 Flask 侧**
   - Spring Boot 继续只管 `student` 业务表（`student.db`）
   - Flask 新建 `agent.db` 存用户、会话、消息、运行任务、LangGraph checkpoint

4. **鉴权边界**
   - 前端：登录页 + 路由守卫 + 请求头带 JWT
   - 后端：所有 `/conversations`、`/chat`、`/students` 需校验 `user_id`

---

## 3. 功能逐项分析

### 3.1 LangGraph 工作流 — 批量录入

#### 合理性

| 维度 | 分析 |
|------|------|
| **必要性** | 高。当前 `tool_calls[0]` 只能处理单条；用户说「录入这 3 个学生：…」必然需要循环或批量工具 |
| **LangGraph 价值** | 图结构适合「解析列表 → 逐条校验 → 汇总 → interrupt 确认 → 批量写入 → 报告结果」 |
| **替代方案** | 纯 LangChain `with_structured_output(list[Student])` 可做单次批量抽取，但缺少步骤追踪、失败重试、人在环 |
| **结论** | **值得引入**，批量录入是 LangGraph 的典型场景 |

#### 实现细节

**依赖**

```bash
cd lang-ai-demo && uv add langgraph langgraph-checkpoint-sqlite
```

**图节点设计（批量录入子图）**

```text
START
  → parse_batch        # LLM 抽取 List[StudentInfo]
  → validate_batch     # 校验必填、去重学号
  → build_preview      # 生成预览摘要
  → interrupt_confirm  # 暂停，等待用户确认/修改（前端 x-card 批量列表）
  → [confirmed] write_batch   # 循环 POST Spring Boot
  → [rejected]  END
  → summarize_result   # 成功 N 条、失败 M 条
END
```

**新增工具**

| 工具 | 用途 |
|------|------|
| `RecordStudentsBatch` | 从自然语言抽取多条学生 |
| `CreateStudent` | 单条写入 Spring Boot（Agent 循环调用） |
| `UpdateStudent` | 更新（需 Spring Boot 加 PUT） |
| `QueryStudents` | 保留现有查询逻辑 |

**SSE 事件扩展**

```text
event: student_batch_card
data: {"students": [...], "run_id": "...", "interrupt": true}

event: batch_result
data: {"success": 2, "failed": 1, "details": [...]}
```

**前端**

- 新增 `StudentBatchCard`：x-card 渲染可编辑表格/多条卡片，确认后 `POST /api/runs/{run_id}/resume`

---

### 3.2 持久化会话记忆

#### 合理性

| 维度 | 分析 |
|------|------|
| **必要性** | 高。多轮对话、会话切换、刷新恢复都依赖持久化 |
| **与 LangGraph 关系** | LangGraph checkpointer 存 Agent 状态；还需单独存 UI 消息（含 x-card 结构化 payload） |
| **结论** | **必须做**，且应早于左侧会话管理上线 |

#### 实现细节

**数据模型（agent.db）**

```sql
-- 用户（见 3.5 鉴权）
CREATE TABLE users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  username    TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

-- 会话
CREATE TABLE conversations (
  id          TEXT PRIMARY KEY,          -- UUID
  user_id     INTEGER NOT NULL REFERENCES users(id),
  title       TEXT,                      -- 首条消息摘要或 LLM 生成标题
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- 消息
CREATE TABLE messages (
  id          TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  role        TEXT NOT NULL,             -- user | assistant | system
  content     TEXT,                      -- 纯文本 / markdown
  payload     TEXT,                      -- JSON: student / students / card 状态等
  created_at  TEXT NOT NULL
);

-- LangGraph 运行实例（与 interrupt/resume 绑定）
CREATE TABLE agent_runs (
  id          TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  thread_id   TEXT NOT NULL,             -- LangGraph thread_id
  status      TEXT NOT NULL,             -- running | interrupted | completed | failed
  graph_name  TEXT NOT NULL,             -- chat | batch_record | update_chain
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
```

**API**

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/conversations` | 当前用户的会话列表 |
| POST | `/conversations` | 新建会话 |
| GET | `/conversations/{id}/messages` | 拉取历史消息 |
| PATCH | `/conversations/{id}` | 重命名 / 删除 |

**LangGraph 记忆**

```python
from langgraph.checkpoint.sqlite import SqliteSaver

checkpointer = SqliteSaver.from_conn_string("agent.db")
graph = builder.compile(checkpointer=checkpointer)

# thread_id = conversation_id 或 agent_runs.thread_id
config = {"configurable": {"thread_id": conversation_id}}
```

**上下文窗口策略**

- 近期 N 轮完整消息 + 更早消息的摘要（可选 LLM 压缩）
- 工具结果（查询列表）只保留 ID 或摘要，避免 token 爆炸

---

### 3.3 多步 Agent 循环

#### 合理性

| 维度 | 分析 |
|------|------|
| **必要性** | 中高。「查到张三 → 改专业 → 确认」无法用单次 tool_call 完成 |
| **LangGraph 价值** | ReAct 循环 + `interrupt_before` 天然支持「执行到确认点暂停」 |
| **风险** | 模型可能误操作（未确认就写入）；必须在写库前 `interrupt` |
| **结论** | **值得引入**，与批量录入共用同一 Agent 运行时 |

#### 实现细节

**推荐模式：`create_react_agent` + 自定义 interrupt**

```text
用户: "把张三的专业改成软件工程"
  → QueryStudents(name=张三)
  → 找到 id=1
  → UpdateStudent(id=1, major=软件工程)  # 图在此 interrupt
  → 前端展示 x-card 变更确认卡
  → 用户确认 → resume → PUT /api/students/1
  → 返回成功消息
```

**Spring Boot 需补充**

```java
@PutMapping("/{id}")
public Student update(@PathVariable Long id, @RequestBody Student student) { ... }
```

**新增工具**

```python
class UpdateStudent(BaseModel):
    id: int
    name: str | None = None
    major: str | None = None
    # ...
```

**安全规则（System Prompt + 图条件边）**

- 凡涉及 `CreateStudent` / `UpdateStudent` / 批量写入，**必须**经过 `interrupt_confirm` 节点
- 查询类工具可直接执行

**SSE 事件**

```text
event: student_update_card
data: {"before": {...}, "after": {...}, "run_id": "..."}
```

---

### 3.4 左侧会话管理（Ant Design X Conversations）

#### 合理性

| 维度 | 分析 |
|------|------|
| **必要性** | 高。持久化会话有了之后，UI 必须能切换和管理 |
| **组件选型** | `@ant-design/x` 已内置 `Conversations`，支持 `items`、`activeKey`、`onActiveChange`、`creation`（新建）、`menu`（重命名/删除） |
| **结论** | **合理且现成**，无需自研侧边栏 |

#### 实现细节

**布局**

```text
┌────────────────────────────────────────────┐
│ Header (用户 + 退出)                          │
├────────────┬───────────────────────────────┤
│ Conversations│  Welcome / Bubble.List        │
│ 280px      │  Sender                       │
│ + 新建对话  │                               │
└────────────┴───────────────────────────────┘
```

**前端状态**

```typescript
interface ConversationItem {
  key: string          // conversation_id
  label: string        // title
  timestamp: number
}

// 切换会话：GET /api/conversations/{id}/messages → 恢复 messages 状态
// 新建：POST /api/conversations → 清空当前消息区
```

**与后端联动**

- 列表：`GET /conversations` → 映射为 `Conversations.items`
- 首条用户消息后：PATCH 自动生成 title（可选 LLM：`用一句话概括对话主题`）
- 删除：`DELETE /conversations/{id}`

**依赖**

- 可选引入 `react-router-dom`： `/login`、`/chat/:conversationId?`
- 未登录跳转 `/login`

---

### 3.5 简单登录认证

#### 合理性

| 维度 | 分析 |
|------|------|
| **必要性** | 高。多用户会话隔离、API 保护的基础 |
| **范围控制** | Demo 级：用户名密码 + JWT 即可，无需 OAuth |
| **结论** | **合理**，实现成本低、收益明确 |

#### 实现细节

**后端（Flask）**

```python
# 依赖: pyjwt, werkzeug (密码 hash)
POST /auth/register   # 可选，或预置 demo 用户
POST /auth/login      # 返回 { token, user: { id, username } }
GET  /auth/me         # 校验 token
```

**密码**

```python
from werkzeug.security import generate_password_hash, check_password_hash
```

**JWT**

```python
# payload: { sub: user_id, exp: ... }
# 密钥放 .env: JWT_SECRET
# 有效期: 7d（demo 可延长）
```

**中间件**

```python
@app.before_request
def require_auth():
    if request.path.startswith(("/auth/login", "/auth/register", "/health")):
        return
    # 从 Authorization: Bearer <token> 解析 user_id
    # 注入 g.user_id
```

**前端**

- `src/pages/Login.tsx`：antd `Form` + 用户名/密码
- `token` 存 `localStorage`
- `fetch` 封装：自动带 `Authorization` 头，401 跳转登录

**安全注意（Demo 边界）**

- HTTPS 生产环境必须
- 不在前端存密码
- JWT 密钥不入库、不入 git

---

### 3.6 SQLite 持久化方案

#### 合理性

| 维度 | 分析 |
|------|------|
| **必要性** | 高。需求 2、5、7 都依赖存储 |
| **与现有栈一致** | Spring Boot 已用 SQLite；Flask 侧独立 `agent.db` 避免耦合 |
| **LangGraph 官方支持** | `langgraph-checkpoint-sqlite` 直接复用同一文件或独立 checkpoint 表 |
| **结论** | **合理**，无需引入 PostgreSQL/Redis（除非后续高并发） |

#### 文件规划

| 文件 | 归属 | 内容 |
|------|------|------|
| `spring-boot-demo/student.db` | Spring Boot | 学生业务数据 |
| `lang-ai-demo/agent.db` | Flask | users, conversations, messages, agent_runs, checkpoints |

**ORM 选型（Flask）**

- 轻量：`sqlite3` 标准库 + 手写 SQL
- 或 `SQLAlchemy`（便于迁移、关系查询）

**初始化**

```python
# lang-ai-demo/db.py
def init_db():
    with get_conn() as conn:
        conn.executescript(SCHEMA_SQL)
```

**备份**

- Demo 阶段手动复制 `agent.db` 即可

---

### 3.7 流式过程中刷新 — 会话不中断、不消失

#### 合理性

| 维度 | 分析 |
|------|------|
| **必要性** | 高。纯前端 SSE 绑浏览器连接，刷新必断 |
| **核心思路** | **生成任务服务端化**：连接断开不影响 LangGraph run；前端重连 `run_id` 续读 |
| **结论** | **必须做**，且与 3.2、3.6 强绑定 |

#### 实现细节

**问题本质**

```
当前:  Browser fetch(SSE) ──断开──> Flask generate() 可能异常结束，消息丢失
目标:  Browser ──订阅──> Run 服务 ──读取──> DB 中增量事件
       Flask 后台任务独立跑完 graph.stream()
```

**运行流程**

```text
1. POST /conversations/{id}/runs
   body: { message: "..." }
   → 创建 agent_run(status=running)
   → 后台线程/任务启动 LangGraph
   → 返回 { run_id }

2. GET /runs/{run_id}/stream   (SSE)
   → 从 event_log 表按 offset 推送
   → 客户端 Last-Event-ID / offset 续传

3. 每个 stream chunk 写入 event_log
   → 同时更新 messages（完成后合并为一条 assistant 消息）

4. 刷新页面
   → localStorage 存 activeRunId + conversationId
   → 挂载时检测 running run → 自动 reconnect SSE
```

**event_log 表**

```sql
CREATE TABLE run_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id      TEXT NOT NULL,
  seq         INTEGER NOT NULL,          -- 单调递增
  event       TEXT NOT NULL,             -- delta | student_card | done | ...
  data        TEXT NOT NULL,             -- JSON
  created_at  TEXT NOT NULL,
  UNIQUE(run_id, seq)
);
```

**前端恢复逻辑**

```typescript
// App 挂载
const pending = localStorage.getItem('activeRun')
if (pending) {
  const { runId, conversationId } = JSON.parse(pending)
  reconnectStream(runId, lastSeq)
}

// stream 完成或失败
localStorage.removeItem('activeRun')
```

**interrupt 场景**

- `status=interrupted` 时 run 不结束，等待 `POST /runs/{run_id}/resume`
- 刷新后仍展示 x-card 确认 UI（payload 从 messages 或 run state 恢复）

**技术选型**

| 方案 | 说明 |
|------|------|
| Flask 后台线程 | Demo 够用；进程重启会丢 running run |
| Celery + Redis | 生产级；当前过度 |
| **推荐 Demo** | `threading` + SQLite 事件日志 + 启动时标记 stale run 为 failed |

---

## 4. 功能依赖关系

```mermaid
graph TD
    A[3.6 SQLite 持久化] --> B[3.5 鉴权]
    A --> C[3.2 会话记忆]
    C --> D[3.4 左侧会话管理]
    C --> E[3.7 流式刷新恢复]
    A --> F[3.1 LangGraph]
    F --> G[3.3 多步 Agent]
    F --> H[3.1 批量录入]
    E --> F
    B --> D
```

**建议实施顺序**

| 阶段 | 内容 | 产出 |
|------|------|------|
| **P0** | SQLite + 鉴权 + 会话/消息 CRUD | 多用户、可存历史 |
| **P1** | 左侧 Conversations + 路由 | 多会话 UI |
| **P2** | Run 服务端化 + event_log + 刷新恢复 | 流式不丢 |
| **P3** | LangGraph + checkpointer | Agent 基础设施 |
| **P4** | 批量录入工作流 + x-card | 需求 1 |
| **P5** | 多步更新链 + Spring PUT | 需求 3 |
| **P6** | 上下文压缩、标题生成、错误重试 | 体验 polish |

---

## 5. API 汇总（规划）

| 域 | 方法 | 路径 | 说明 |
|----|------|------|------|
| Auth | POST | `/auth/login` | 登录 |
| Auth | GET | `/auth/me` | 当前用户 |
| Session | GET/POST | `/conversations` | 列表 / 新建 |
| Session | GET/PATCH/DELETE | `/conversations/{id}` | 详情 / 重命名 / 删除 |
| Session | GET | `/conversations/{id}/messages` | 历史消息 |
| Chat | POST | `/conversations/{id}/runs` | 发起一轮对话（返回 run_id） |
| Chat | GET | `/runs/{run_id}/stream` | SSE 订阅（支持 offset 续传） |
| Chat | POST | `/runs/{run_id}/resume` | interrupt 后继续 |
| Chat | GET | `/runs/{run_id}` | 运行状态 |
| Student | POST/GET | `/students` | 保留，需鉴权 |
| Student | PUT | `/students/{id}` | 新增，转发 Spring Boot |

---

## 6. 前端改造要点

| 模块 | 改动 |
|------|------|
| 路由 | `Login` / `ChatLayout`（左 Conversations + 右聊天） |
| `api/client.ts` | 统一 fetch + JWT + 401 处理 |
| `api/chat.ts` | 从直连 `/chat` 改为 `runs` + `stream` 模式 |
| `hooks/useRunStream.ts` | 管理 run 生命周期、重连、localStorage |
| `App.tsx` | 拆为 `ChatPage`，会话 id 驱动消息加载 |
| x-card 组件 | 增加 `runId` prop，确认时调 `/resume` |

---

## 7. 风险与边界

| 风险 | 缓解 |
|------|------|
| LangGraph 学习曲线 | 先用 `create_react_agent`，再逐步拆自定义图 |
| Flask 多线程 + SQLite 写锁 | 写操作串行化；或 `check_same_thread=False` + WAL 模式 |
| DeepSeek 工具链误写入 | 写操作强制 interrupt；前端必须确认 |
| 双 SQLite 文件 | 职责清晰：业务 vs Agent，不合并 |
| Demo 级鉴权 | 文档标明生产需 HTTPS、刷新 token、rate limit |

---

## 8. 验收标准（建议）

| 功能 | 验收用例 |
|------|----------|
| 批量录入 | 「录入张三和李四，都是计算机专业」→ 预览 2 条 → 确认 → DB 新增 2 条 |
| 会话记忆 | 关闭浏览器重开 → 历史消息仍在 |
| 多步 Agent | 「把张三专业改成 AI」→ 查到 → 展示变更卡 → 确认 → 更新成功 |
| 会话管理 | 左侧新建/切换/删除会话，互不影响 |
| 鉴权 | 未登录不可访问 `/conversations`；用户 A 看不到用户 B 的会话 |
| 刷新恢复 | 流式输出过程中 F5 → 自动续传，最终消息完整显示 |
| SQLite | `agent.db` 可备份恢复；checkpoint 可继续 interrupted run |

---

## 9. 与现有代码的衔接

| 现有 | 演进 |
|------|------|
| `app.py` 单文件 | 拆为 `routes/`、`graphs/`、`tools/`、`db/` |
| `POST /chat` | 保留兼容或迁移到 `POST .../runs` |
| `App.tsx` 单页 | `ChatLayout` + `Conversations` |
| `StudentCard` | 增加 `onConfirm → /resume` |
| `StudentQueryCard` | 只读，无需改 interrupt 逻辑 |
| Spring Boot | 增加 `PUT /api/students/{id}` |

---

## 10. 参考链接

- [LangGraph 文档](https://langchain-ai.github.io/langgraph/)
- [LangGraph SQLite Checkpointer](https://langchain-ai.github.io/langgraph/reference/checkpoints/#langgraph.checkpoint.sqlite.SqliteSaver)
- [Ant Design X Conversations](https://x.ant.design/components/conversations)
- [A2UI / x-card 介绍](https://x.ant.design/x-cards/introduce)

---

*文档版本：v1.0 | 基于 2026-07-15 项目现状整理*
