export interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
}

export interface StudentInfo {
  id?: number
  name?: string
  age?: number
  gender?: string
  studentNo?: string
  major?: string
  phone?: string
  email?: string
}

interface StreamCallbacks {
  onDelta: (delta: string) => void
  onStudentCard?: (student: StudentInfo) => void
  onStudentList?: (students: StudentInfo[], filter?: Record<string, unknown>) => void
  onDone?: () => void
  onError?: (message: string) => void
}

/**
 * 调用后端 SSE 流式聊天接口。
 *
 * 后端返回 text/event-stream，每帧形如：
 *   data: {"delta": "文本片段"}
 *   event: student_card\ndata: {"student": {...}}
 *   event: student_list\ndata: {"students": [...], "filter": {...}}
 *   event: done\ndata: {"done": true}
 *   event: error\ndata: {"error": "错误信息"}
 */
export async function streamChat(
  messages: ChatMessage[],
  callbacks: StreamCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages }),
    signal,
  })

  if (!response.ok || !response.body) {
    callbacks.onError?.(`请求失败：HTTP ${response.status}`)
    return
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  while (true) {
    const { value, done } = await reader.read()
    if (done) break

    buffer += decoder.decode(value, { stream: true })

    // SSE 以空行（\n\n）分隔事件帧
    let sepIndex: number
    while ((sepIndex = buffer.indexOf('\n\n')) !== -1) {
      const rawEvent = buffer.slice(0, sepIndex)
      buffer = buffer.slice(sepIndex + 2)
      handleEvent(rawEvent, callbacks)
    }
  }

  if (buffer.trim()) {
    handleEvent(buffer, callbacks)
  }
}

function handleEvent(rawEvent: string, callbacks: StreamCallbacks) {
  const dataLines: string[] = []
  for (const line of rawEvent.split('\n')) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }
  if (dataLines.length === 0) return

  const dataStr = dataLines.join('\n')
  try {
    const parsed = JSON.parse(dataStr)
    if (parsed.error) {
      callbacks.onError?.(parsed.error)
    } else if (Array.isArray(parsed.students)) {
      callbacks.onStudentList?.(parsed.students as StudentInfo[], parsed.filter)
    } else if (parsed.student) {
      callbacks.onStudentCard?.(parsed.student as StudentInfo)
    } else if (parsed.done) {
      callbacks.onDone?.()
    } else if (typeof parsed.delta === 'string') {
      callbacks.onDelta(parsed.delta)
    }
  } catch {
    // 忽略无法解析的帧
  }
}

/** 提交学生信息到后端入库（Flask 转发给 Spring Boot） */
export async function createStudent(student: StudentInfo): Promise<StudentInfo> {
  const response = await fetch('/api/students', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(student),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(text || `入库失败：HTTP ${response.status}`)
  }
  return response.json()
}
