import { memo, useMemo } from 'react'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism'
import CommentThread from './CommentThread'
import CommentForm from './CommentForm'
import type { DiffChange, Comment } from '../types'

interface DiffLineProps {
  change: DiffChange
  language: string
  comments: Comment[]
  filePath: string
  showCommentForm: boolean
  onAddComment: () => void
  onCancelComment: () => void
  onCommentSubmit: () => Promise<void>
  onCommentCreated: () => Promise<void>
}

// Memoized syntax highlighter to avoid re-parsing on every render
const HighlightedCode = memo(function HighlightedCode({ 
  code, 
  language 
}: { 
  code: string
  language: string 
}) {
  return (
    <SyntaxHighlighter
      language={language}
      style={oneDark}
      customStyle={{
        background: 'transparent',
        padding: 0,
        margin: 0,
        fontSize: '12px',
        lineHeight: '20px'
      }}
      codeTagProps={{
        style: {
          background: 'transparent'
        }
      }}
    >
      {code}
    </SyntaxHighlighter>
  )
})

const DiffLine = memo(function DiffLine({ 
  change, 
  language, 
  comments, 
  filePath,
  showCommentForm,
  onAddComment,
  onCancelComment,
  onCommentSubmit,
  onCommentCreated
}: DiffLineProps) {
  const { type, content, ln, ln1, ln2 } = change
  
  const oldLine = type === 'add' ? '' : (ln || ln1 || '')
  const newLine = type === 'del' ? '' : (ln || ln2 || '')
  
  const bgClass = useMemo(() => {
    if (type === 'add') return 'diff-addition'
    if (type === 'del') return 'diff-deletion'
    return ''
  }, [type])
  
  const prefix = useMemo(() => {
    if (type === 'add') return '+'
    if (type === 'del') return '-'
    return ' '
  }, [type])
  
  const codeContent = content?.slice(1) || ''
  
  const lineNumber = type === 'del' ? oldLine : newLine
  const side: 'LEFT' | 'RIGHT' = type === 'del' ? 'LEFT' : 'RIGHT'
  
  return (
    <>
      <tr className={`diff-line ${bgClass} group hover:brightness-95`}>
        <td className="line-number border-r border-base-300 select-none text-right px-2 w-12 align-top">
          {oldLine}
        </td>
        
        <td className="line-number border-r border-base-300 select-none text-right px-2 w-12 align-top">
          {newLine}
        </td>
        
        <td className={`w-4 text-center select-none align-top ${type === 'add' ? 'text-green-500' : type === 'del' ? 'text-red-500' : ''}`}>
          {prefix}
        </td>
        
        <td className="diff-content pr-4 relative">
          <div className="flex items-start">
            <div className="flex-1 overflow-x-auto">
              <HighlightedCode code={codeContent} language={language} />
            </div>
            
            {type !== 'normal' && lineNumber && (
              <button
                className="opacity-0 group-hover:opacity-100 transition-opacity ml-2 btn btn-xs btn-ghost btn-circle text-blue-500"
                onClick={onAddComment}
                title="Add comment"
              >
                +
              </button>
            )}
          </div>
        </td>
      </tr>
      
      {comments.length > 0 && (
        <tr>
          <td colSpan={4} className="p-0">
            <CommentThread 
              comments={comments} 
              onCommentCreated={onCommentCreated}
            />
          </td>
        </tr>
      )}
      
      {showCommentForm && (
        <tr>
          <td colSpan={4} className="p-0">
            <CommentForm
              filePath={filePath}
              line={typeof lineNumber === 'number' ? lineNumber : parseInt(String(lineNumber))}
              side={side}
              onCancel={onCancelComment}
              onSubmit={onCommentSubmit}
            />
          </td>
        </tr>
      )}
    </>
  )
})

export default DiffLine
