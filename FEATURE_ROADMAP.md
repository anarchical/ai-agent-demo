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
| x-card 交互卡片 | SSE `student_card` / `student_list` 驱动 | **概率性唤起**，依赖模型 tool calling（见 §1.3） |
| X Markdown 流式渲染 | `XMarkdown` + 自定义 code/pre 组件 | 未启用 LaTeX / Mermaid / 内嵌 x-card 等插件 |
| 对话数据流 | 手写 `fetch` + SSE 解析 + `useState` | 未用 X SDK，缺会话/重连/Provider 抽象 |
| X Skill 开发辅助 | 未安装 | 演进功能需自行摸索 Ant Design X 最佳实践 |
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

### 1.3 已知问题 — 交互式卡片偶发不唤起

在使用 AI 对话录入/查询学生信息时，前端有时能正常展示 **x-card 交互式卡片**（`StudentCard` / `StudentQueryCard`），有时却只返回普通 Markdown 文本，卡片不出现。

#### 1.3.1 触发链路

交互式卡片**不是前端自动推断的**，依赖完整链路：

```text
用户输入
  → DeepSeek 调用 RecordStudent / QueryStudents 工具
  → Flask 解析 gathered.tool_calls
  → SSE 推送 event:student_card / event:student_list
  → 前端 onStudentCard / onStudentList 设置 m.student / m.students
  → App.tsx contentRender 渲染卡片组件
```

任意一环未走通，用户只会看到 Markdown 文本（或空白），**不会出现卡片**。

**后端唯一入口**（`langai-demo/app.py`）：只有 `gathered.tool_calls` 非空时，才会发送卡片相关 SSE 事件；否则整轮对话仅有 `delta` 文本 + `done`。

**前端渲染条件**（`antdesignx-demo/src/App.tsx`）：`m.student` / `m.students` 仅来自 SSE 回调，**不会**从 Markdown 正文反推结构化数据。

**SSE 协议**

| 事件 | 数据 | 前端行为 |
|------|------|----------|
| （默认） | `{"delta": "..."}` | 追加文本 |
| `student_card` | `{"student": {...}}` | 渲染录入确认卡片 |
| `student_list` | `{"students": [...], "filter": {...}}` | 渲染查询结果列表 |
| `done` | `{"done": true}` | 结束 loading |
| `error` | `{"error": "..."}` | 显示错误 |

#### 1.3.2 根因分析（按概率排序）

**① 模型未调用工具，改用文字回答（最常见）**

当前配置：`temperature=0.7`、未设置 `tool_choice`、完全依赖 System Prompt 引导。

| 用户说法 | 模型可能行为 | 结果 |
|---------|-------------|------|
| 「帮我录入张三，20岁」 | 调用 `RecordStudent` | ✅ 出现录入卡片 |
| 「帮我录入张三，20岁」 | 文字回复「好的，张三，20岁…」 | ❌ 仅文本 |
| 「查一下张三」 | 文字描述查询结果 | ❌ 无卡片 |
| 「录入这 3 个学生：…」 | 文字列出多人信息 | ❌ 无卡片 |

DeepSeek 通过 OpenAI 兼容 API 做 tool calling 时，**不保证 100% 走 native `tool_calls`**；模型有时将结构化信息写在正文中，后端不识别，前端不出卡片。

**② 流式累积后 `tool_calls` 为空（技术隐患）**

LangChain 流式场景下，工具参数分片到达（`tool_call_chunks`），最终合并进 `tool_calls`。可能出现：合并失败 → `tool_calls` 为空但 `invalid_tool_calls` 有值（**当前代码未处理**）。表现：有文字回复、无卡片，且不稳定。

**③ 只处理第一个工具调用 `tool_calls[0]`**

批量录入时若模型发起多个 tool call，只处理第一个；与 §3.1 批量录入规划相关。

**④ 多轮对话历史丢失卡片上下文**

前端组装历史时只传 `content`，卡片类 AI 消息的 `m.content` 往往为空（结构化数据在 `m.student` / `m.students`）。连续多轮时工具调用率下降；与 §3.2 持久化会话记忆强相关。

**⑤ 意图边界模糊**

如「张三是谁？」「录入」（信息不全）等，模型可能文字追问而非调工具。

**⑥ 前端 / 协议层（相对少见）**

