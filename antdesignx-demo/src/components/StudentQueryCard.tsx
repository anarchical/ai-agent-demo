import { useRef, useState } from 'react'
import { Box, Card, registerCatalog } from '@ant-design/x-card'
import type { XAgentCommand_v0_9 } from '@ant-design/x-card'
import { Alert, Tag } from 'antd'
import { DownOutlined, RightOutlined, UserOutlined } from '@ant-design/icons'
import type { StudentInfo } from '../api/chat'
import './StudentQueryCard.css'

const CATALOG_ID = 'student-query-catalog'

registerCatalog({
  catalogId: CATALOG_ID,
  components: {
    Column: { type: 'object', properties: { gap: {} } },
    Text: { type: 'object', properties: { text: {}, variant: {} } },
    StudentItem: { type: 'object', properties: { data: {} } },
  },
})

type AnyProps = Record<string, unknown> & { children?: React.ReactNode }

function ColumnComp({ children, gap }: AnyProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: (gap as number) ?? 8 }}>
      {children}
    </div>
  )
}

function TextComp({ text, variant }: AnyProps) {
  if (variant === 'h1' || variant === 'title') {
    return <div className="sq-title">{text as string}</div>
  }
  return <span>{text as string}</span>
}

const DETAIL_FIELDS: { field: keyof StudentInfo; label: string }[] = [
  { field: 'age', label: '年龄' },
  { field: 'gender', label: '性别' },
  { field: 'studentNo', label: '学号' },
  { field: 'major', label: '专业' },
  { field: 'phone', label: '电话' },
  { field: 'email', label: '邮箱' },
]

function StudentItemComp({ data }: { data?: StudentInfo }) {
  const [open, setOpen] = useState(false)
  const s = data ?? {}
  return (
    <div className={`sq-item${open ? ' sq-item-open' : ''}`}>
      <div className="sq-item-head" onClick={() => setOpen((o) => !o)}>
        <span className="sq-caret">{open ? <DownOutlined /> : <RightOutlined />}</span>
        <UserOutlined className="sq-avatar" />
        <span className="sq-name">{s.name || '未命名'}</span>
        {s.major ? <Tag color="purple">{s.major}</Tag> : null}
        {s.studentNo ? <span className="sq-no">#{s.studentNo}</span> : null}
      </div>
      {open ? (
        <div className="sq-detail">
          {DETAIL_FIELDS.map(({ field, label }) => {
            const value = s[field]
            if (value === undefined || value === null || value === '') return null
            return (
              <div className="sq-detail-row" key={field}>
                <span className="sq-detail-label">{label}</span>
                <span className="sq-detail-value">{String(value)}</span>
              </div>
            )
          })}
          {s.id != null ? (
            <div className="sq-detail-row">
              <span className="sq-detail-label">ID</span>
              <span className="sq-detail-value">{s.id}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

const components = {
  Column: ColumnComp,
  Text: TextComp,
  StudentItem: StudentItemComp,
}

function buildCommands(surfaceId: string, students: StudentInfo[]): XAgentCommand_v0_9[] {
  const itemIds = students.map((_, i) => `item-${i}`)
  return [
    { version: 'v0.9', createSurface: { surfaceId, catalogId: CATALOG_ID } },
    {
      version: 'v0.9',
      updateComponents: {
        surfaceId,
        components: [
          { id: 'root', component: 'Column', children: ['header', ...itemIds] },
          {
            id: 'header',
            component: 'Text',
            text: `查询到 ${students.length} 位学生（点击展开详情）`,
            variant: 'h1',
          },
          ...students.map((_, i) => ({
            id: `item-${i}`,
            component: 'StudentItem',
            data: { path: `/students/${i}` },
          })),
        ],
      },
    },
    { version: 'v0.9', updateDataModel: { surfaceId, path: '/students', value: students } },
  ]
}

interface Props {
  students: StudentInfo[]
}

function StudentQueryCard({ students }: Props) {
  const surfaceId = useRef(`squery-${Math.random().toString(36).slice(2)}`).current
  const [commands] = useState<XAgentCommand_v0_9[]>(() => buildCommands(surfaceId, students))

  if (students.length === 0) {
    return <Alert type="info" showIcon message="未查询到匹配的学生" className="sq-result" />
  }

  return (
    <div className="sq-card">
      <Box commands={commands} components={components}>
        <Card id={surfaceId} />
      </Box>
    </div>
  )
}

export default StudentQueryCard
