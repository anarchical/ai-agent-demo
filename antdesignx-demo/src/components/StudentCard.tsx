import { useMemo, useRef, useState } from 'react'
import { Box, Card, registerCatalog } from '@ant-design/x-card'
import type { XAgentCommand_v0_9, ActionPayload } from '@ant-design/x-card'
import { Button as AntButton, Input, Alert, App as AntApp } from 'antd'
import { createStudent, type StudentInfo } from '../api/chat'
import './StudentCard.css'

const CATALOG_ID = 'student-catalog'

// 注册本地组件目录（catalog），供 x-card 校验组件属性
registerCatalog({
  catalogId: CATALOG_ID,
  components: {
    Column: { type: 'object', properties: { gap: {} } },
    Row: { type: 'object', properties: { gap: {} } },
    Text: { type: 'object', properties: { text: {}, variant: {} } },
    TextField: {
      type: 'object',
      properties: { label: {}, value: {}, field: {}, placeholder: {}, disabled: {} },
    },
    Button: {
      type: 'object',
      properties: { text: {}, variant: {}, action: {}, disabled: {}, loading: {} },
    },
  },
})

type AnyProps = Record<string, unknown> & {
  children?: React.ReactNode
  onAction?: (name: string, context: Record<string, unknown>) => void
  onDataChange?: (path: string, value: unknown) => void
}

function ColumnComp({ children, gap }: AnyProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: (gap as number) ?? 12 }}>
      {children}
    </div>
  )
}

function RowComp({ children, gap }: AnyProps) {
  return (
    <div style={{ display: 'flex', gap: (gap as number) ?? 8, justifyContent: 'flex-end' }}>
      {children}
    </div>
  )
}

function TextComp({ text, variant }: AnyProps) {
  if (variant === 'h1' || variant === 'title') {
    return <div className="student-card-title">{text as string}</div>
  }
  return <span>{text as string}</span>
}

function TextFieldComp({ label, value, field, placeholder, disabled, onDataChange }: AnyProps) {
  return (
    <div className="student-card-field">
      <label className="student-card-label">{label as string}</label>
      <Input
        value={(value as string) ?? ''}
        placeholder={placeholder as string}
        disabled={disabled as boolean}
        onChange={(e) => onDataChange?.(`/student/${field as string}`, e.target.value)}
      />
    </div>
  )
}

function ButtonComp({ text, variant, action, disabled, loading, onAction }: AnyProps) {
  const name = (action as { event?: { name?: string } })?.event?.name
  return (
    <AntButton
      type={variant === 'primary' ? 'primary' : 'default'}
      disabled={disabled as boolean}
      loading={loading as boolean}
      onClick={() => name && onAction?.(name, {})}
    >
      {text as string}
    </AntButton>
  )
}

const components = {
  Column: ColumnComp,
  Row: RowComp,
  Text: TextComp,
  TextField: TextFieldComp,
  Button: ButtonComp,
}

const FIELDS: { field: keyof StudentInfo; label: string; placeholder: string }[] = [
  { field: 'name', label: '姓名', placeholder: '必填' },
  { field: 'age', label: '年龄', placeholder: '如 20' },
  { field: 'gender', label: '性别', placeholder: '男 / 女' },
  { field: 'studentNo', label: '学号', placeholder: '如 2024001' },
  { field: 'major', label: '专业', placeholder: '如 计算机科学' },
  { field: 'phone', label: '电话', placeholder: '手机号' },
  { field: 'email', label: '邮箱', placeholder: 'name@example.com' },
]