`handleEvent` 不读取 SSE 的 `event:` 行，仅按 JSON 字段分发；当前 payload 形状匹配，一般不是主因。Spring Boot 不可用时走 `event:error`。

#### 1.3.3 现象对照表

| 现象 | 最可能原因 |
|------|-----------|
| 有 Markdown 文字，内容像学生信息，但没卡片 | 模型用文字代替 tool call（①） |
| 完全空白或只有 loading | API Key / 网络 / 后端异常；或流中断 |
| 第一次有卡片，第二轮类似操作没了 | 历史丢失 + 模型不再调工具（④） |
| 「录入 3 个学生」只有部分或没有 | 只处理 `tool_calls[0]`（③） |
| 同样一句话有时有有时无 | `temperature=0.7` + tool calling 不稳定（①） |
| 查询类说法有文字总结，无列表卡片 | 模型自行「回答」，未调 `QueryStudents`（①） |

#### 1.3.4 排查方法

**后端日志**（`langai-demo/app.py` → `generate()` 流结束后）：

```python
print("content:", gathered.content if gathered else None)
print("tool_calls:", getattr(gathered, "tool_calls", None))
print("invalid_tool_calls:", getattr(gathered, "invalid_tool_calls", None))
print("tool_call_chunks:", getattr(gathered, "tool_call_chunks", None))
```

| 日志结果 | 含义 |
|---------|------|
| `tool_calls` 为空，`content` 有内容 | 模型未调工具（①） |
| `invalid_tool_calls` 非空 | 流式解析失败（②） |
| `tool_calls` 有值但前端无卡片 | 查 SSE 传输或前端解析（⑥） |

**浏览器 Network**：DevTools → `/api/chat` EventStream，确认是否有 `event:student_card` / `event:student_list`。

#### 1.3.5 改进方向（与路线图衔接）

| 方向 | 说明 | 关联章节 |
|------|------|----------|
| 强制工具调用 / 意图分类 | 录入/查询场景设置 `tool_choice`，或 invoke 做意图识别 | 短期可独立于 LangGraph |
| 降低 temperature | 改为 `0.1~0.3`，减少随机性 | 短期 |
| 处理 `invalid_tool_calls` | 流式合并失败时 fallback 解析 | 短期 |
| 补全对话历史 | 卡片消息写入可读 `content` 再发给模型 | §3.2 |
| 兜底 structured output | `tool_calls` 为空时从正文再抽一次 | 短期 |
| LangGraph 批量录入 | 多 tool call / 批量 interrupt | §3.1 |

**结论**：卡片是否出现，**完全取决于 DeepSeek 流式结束后是否留下有效的 `tool_calls`**。当前为「软约束 + 流式 chunk 拼接 + 仅处理第一个 tool call」，表现为**概率性唤起**。优先从 **tool calling 可靠性** 与 **流式解析容错** 两方面提升稳定性。

### 1.4 Ant Design X 生态组件集成（X Markdown / X SDK / X Card / X Skill）

Ant Design X 生态由四层组成：**UI 原子组件**（`@ant-design/x`）、**流式 Markdown**（`@ant-design/x-markdown`）、**对话数据流**（`@ant-design/x-sdk`）、**Agent 交互卡片**（`@ant-design/x-card`），以及面向 IDE 的 **开发技能库**（`@ant-design/x-skill`）。下表为各组件定位与本项目集成现状：

| 包名 | 定位 | 本项目现状 | 集成深度 |
|------|------|-----------|----------|
| `@ant-design/x-markdown` | 流式友好、高性能 Markdown 渲染引擎 | 已用于 `MarkdownContent.tsx`（流式 tail + CodeHighlighter） | ⭐⭐ 基础 |
| `@ant-design/x-sdk` | AI 对话数据流管理（请求、解析、状态、Provider） | 未安装；`api/chat.ts` 手写 SSE | ⭐ 未集成 |
| `@ant-design/x-card` | A2UI 协议驱动的 Agent 动态 UI | 已用于录入/查询卡片（v0.9） | ⭐⭐⭐ 核心场景 |
| `@ant-design/x-skill` | Cursor / Claude Code 等 IDE 的开发技能模板 | 未安装 | — 工程侧 |

#### 1.4.1 X Markdown — 流式内容渲染

**核心能力**

