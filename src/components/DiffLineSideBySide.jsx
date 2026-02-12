import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism'
import CommentThread from './CommentThread'
import CommentForm from './CommentForm'

function CodeCell({ change, language, isLeft, onAddComment }) {
  if (!change) {
    return (
      <>
        <td className="line-number border-r border-base-300 select-none text-right px-2 w-10 bg-base-300/30"></td>
        <td className="diff-content bg-base-300/30 w-1/2"></td>
      </>
    )
  }
  
  const { type, content, ln, ln1, ln2 } = change
  const lineNumber = isLeft ? (ln || ln1) : (ln || ln2)
  const codeContent = content?.slice(1) || ''
  
  // Determine background color
  const getBgClass = () => {
    if (type === 'add') return 'diff-addition'
    if (type === 'del') return 'diff-deletion'
    return ''
  }
  
  return (
    <>
      <td className={`line-number border-r border-base-300 select-none text-right px-2 w-10 align-top ${getBgClass()}`}>
        {lineNumber}
      </td>
      <td className={`diff-content pr-2 w-1/2 ${getBgClass()} group/cell`}>
        <div className="flex items-start">
          <span className={`w-4 text-center select-none flex-shrink-0 ${type === 'add' ? 'text-green-500' : type === 'del' ? 'text-red-500' : ''}`}>
            {type === 'add' ? '+' : type === 'del' ? '-' : ' '}
          </span>
          <div className="flex-1 overflow-x-auto">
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
              {codeContent}
            </SyntaxHighlighter>
          </div>
          {type !== 'normal' && lineNumber && (
            <button
              className="opacity-0 group-hover/cell:opacity-100 transition-opacity ml-1 btn btn-xs btn-ghost btn-circle text-blue-500 flex-shrink-0"
              onClick={onAddComment}
              title="Add comment"
            >
              +
            </button>
          )}
        </div>
      </td>
    </>
  )
}

export default function DiffLineSideBySide({ 
  left,
  right,
  language, 
  leftComments,
  rightComments,
  filePath,
  showLeftCommentForm,
  showRightCommentForm,
  onAddLeftComment,
  onAddRightComment,
  onCancelComment,
  onCommentSubmit,
  onCommentCreated
}) {
  const leftLine = left?.ln || left?.ln1
  const rightLine = right?.ln || right?.ln2
  
  return (
    <>
      <tr className="diff-line hover:brightness-95">
        {/* Left side */}
        <CodeCell 
          change={left} 
          language={language} 
          isLeft={true}
          onAddComment={onAddLeftComment}
        />
        
        {/* Separator */}
        <td className="w-1 bg-base-300"></td>
        
        {/* Right side */}
        <CodeCell 
          change={right} 
          language={language} 
          isLeft={false}
          onAddComment={onAddRightComment}
        />
      </tr>
      
      {/* Left comments */}
      {leftComments.length > 0 && (
        <tr>
          <td colSpan="2" className="p-0">
            <CommentThread 
              comments={leftComments} 
              onCommentCreated={onCommentCreated}
            />
          </td>
          <td></td>
          <td colSpan="2"></td>
        </tr>
      )}
      
      {/* Right comments */}
      {rightComments.length > 0 && (
        <tr>
          <td colSpan="2"></td>
          <td></td>
          <td colSpan="2" className="p-0">
            <CommentThread 
              comments={rightComments} 
              onCommentCreated={onCommentCreated}
            />
          </td>
        </tr>
      )}
      
      {/* Left comment form */}
      {showLeftCommentForm && (
        <tr>
          <td colSpan="2" className="p-0">
            <CommentForm
              filePath={filePath}
              line={leftLine}
              side="LEFT"
              onCancel={onCancelComment}
              onSubmit={onCommentSubmit}
            />
          </td>
          <td></td>
          <td colSpan="2"></td>
        </tr>
      )}
      
      {/* Right comment form */}
      {showRightCommentForm && (
        <tr>
          <td colSpan="2"></td>
          <td></td>
          <td colSpan="2" className="p-0">
            <CommentForm
              filePath={filePath}
              line={rightLine}
              side="RIGHT"
              onCancel={onCancelComment}
              onSubmit={onCommentSubmit}
            />
          </td>
        </tr>
      )}
    </>
  )
}
