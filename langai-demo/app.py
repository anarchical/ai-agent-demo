import json
import os

import requests
from dotenv import load_dotenv
from flask import Flask, Response, request, stream_with_context
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from langchain_openai import ChatOpenAI
from pydantic import BaseModel, Field

load_dotenv()

app = Flask(__name__)

# Spring Boot 学生服务地址（由 Flask 服务端转发调用，避免前端跨域）
SPRING_BOOT_URL = os.getenv("SPRING_BOOT_URL", "http://localhost:8080")

# 使用 DeepSeek（兼容 OpenAI API 格式），通过 langchain_openai.ChatOpenAI 接入
llm = ChatOpenAI(
    model=os.getenv("DEEPSEEK_MODEL", "deepseek-chat"),
    api_key=os.getenv("DEEPSEEK_API_KEY"),
    base_url=os.getenv("DEEPSEEK_BASE_URL", "https://api.deepseek.com/v1"),
    temperature=0.7,
    streaming=True,
)


class RecordStudent(BaseModel):
    """当用户想要录入、新增或添加学生信息时调用，从用户的自然语言描述中抽取学生字段。"""

    name: str = Field(description="学生姓名")
    age: int | None = Field(default=None, description="年龄")
    gender: str | None = Field(default=None, description="性别，如 男 / 女")
    studentNo: str | None = Field(default=None, description="学号")
    major: str | None = Field(default=None, description="专业")
    phone: str | None = Field(default=None, description="联系电话")
    email: str | None = Field(default=None, description="电子邮箱")


class QueryStudents(BaseModel):
    """当用户想要查询、查找、检索学生信息时调用。抽取查询条件，所有条件均可为空，全部为空表示查询全部学生。"""

    name: str | None = Field(default=None, description="按姓名关键词筛选")
    gender: str | None = Field(default=None, description="按性别筛选，如 男 / 女")
    major: str | None = Field(default=None, description="按专业关键词筛选")
    studentNo: str | None = Field(default=None, description="按学号关键词筛选")
    keyword: str | None = Field(default=None, description="通用关键词，匹配任意字段")


# 绑定工具：让模型识别「录入」/「查询」意图并抽取相应参数
llm_with_tools = llm.bind_tools([RecordStudent, QueryStudents])

DEFAULT_SYSTEM_PROMPT = (
    "你是一个乐于助人的 AI 助手。"
    "当用户想要录入、新增、添加学生信息（例如提供了姓名、年龄、学号、专业等）时，"
    "调用 RecordStudent 工具抽取字段，缺失的字段留空即可，不要编造。"
    "当用户想要查询、查找、检索学生（例如「查所有学生」「查计算机专业的」「查张三」）时，"
    "调用 QueryStudents 工具抽取查询条件，没有明确条件时留空表示查询全部。"
    "其它任何问题都正常用中文回答。"
)


def fetch_and_filter_students(cond: dict) -> list:
    """从 Spring Boot 拉取全部学生，并按条件在内存中过滤。"""
    resp = requests.get(f"{SPRING_BOOT_URL}/api/students", timeout=10)
    resp.raise_for_status()
    students = resp.json()
    if not isinstance(students, list):
        return []

    def contains(student: dict, field: str, key: str) -> bool:
        needle = cond.get(key)
        if not needle:
            return True
        return str(needle).lower() in str(student.get(field) or "").lower()

    def match(student: dict) -> bool:
        if not contains(student, "name", "name"):
            return False
        if not contains(student, "major", "major"):
            return False
        if not contains(student, "studentNo", "studentNo"):
            return False
        gender = cond.get("gender")
        if gender and str(gender).lower() not in str(student.get("gender") or "").lower():
            return False
        keyword = cond.get("keyword")
        if keyword:
            blob = " ".join(
                str(student.get(f) or "")
                for f in ("name", "gender", "studentNo", "major", "phone", "email")
            )
            if str(keyword).lower() not in blob.lower():
                return False
        return True

    return [s for s in students if match(s)]


@app.get("/health")
def health():
    return {"status": "ok"}


def sse_format(data: dict, event: str | None = None) -> str:
    """将数据格式化为 SSE 协议帧。"""
    lines = []
    if event:
        lines.append(f"event: {event}")
    lines.append(f"data: {json.dumps(data, ensure_ascii=False)}")
    return "\n".join(lines) + "\n\n"


def build_messages(payload: dict) -> list:
    """根据请求体构造 LangChain 消息列表。

    支持两种形式：
    - {"message": "单条用户消息"}
    - {"messages": [{"role": "user|assistant|system", "content": "..."}]}
    """
    system_prompt = payload.get("system", DEFAULT_SYSTEM_PROMPT)
    messages = [SystemMessage(content=system_prompt)]

    history = payload.get("messages")
    if isinstance(history, list) and history:
        role_map = {"user": HumanMessage, "assistant": AIMessage, "system": SystemMessage}
        for item in history:
            role = item.get("role", "user")
            content = item.get("content", "")
            cls = role_map.get(role, HumanMessage)
            messages.append(cls(content=content))
    else:
        messages.append(HumanMessage(content=payload.get("message", "")))

    return messages


@app.post("/chat")
def chat():
    """SSE 流式聊天接口。

    普通问题：流式返回文本；
    录入学生意图：模型调用 RecordStudent 工具，通过 student_card 事件返回抽取到的字段，
    交由前端用 x-card 渲染成可编辑的确认卡片。
    """
    payload = request.get_json(silent=True) or {}
    messages = build_messages(payload)

    @stream_with_context
    def generate():
        try:
            gathered = None
            for chunk in llm_with_tools.stream(messages):
                gathered = chunk if gathered is None else gathered + chunk
                if chunk.content:
                    yield sse_format({"delta": chunk.content})

            tool_calls = getattr(gathered, "tool_calls", None) if gathered else None
            if tool_calls:
                call = tool_calls[0]
                name = call.get("name")
                args = call.get("args", {})
                if name == "QueryStudents":
                    students = fetch_and_filter_students(args)
                    yield sse_format(
                        {"students": students, "filter": args}, event="student_list"
                    )
                else:
                    yield sse_format({"student": args}, event="student_card")

            yield sse_format({"done": True}, event="done")
        except Exception as exc:  # noqa: BLE001
            yield sse_format({"error": str(exc)}, event="error")

    return Response(
        generate(),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


def _forward(method: str, path: str, **kwargs) -> Response:
    """把请求转发到 Spring Boot 学生服务，并原样返回响应。"""
    url = f"{SPRING_BOOT_URL}{path}"
    try:
        resp = requests.request(method, url, timeout=10, **kwargs)
    except requests.RequestException as exc:
        body = json.dumps({"error": f"调用学生服务失败: {exc}"}, ensure_ascii=False)
        return Response(body, status=502, content_type="application/json")
    return Response(
        resp.content,
        status=resp.status_code,
        content_type=resp.headers.get("Content-Type", "application/json"),
    )


@app.post("/students")
def create_student():
    """录入学生：转发到 Spring Boot 的 POST /api/students。"""
    payload = request.get_json(silent=True) or {}
    return _forward("POST", "/api/students", json=payload)


@app.get("/students")
def list_students():
    """学生列表：转发到 Spring Boot 的 GET /api/students。"""
    return _forward("GET", "/api/students")


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5001, debug=True, threaded=True)