- 基于 `marked`，支持 CommonMark / GFM
- **流式渲染**：`streaming.hasNextChunk` / `tail` / 淡入动画，适配 LLM 逐 token 输出
- **插件扩展**：LaTeX 公式、代码高亮、**Mermaid 图表**等
- **自定义组件映射**：通过 `components` 替换 `code`、`pre` 等标签（项目已用于 `CodeHighlighter`）
- 安全默认：无 `dangerouslySetInnerHTML` XSS 风险

**当前用法**（`MarkdownContent.tsx`）：流式 tail + 块级代码走 `@ant-design/x` 的 `CodeHighlighter`。

**深度集成收益**

| 收益 | 说明 | 关联需求 |
|------|------|----------|
| 流式体验更稳 | 专用 Parser 处理未闭合标签，减少流式中途渲染抖动 | 流式对话 |
| 富内容回答 | 启用 LaTeX / Mermaid 插件，AI 可输出公式、流程图 | 普通对话增强 |
| 与 x-card 混排 | Markdown 自定义组件槽位可嵌入 x-card Surface | 录入/查询/批量确认 |
| 与 RICH 范式对齐 | 配合 `Think` / `ThoughtChain` 展示推理过程 | 多步 Agent |
| 减少自研渲染代码 | 统一走 X Markdown 插件体系 | 维护成本 |

**规划动作**：P0 补充 Mermaid 插件；P2 历史消息文本统一 X Markdown 渲染；P4/P5 摘要文字与 x-card 同气泡混排。

#### 1.4.2 X SDK — 对话数据流管理

**核心能力**

| API | 作用 |
|-----|------|
| `XRequest` | 通用流式 HTTP：SSE 分隔符、`transformStream`、超时/重试/abort |
| `XStream` | 底层流解析 |
| `useXChat` | 单会话消息：`onRequest`、`parser`、`defaultMessages`、loading/error |
| `useXConversations` | 多会话列表与 `activeKey` 切换 |
| `CustomChatProvider` | 适配非 OpenAI 标准后端（**Flask 自定义 SSE**） |
| `DeepSeekChatProvider` | DeepSeek 直连（备用） |
| `queueRequest` | 会话未就绪时排队，避免多会话竞态 |

**当前替代方案**：`api/chat.ts` 手写 SSE 解析；`App.tsx` 用 `useState` 管 messages/loading/abort。

**集成收益**

| 收益 | 说明 | 替代/增强 |
|------|------|-----------|
| 统一 SSE 适配 | `CustomChatProvider` + `transformStream` 解析 `student_card` / `student_list` / `delta` | `api/chat.ts` |
| 消息状态机 | `MessageStatus`（loading/updating/success/error/abort） | 手动 `loading` 字段 |
| 结构化 parser | 一条响应拆成「文本 + 卡片」多条 `ParsedMessage` | 单 aiKey 混存 content + student |
| 多会话 | `useXConversations` + `useXChat(conversationKey)` | §3.4 Conversations |
| 历史加载 | async `defaultMessages` 对接 `GET /conversations/{id}/messages` | §3.2 会话记忆 |
| 刷新重连 | `retryInterval` / `streamTimeout` + run 续传 | §3.7 流式恢复 |
| JWT 注入 | `XRequest` middlewares 统一 Authorization | §3.5 鉴权 |
| 卡片历史补全 | parser 序列化卡片为可读 content | §1.3 根因 ④ |

**Flask 适配示意**

```typescript
// CustomChatProvider + transformStream 解析本项目 SSE
// useXChat parser：student_card → StudentCard，delta → Markdown
```

**规划动作**：P0 安装 SDK 并替换 `streamChat`；P1 `useXConversations`；P2 run 续传 + async 历史。

#### 1.4.3 X Card — Agent 驱动交互 UI（A2UI）

**核心能力**

- A2UI v0.9：`createSurface` → `updateComponents` → `updateDataModel` → `deleteSurface`
- 声明式 JSON 命令流（非 AI 生成 HTML），安全、可渐进渲染
- JSON Pointer 数据绑定 + 双向 `onDataChange`
- `onAction` 回传用户操作 → Agent / `/runs/{id}/resume`
- `registerCatalog` 组件目录与类型校验

**当前用法**：前端收到 tool args 后 **`buildInitialCommands()` 本地生成** A2UI 命令；Agent 不直接产出 A2UI 流。

