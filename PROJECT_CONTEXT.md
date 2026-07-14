# 项目上下文（AI 对话 + 自然语言录入/查询学生）

> 压缩上下文快照，用于跨会话延续开发。路径：`/Users/latiao/code/ai-agent`  
> 后续规划详见：[FEATURE_ROADMAP.md](./FEATURE_ROADMAP.md)

## 项目概览

三个子项目协作实现「AI 对话 + 自然语言录入/查询学生」：

| 项目 | 技术栈 | 端口 | 作用 |
|------|--------|------|------|
| `lang-ai-demo` | Flask + LangChain + DeepSeek，uv 管理，Py3.14 | 5001 | AI 后端（编排层）|
| `antdesignx-demo` | Vite + React19 + TS + Ant Design X，pnpm | 5173 | 前端聊天 UI |
| `spring-boot-demo` | Spring Boot 4.1 + JPA + SQLite，Java25，gradle | 8080 | 学生数据服务 |

## 关键架构决策

- 前端只跟 Flask 通信；Vite 代理 `/api → 5001`（rewrite 去掉 `/api`）；Flask 服务端转发到 Spring Boot（无跨域，已移除 flask-cors）
- DeepSeek 用 `ChatOpenAI`（OpenAI 兼容，base_url `https://api.deepseek.com/v1`，model `deepseek-chat`），key 在 `lang-ai-demo/.env`（已 gitignore；**建议轮换，key 曾明文出现**）
- 意图识别用 **LangChain 工具调用**：`bind_tools([RecordStudent, QueryStudents])`，`/chat` 流式累积 chunk，结束时按 `tool_call["name"]` 分发
- 前端用 **@ant-design/x-card**（A2UI v0.9 协议）渲染交互卡片

## SSE 事件协议（Flask `/chat` → 前端）

- `data:{delta}` 流式文本
- `event:student_card`（录入，可编辑）
- `event:student_list`（查询结果）
- `event:done`
- `event:error`

## 已实现功能

1. **流式对话**：`XMarkdown` 渲染 markdown，代码块用 `@ant-design/x` 的 `CodeHighlighter` 高亮，气泡无头像
2. **自然语言录入**：`RecordStudent` 抽取 → x-card 可编辑确认卡片 → 确认 → Flask `POST /students` → Spring Boot 入库
3. **交互式查询**：`QueryStudents` 抽取条件 → Flask 拉全量内存过滤 → x-card 可展开详情列表（只读）

## 核心文件

- `lang-ai-demo/app.py`：`RecordStudent`/`QueryStudents` 模型、`llm_with_tools`、`/chat`（工具分发）、`/students`(POST/GET 转发)、`fetch_and_filter_students()`
- `spring-boot-demo/.../StudentController.java`：`POST /api/students`、`GET /api/students`；实体字段 `id,name(必填),age,gender,studentNo,major,phone,email`
- 前端 `src/`：
  - `api/chat.ts`（SSE 客户端 + `createStudent`）
  - `App.tsx`（消息渲染分发）
  - `components/`：`MarkdownContent.tsx`、`StudentCard.tsx`、`StudentQueryCard.tsx`
  - `main.tsx`（antd `<App>` 包裹）

## x-card 要点（备忘）

- `Box(commands, components, onAction)` + `Card(id=surfaceId)`；命令 `createSurface/updateComponents/updateDataModel`
- 组件注册名首字母大写；`{path:'/x'}` 数据绑定（会被解析成实际值）；字面串（无前导 `/`）不解析
- 组件收到 `onDataChange(path,value)` 双向写回；Button 读 `action.event.name` 调 `onAction`；确认按钮数据从 `payload.context.student.value` 取
- 需 `registerCatalog({catalogId, components})`

## 运行/测试

```bash
cd spring-boot-demo && ./gradlew bootRun   # 你负责
cd lang-ai-demo && uv run python app.py     # 注意先停旧进程（端口5001）
cd antdesignx-demo && pnpm dev              # localhost:5173（用 localhost 非 127.0.0.1）
```

构建前端用 `./node_modules/.bin/vite build`（`pnpm build` 会误判仓库根目录报错）。

## 待办/注意

- 录入、查询的工具调用逻辑**只做了本地导入校验，未跑真实 DeepSeek 端到端联调**
- 5001 端口可能有旧 Flask 进程（旧代码），联调前需重启
- **后续功能规划**见 [FEATURE_ROADMAP.md](./FEATURE_ROADMAP.md)（LangGraph、会话记忆、鉴权、刷新恢复等）
