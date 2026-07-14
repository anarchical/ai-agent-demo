import { isValidElement, type ReactNode } from 'react'
import { XMarkdown } from '@ant-design/x-markdown'
import type { ComponentProps } from '@ant-design/x-markdown'
import { CodeHighlighter } from '@ant-design/x'

interface Props {
  content: string
  /** 是否仍在流式输出中：开启尾部光标与淡入动画 */
  streaming?: boolean
}

/** 递归提取 React 子节点中的纯文本（代码块内容） */
function toText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(toText).join('')
  if (isValidElement(node)) {
    return toText((node.props as { children?: ReactNode }).children)
  }
  return ''
}

/** 代码渲染：块级代码走语法高亮，行内代码保持原样 */
function CodeRenderer({ block, lang, className, children }: ComponentProps) {
  if (!block) {
    return <code className={className}>{children}</code>
  }
  return <CodeHighlighter lang={lang}>{toText(children)}</CodeHighlighter>
}

/** 去掉 XMarkdown 默认的 <pre> 包裹，避免与 CodeHighlighter 自身结构嵌套 */
function PreRenderer({ children }: ComponentProps) {
  return <>{children}</>
}

const components = {
  code: CodeRenderer,
  pre: PreRenderer,
}

function MarkdownContent({ content, streaming }: Props) {
  return (
    <XMarkdown
      content={content}
      openLinksInNewTab
      components={components}
      streaming={{
        hasNextChunk: streaming,
        enableAnimation: true,
        tail: streaming,
      }}
    />
  )
}

export default MarkdownContent