function buildInitialCommands(surfaceId: string, student: StudentInfo): XAgentCommand_v0_9[] {
  const fieldComponents = FIELDS.map(({ field, label, placeholder }) => ({
    id: `f-${field}`,
    component: 'TextField',
    label,
    field,
    placeholder,
    value: { path: `/student/${field}` },
    disabled: { path: '/ui/submitting' },
  }))

  return [
    { version: 'v0.9', createSurface: { surfaceId, catalogId: CATALOG_ID } },
    {
      version: 'v0.9',
      updateComponents: {
        surfaceId,
        components: [
          {
            id: 'root',
            component: 'Column',
            children: ['title', ...FIELDS.map((f) => `f-${f.field}`), 'actions'],
          },
          { id: 'title', component: 'Text', text: '请核对学生信息后录入', variant: 'h1' },
          ...fieldComponents,
          { id: 'actions', component: 'Row', children: ['btn-cancel', 'btn-confirm'] },
          {
            id: 'btn-cancel',
            component: 'Button',
            text: '取消',
            variant: 'default',
            disabled: { path: '/ui/submitting' },
            action: { event: { name: 'cancel' } },
          },
          {
            id: 'btn-confirm',
            component: 'Button',
            text: '确认录入',
            variant: 'primary',
            loading: { path: '/ui/submitting' },
            disabled: { path: '/ui/submitting' },
            action: { event: { name: 'confirm', context: { student: { path: '/student' } } } },
          },
        ],
      },
    },
    { version: 'v0.9', updateDataModel: { surfaceId, path: '/student', value: student } },
    { version: 'v0.9', updateDataModel: { surfaceId, path: '/ui', value: { submitting: false } } },
  ]
}

function normalizeStudent(raw: Record<string, unknown>): StudentInfo {
  const result: StudentInfo = {}
  for (const { field } of FIELDS) {
    const val = raw[field]
    if (val === undefined || val === null || val === '') continue
    if (field === 'age') {
      const n = Number(val)
      if (!Number.isNaN(n)) result.age = n
    } else {
      result[field] = String(val) as never
    }
  }
  return result
}

type Status = 'editing' | 'submitting' | 'success' | 'cancelled'

interface Props {
  student: StudentInfo
}

function StudentCard({ student }: Props) {
  const { message } = AntApp.useApp()
  const surfaceId = useRef(`student-${Math.random().toString(36).slice(2)}`).current
  const [commands, setCommands] = useState<XAgentCommand_v0_9[]>(() =>
    buildInitialCommands(surfaceId, student),
  )
  const [status, setStatus] = useState<Status>('editing')
  const [saved, setSaved] = useState<StudentInfo | null>(null)

  const setSubmitting = (submitting: boolean) => {
    setCommands((prev) => [
      ...prev,
      { version: 'v0.9', updateDataModel: { surfaceId, path: '/ui', value: { submitting } } },
    ])
  }

  const handleAction = async (payload: ActionPayload) => {
    if (payload.name === 'cancel') {
      setStatus('cancelled')
      return
    }
    if (payload.name === 'confirm') {
      const rawWrap = payload.context?.student as { value?: Record<string, unknown> } | undefined
      const data = normalizeStudent(rawWrap?.value ?? {})
      if (!data.name) {
        message.warning('请至少填写学生姓名')
        return
      }
      setStatus('submitting')
      setSubmitting(true)
      try {
        const result = await createStudent(data)
        setSaved(result)
        setStatus('success')
      } catch (err) {
        message.error((err as Error).message || '录入失败')
        setStatus('editing')
        setSubmitting(false)
      }
    }
  }

  const summary = useMemo(() => {
    if (!saved) return ''
    const parts = [
      saved.name && `姓名 ${saved.name}`,
      saved.age != null && `年龄 ${saved.age}`,
      saved.gender && `性别 ${saved.gender}`,
      saved.studentNo && `学号 ${saved.studentNo}`,
      saved.major && `专业 ${saved.major}`,
    ].filter(Boolean)
    return parts.join(' · ')
  }, [saved])

  if (status === 'success') {
    return (
      <Alert
        type="success"
        showIcon
        message="学生信息已录入成功"
        description={summary}
        className="student-card-result"
      />
    )
  }

  if (status === 'cancelled') {
    return <Alert type="info" showIcon message="已取消录入" className="student-card-result" />
  }

  return (
    <div className="student-card">
      <Box commands={commands} components={components} onAction={handleAction}>
        <Card id={surfaceId} />
      </Box>
    </div>
  )
}

export default StudentCard