**深度集成收益**

| 收益 | 说明 | 关联需求 |
|------|------|----------|
| Agent-to-UI | 后端/LangGraph SSE 推送 A2UI 命令，前端纯渲染 | 批量录入、多步确认 |
| 渐进式卡片 | 流式过程中字段逐步出现 | 体验 |
| 统一 interrupt | 确认/取消 → `onAction` → resume | §3.1 / §3.3 |
| 批量/变更卡 | 表格预览、before/after 对比 | §3.1 / §3.3 |

**演进路径**

```text
现状：LLM tool_call args → Flask JSON → 前端 buildCommands → x-card
目标：LangGraph → A2UI command stream → SSE → Box 渲染 → onAction → resume
```

**规划动作**：P0 维持 buildCommands + 稳定性；P4 `StudentBatchCard`；P5 `StudentUpdateCard`；P6 后端直出 A2UI。

#### 1.4.4 X Skill — IDE 开发技能库（非运行时）

**定位**：面向 Cursor / Claude Code 的 Agent Skills 模板，**不参与线上运行时**，加速路线图落地。

**内置技能**：`use-x-chat`、`x-chat-provider`、`x-request`、`x-markdown`、x-card 相关模板。

**收益**：加速 P0–P2 前端改造；统一 Ant Design X 最佳实践；降低 Flask SSE 适配成本。

**规划动作**：执行 `npx x-skill` 注册到 Cursor；演进时引用 skill 中的 Provider/parser 模式。

#### 1.4.5 四组件协同架构（目标态）

```text
antdesignx-demo
  X SDK（useXConversations + useXChat + CustomProvider + XRequest）
    → @ant-design/x UI（Bubble / Sender / Conversations）
    → 气泡内：X Markdown（文本/公式/Mermaid）+ X Card（A2UI 交互）
         ↑ SSE（delta + A2UI commands + run events）
langai-demo（Flask + LangGraph）→ springboot-demo

[开发时] X Skill → Cursor 辅助集成代码
```

#### 1.4.6 集成收益总览

| 维度 | 现状 | + X Markdown | + X SDK | + X Card 深化 | + X Skill |
|------|------|-------------|---------|---------------|-----------|
| 流式对话 | 基础 | 富内容/稳定 | 状态机/重连 | — | — |
| 交互卡片 | 概率唤起 | 可混排 | parser 分流 | Agent 直驱 | 加速实现 |
| 多会话 | 无 | — | useXConversations | — | 加速 |
| 刷新恢复 | 丢失 | — | retry/续传 | interrupt 恢复 | — |
| 批量/多步 | 无 | Mermaid 说明 | run 生命周期 | 批量/变更卡 | 加速 |
| 开发效率 | 手写 SSE | 插件即用 | Provider 抽象 | Catalog 复用 | IDE 辅助 |

#### 1.4.7 组件集成实施顺序（并入总路线图）

| 阶段 | X 生态任务 | 产出 |
|------|-----------|------|
| **P0** | 安装 X SDK；`CustomChatProvider` 适配 Flask；`useXChat` parser；注册 X Skill | 替代手写 SSE；卡片消息独立管理 |
| **P0** | X Markdown 启用 Mermaid | AI 回答可含图表 |
| **P1** | `useXConversations` + sessions API | 左侧多会话 |
| **P2** | XRequest retry + run 续传；async `defaultMessages` | 刷新不丢 |
| **P4** | `StudentBatchCard` + `/resume` | 批量录入 |
| **P5** | `StudentUpdateCard` | 多步 Agent |
| **P6** | 后端 A2UI 命令流；Markdown 内嵌 x-card | Agent 直驱 UI |

---

## 2. 总体架构演进

