import { useMemo, useRef, useState } from 'react'
import { Bubble, Sender, Welcome } from '@ant-design/x'
import type { BubbleListProps } from '@ant-design/x'
import { Button } from 'antd'
import { RobotOutlined, ClearOutlined } from '@ant-design/icons'
import { streamChat, type ChatMessage, type StudentInfo } from './api/chat'
import MarkdownContent from './components/MarkdownContent'
import StudentCard from './components/StudentCard'
import StudentQueryCard from './components/StudentQueryCard'
import './App.css'

interface UIMessage {
  key: string
  role: 'user' | 'ai'
  content: string
  loading?: boolean
  student?: StudentInfo
  students?: StudentInfo[]
}

const roles: BubbleListProps['role'] = {
  ai: {
    placement: 'start',
    variant: 'filled',
  },
  user: {
    placement: 'end',
    variant: 'filled',
  },
}

function App() {
  const [messages, setMessages] = useState<UIMessage[]>([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const abortRef = useRef<AbortController | null>(null)

  const items = useMemo(
    () =>
      messages.map((m) => ({
        key: m.key,
        role: m.role,
        content: m.content,
        loading: m.loading && !m.content && !m.student && !m.students,
        ...(m.role === 'ai'
          ? {
              contentRender: () => {
                if (m.students) return <StudentQueryCard students={m.students} />
                if (m.student) return <StudentCard student={m.student} />
                return <MarkdownContent content={m.content} streaming={m.loading} />
              },
            }
          : {}),
      })),
    [messages],
  )

  const updateMessage = (key: string, updater: (m: UIMessage) => UIMessage) => {
    setMessages((prev) => prev.map((m) => (m.key === key ? updater(m) : m)))
  }

  const handleSend = async (text: string) => {
    const content = text.trim()
    if (!content || loading) return

    const userKey = `user-${Date.now()}`
    const aiKey = `ai-${Date.now()}`

    // 组装发送给后端的历史（含本次用户输入）
    const history: ChatMessage[] = [
      ...messages.map((m) => ({
        role: (m.role === 'ai' ? 'assistant' : 'user') as ChatMessage['role'],
        content: m.content,
      })),
      { role: 'user', content },
    ]

    setMessages((prev) => [
      ...prev,
      { key: userKey, role: 'user', content },
      { key: aiKey, role: 'ai', content: '', loading: true },
    ])
    setInput('')
    setLoading(true)

    const controller = new AbortController()
    abortRef.current = controller

    try {
      await streamChat(
        history,
        {
          onDelta: (delta) => {
            updateMessage(aiKey, (m) => ({ ...m, content: m.content + delta, loading: false }))
          },
          onStudentCard: (student) => {
            updateMessage(aiKey, (m) => ({ ...m, student, loading: false }))
          },
          onStudentList: (students) => {
            updateMessage(aiKey, (m) => ({ ...m, students, loading: false }))
          },
          onDone: () => {
            updateMessage(aiKey, (m) => ({ ...m, loading: false }))
          },
          onError: (msg) => {
            updateMessage(aiKey, (m) => ({
              ...m,
              content: m.content || `⚠️ 出错了：${msg}`,
              loading: false,
            }))
          },
        },
        controller.signal,
      )
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        updateMessage(aiKey, (m) => ({
          ...m,
          content: m.content || `⚠️ 请求异常：${(err as Error).message}`,
          loading: false,
        }))
      }
    } finally {
      setLoading(false)
      abortRef.current = null
    }
  }

  const handleCancel = () => {
    abortRef.current?.abort()
    setLoading(false)
  }

  const handleClear = () => {
    if (loading) handleCancel()
    setMessages([])
  }

  return (
    <div className="chat-app">
      <header className="chat-header">
        <div className="chat-title">
          <RobotOutlined /> DeepSeek AI Chat
        </div>
        <Button
          type="text"
          icon={<ClearOutlined />}
          onClick={handleClear}
          disabled={messages.length === 0}
        >
          清空
        </Button>
      </header>

      <main className="chat-body">
        {messages.length === 0 ? (
          <Welcome
            className="chat-welcome"
            icon="🤖"
            title="你好，我是 DeepSeek 助手"
            description="基于 LangChain + DeepSeek 的流式对话，随时问我任何问题吧～"
          />
        ) : (
          <Bubble.List className="chat-list" role={roles} items={items} autoScroll />
        )}
      </main>

      <footer className="chat-footer">
        <Sender
          value={input}
          loading={loading}
          onChange={setInput}
          onSubmit={handleSend}
          onCancel={handleCancel}
          placeholder="输入消息，按 Enter 发送…"
        />
      </footer>
    </div>
  )
}

export default App
