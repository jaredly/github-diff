import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism'
import CommentThread from './CommentThread'
import CommentForm from './CommentForm'

export default function DiffLine({ 
  change, 
  language, 
  comments, 
  filePath,
  showCommentForm,
  onAddComment,
  onCancelComment,
  onCommentSubmit,
  onCommentCreated
}) {
  const { type, content, ln, ln1, ln2 } = change
  
  // Determine line numbers
  const oldLine = type === 'add' ? '' : (ln || ln1 || '')
  const newLine = type === 'del' ? '' : (ln || ln2 || '')
  
  // Determine background color
  const getBgClass = () => {
    if (type === 'add') return 'diff-addition'
    if (type === 'del') return 'diff-deletion'
    return ''
  }
  
  // Get the prefix character
  const getPrefix = () => {
    if (type === 'add') return '+'
    if (type === 'del') return '-'
    return ' '
  }
  
  // Remove the first character (prefix) from content for highlighting
  const codeContent = content?.slice(1) || ''
  
  const lineNumber = type === 'del' ? oldLine : newLine
  const side = type === 'del' ? 'LEFT' : 'RIGHT'
  
  return (
    <>
      <tr className={`diff-line ${getBgClass()} group hover:brightness-95`}>
        {/* Old line number */}
        <td className="line-number border-r border-base-300 select-none text-right px-2 w-12 align-top">
          {oldLine}
        </td>
        
        {/* New line number */}
        <td className="line-number border-r border-base-300 select-none text-right px-2 w-12 align-top">
          {newLine}
        </td>
        
        {/* Prefix */}
        <td className={`w-4 text-center select-none align-top ${type === 'add' ? 'text-green-500' : type === 'del' ? 'text-red-500' : ''}`}>
          {getPrefix()}
        </td>
        
        {/* Code content */}
        <td className="diff-content pr-4 relative">
          <div className="flex items-start">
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
            
            {/* Add comment button - appears on hover */}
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
      
      {/* Comments for this line */}
      {comments.length > 0 && (
        <tr>
          <td colSpan="4" className="p-0">
            <CommentThread 
              comments={comments} 
              onCommentCreated={onCommentCreated}
            />
          </td>
        </tr>
      )}
      
      {/* New comment form */}
      {showCommentForm && (
        <tr>
          <td colSpan="4" className="p-0">
            <CommentForm
              filePath={filePath}
              line={lineNumber}
              side={side}
              onCancel={onCancelComment}
              onSubmit={onCommentSubmit}
            />
          </td>
        </tr>
      )}
    </>
  )
}