```
┌─────────────────────────────────────────────────────────────────┐
│  antdesignx-demo (5173)                                         │
│  ┌──────────────┐  ┌──────────────────────────────────────────┐ │
│  │ Conversations│  │  Chat Area (Bubble / Sender)               │ │
│  │  (X SDK)      │  │  X Markdown + x-card (A2UI)               │ │
│  │  (左侧会话)   │  │  + 登录页 / 路由守卫                      │ │
│  └──────────────┘  └──────────────────────────────────────────┘ │
│         │  X SDK: useXChat + CustomChatProvider + JWT           │
└─────────┼───────────────────────────────────────────────────────┘
          │ Vite proxy /api
          ▼
┌─────────────────────────────────────────────────────────────────┐
│  langai-demo (5001) — 编排层                                     │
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
                              springboot-demo (8080, student.db)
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
cd langai-demo && uv add langgraph langgraph-checkpoint-sqlite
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
| `springboot-demo/student.db` | Spring Boot | 学生业务数据 |
| `langai-demo/agent.db` | Flask | users, conversations, messages, agent_runs, checkpoints |

**ORM 选型（Flask）**

- 轻量：`sqlite3` 标准库 + 手写 SQL
- 或 `SQLAlchemy`（便于迁移、关系查询）

**初始化**

```python
# langai-demo/db.py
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
    X[X SDK + X Markdown + x-card] --> A[3.6 SQLite 持久化]
    A --> B[3.5 鉴权]
    A --> C[3.2 会话记忆]
    C --> D[3.4 左侧会话管理]
    C --> E[3.7 流式刷新恢复]
    A --> F[3.1 LangGraph]
    F --> G[3.3 多步 Agent]
    F --> H[3.1 批量录入]
    E --> F
    B --> D
    X --> D
    X --> E
```

**建议实施顺序**

| 阶段 | 内容 | 产出 |
|------|------|------|
| **P0** | X SDK 集成 + X Skill 注册 + X Markdown Mermaid | CustomChatProvider 替代手写 SSE（见 §1.4） |
| **P0** | x-card 唤起稳定性（temperature、`invalid_tool_calls`、历史补全） | 录入/查询卡片可靠唤起（见 §1.3） |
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
| `@ant-design/x-sdk` | 新增依赖；`CustomChatProvider` 适配 Flask SSE |
| `hooks/useXChat.ts` | 替代 `App.tsx` 内 messages/loading 状态 |
| `hooks/useXConversations.ts` | 多会话列表与切换（P1） |
| `api/client.ts` | 统一 fetch + JWT + 401；或 XRequest middlewares |
| `api/chat.ts` | 迁移至 X SDK Provider；废弃手写 `handleEvent` |
| `components/MarkdownContent.tsx` | 启用 Mermaid/LaTeX 插件（P0/P6） |
| `App.tsx` | 拆为 `ChatPage`；Bubble 绑定 `parsedMessages` |
| x-card 组件 | 增加 `runId` prop；确认时调 `/resume`；P4/P5 批量/变更卡 |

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
| `POST /chat` | 保留兼容或迁移到 `POST .../runs`；长期可 SSE 推送 A2UI 命令 |
| `App.tsx` 单页 | `ChatLayout` + X SDK `useXConversations` |
| `api/chat.ts` 手写 SSE | X SDK `CustomChatProvider` + `useXChat` parser |
| `MarkdownContent.tsx` | X Markdown 插件化（Mermaid/LaTeX） |
| `StudentCard` | 增加 `onConfirm → /resume`；P6 改为纯 A2UI 渲染 |
| `StudentQueryCard` | 只读，无需改 interrupt 逻辑 |
| 开发流程 | 安装 `@ant-design/x-skill`，Cursor 辅助集成 |
| Spring Boot | 增加 `PUT /api/students/{id}` |

---

## 10. 参考链接

- [LangGraph 文档](https://langchain-ai.github.io/langgraph/)
- [LangGraph SQLite Checkpointer](https://langchain-ai.github.io/langgraph/reference/checkpoints/#langgraph.checkpoint.sqlite.SqliteSaver)
- [Ant Design X 组件总览](https://x.ant.design/components/introduce)
- [Ant Design X SDK 介绍](https://x.ant.design/x-sdks/introduce)
- [useXChat](https://x.ant.design/x-sdks/use-x-chat) / [XRequest](https://x.ant.design/x-sdks/x-request)
- [X Markdown](https://github.com/ant-design/x/tree/main/packages/x-markdown)
- [A2UI / x-card 介绍](https://x.ant.design/x-cards/introduce)
- [X Skill 介绍](https://x.ant.design/x-skills/introduce)
- [Ant Design X Conversations](https://x.ant.design/components/conversations)

---

*文档版本：v1.1 | 基于 2026-07-15 项目现状整理，含 X 生态集成规划（§1.4）*
