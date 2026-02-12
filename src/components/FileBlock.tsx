import { useState, useCallback, memo, useMemo } from 'react'
import DiffLine from './DiffLine'
import DiffLineSideBySide from './DiffLineSideBySide'
import type { DiffFile, DiffChunk, DiffChange, GroupedComments, Comment, SideBySidePair, FileCategory } from '../types'

// Detect language from file extension
function getLanguage(filePath: string | undefined): string {
  const ext = filePath?.split('.').pop()?.toLowerCase()
  const langMap: Record<string, string> = {
    js: 'javascript',
    jsx: 'jsx',
    ts: 'typescript',
    tsx: 'tsx',
    py: 'python',
    rb: 'ruby',
    go: 'go',
    rs: 'rust',
    java: 'java',
    kt: 'kotlin',
    swift: 'swift',
    c: 'c',
    cpp: 'cpp',
    h: 'c',
    hpp: 'cpp',
    cs: 'csharp',
    php: 'php',
    html: 'html',
    css: 'css',
    scss: 'scss',
    less: 'less',
    json: 'json',
    yaml: 'yaml',
    yml: 'yaml',
    md: 'markdown',
    sql: 'sql',
    sh: 'bash',
    bash: 'bash',
    zsh: 'bash',
    dockerfile: 'dockerfile',
    xml: 'xml',
    vue: 'vue',
    svelte: 'svelte'
  }
  return ext ? (langMap[ext] || 'text') : 'text'
}

// Check if a change is whitespace-only
function isWhitespaceOnly(change: DiffChange): boolean {
  if (change.type === 'normal') return false
  const content = change.content?.slice(1) || ''
  return content.trim() === ''
}

// Filter whitespace-only changes from a chunk
function filterWhitespace(changes: DiffChange[]): DiffChange[] {
  const result: DiffChange[] = []
  let i = 0
  
  while (i < changes.length) {
    const change = changes[i]
    
    if (change.type === 'normal') {
      result.push(change)
      i++
      continue
    }
    
    if (change.type === 'del' && i + 1 < changes.length && changes[i + 1].type === 'add') {
      const del = change
      const add = changes[i + 1]
      const delContent = (del.content?.slice(1) || '').trim()
      const addContent = (add.content?.slice(1) || '').trim()
      
      if (delContent === addContent) {
        i += 2
        continue
      }
    }
    
    if (isWhitespaceOnly(change)) {
      i++
      continue
    }
    
    result.push(change)
    i++
  }
  
  return result
}

interface FileBlockProps {
  file: DiffFile
  filePath: string
  isCollapsed: boolean
  onToggle: () => void
  groupedComments: GroupedComments
  onCommentCreated: () => Promise<void>
  sideBySide: boolean
  ignoreWhitespace: boolean
  category?: FileCategory
}

interface ActiveCommentLine {
  line: number
  side: 'LEFT' | 'RIGHT'
}

const FileBlock = memo(function FileBlock({ 
  file, 
  filePath,
  isCollapsed, 
  onToggle, 
  groupedComments,
  onCommentCreated,
  sideBySide,
  ignoreWhitespace,
  category
}: FileBlockProps) {
  const [activeCommentLine, setActiveCommentLine] = useState<ActiveCommentLine | null>(null)
  const language = getLanguage(filePath)
  
  const additions = file.additions || 0
  const deletions = file.deletions || 0
  
  const statusBadge = useMemo(() => {
    if (file.new) return <span className="badge badge-success badge-xs">new</span>
    if (file.deleted) return <span className="badge badge-error badge-xs">deleted</span>
    if (file.from !== file.to) return <span className="badge badge-warning badge-xs">renamed</span>
    return null
  }, [file.new, file.deleted, file.from, file.to])
  
  const categoryBadge = useMemo(() => {
    if (!category) return null
    const colorClass = category.bucket === 'must_review' ? 'badge-error' :
                       category.bucket === 'skim' ? 'badge-warning' : 'badge-success'
    const label = category.bucket === 'must_review' ? 'must review' :
                  category.bucket === 'skim' ? 'skim' : 'cosmetic'
    return (
      <span className={`badge badge-xs ${colorClass}`} title={category.reason}>
        {label}
      </span>
    )
  }, [category])

  const getCommentsForLine = useCallback((line: number): Comment[] => {
    const key = `${filePath}:${line}`
    return groupedComments[key] || []
  }, [filePath, groupedComments])

  const handleAddComment = useCallback((lineNumber: number, side: 'LEFT' | 'RIGHT') => {
    setActiveCommentLine({ line: lineNumber, side })
  }, [])

  const handleCancelComment = useCallback(() => {
    setActiveCommentLine(null)
  }, [])

  const handleCommentSubmit = useCallback(async () => {
    setActiveCommentLine(null)
    await onCommentCreated()
  }, [onCommentCreated])

  return (
    <div className="card bg-base-200 shadow-lg overflow-hidden">
      <div 
        className="flex items-center gap-2 p-3 bg-base-300 cursor-pointer hover:bg-base-300/80 transition-colors"
        onClick={onToggle}
      >
        <span className={`transition-transform ${isCollapsed ? '' : 'rotate-90'}`}>
          ▶
        </span>
        <span className="font-mono text-sm flex-1 truncate">{filePath}</span>
        {categoryBadge}
        {statusBadge}
        <span className="text-green-500 text-sm">+{additions}</span>
        <span className="text-red-500 text-sm">-{deletions}</span>
      </div>

      {!isCollapsed && category?.bucket === 'must_review' && category?.reviewNote && (
        <div className="px-4 py-2 bg-error/10 border-b border-base-300 text-sm text-base-content">
          <span className="font-medium text-error">Review note: </span>
          {category.reviewNote}
        </div>
      )}
      
      {!isCollapsed && (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <tbody>
              {file.chunks?.map((chunk, chunkIndex) => (
                <ChunkBlock
                  key={chunkIndex}
                  chunk={chunk}
                  filePath={filePath}
                  language={language}
                  getCommentsForLine={getCommentsForLine}
                  activeCommentLine={activeCommentLine}
                  onAddComment={handleAddComment}
                  onCancelComment={handleCancelComment}
                  onCommentSubmit={handleCommentSubmit}
                  onCommentCreated={onCommentCreated}
                  sideBySide={sideBySide}
                  ignoreWhitespace={ignoreWhitespace}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
})

export default FileBlock

interface ChunkBlockProps {
  chunk: DiffChunk
  filePath: string
  language: string
  getCommentsForLine: (line: number) => Comment[]
  activeCommentLine: ActiveCommentLine | null
  onAddComment: (lineNumber: number, side: 'LEFT' | 'RIGHT') => void
  onCancelComment: () => void
  onCommentSubmit: () => Promise<void>
  onCommentCreated: () => Promise<void>
  sideBySide: boolean
  ignoreWhitespace: boolean
}

const ChunkBlock = memo(function ChunkBlock({ 
  chunk, 
  filePath, 
  language, 
  getCommentsForLine, 
  activeCommentLine,
  onAddComment,
  onCancelComment,
  onCommentSubmit,
  onCommentCreated,
  sideBySide,
  ignoreWhitespace
}: ChunkBlockProps) {
  const changes = useMemo(() => 
    ignoreWhitespace ? filterWhitespace(chunk.changes || []) : (chunk.changes || []),
    [chunk.changes, ignoreWhitespace]
  )
  
  const sideBySidePairs = useMemo((): SideBySidePair[] => {
    if (!sideBySide) return []
    
    const pairs: SideBySidePair[] = []
    let i = 0
    
    while (i < changes.length) {
      const change = changes[i]
      
      if (change.type === 'normal') {
        pairs.push({ left: change, right: change, type: 'normal' })
        i++
      } else if (change.type === 'del') {
        const dels: DiffChange[] = []
        while (i < changes.length && changes[i].type === 'del') {
          dels.push(changes[i])
          i++
        }
        const adds: DiffChange[] = []
        while (i < changes.length && changes[i].type === 'add') {
          adds.push(changes[i])
          i++
        }
        
        const maxLen = Math.max(dels.length, adds.length)
        for (let j = 0; j < maxLen; j++) {
          pairs.push({
            left: dels[j] || null,
            right: adds[j] || null,
            type: 'change'
          })
        }
      } else if (change.type === 'add') {
        pairs.push({ left: null, right: change, type: 'add' })
        i++
      } else {
        i++
      }
    }
    
    return pairs
  }, [changes, sideBySide])

  if (sideBySide) {
    return (
      <>
        <tr className="bg-base-300/50">
          <td colSpan={6} className="px-4 py-1 text-xs text-base-content/60 font-mono">
            {chunk.content}
          </td>
        </tr>
        
        {sideBySidePairs.map((pair, pairIndex) => {
          const leftLine = pair.left?.ln || pair.left?.ln1
          const rightLine = pair.right?.ln || pair.right?.ln2
          const leftComments = leftLine ? getCommentsForLine(leftLine) : []
          const rightComments = rightLine ? getCommentsForLine(rightLine) : []
          const isActiveLeft = activeCommentLine?.line === leftLine && activeCommentLine?.side === 'LEFT'
          const isActiveRight = activeCommentLine?.line === rightLine && activeCommentLine?.side === 'RIGHT'
          
          return (
            <DiffLineSideBySide
              key={pairIndex}
              left={pair.left}
              right={pair.right}
              language={language}
              leftComments={leftComments}
              rightComments={rightComments}
              filePath={filePath}
              showLeftCommentForm={isActiveLeft}
              showRightCommentForm={isActiveRight}
              onAddLeftComment={() => leftLine && onAddComment(leftLine, 'LEFT')}
              onAddRightComment={() => rightLine && onAddComment(rightLine, 'RIGHT')}
              onCancelComment={onCancelComment}
              onCommentSubmit={onCommentSubmit}
              onCommentCreated={onCommentCreated}
            />
          )
        })}
      </>
    )
  }
  
  return (
    <>
      <tr className="bg-base-300/50">
        <td colSpan={4} className="px-4 py-1 text-xs text-base-content/60 font-mono">
          {chunk.content}
        </td>
      </tr>
      
      {changes.map((change, changeIndex) => {
        const lineNumber = change.type === 'del' ? change.ln : change.ln || change.ln2
        const side: 'LEFT' | 'RIGHT' = change.type === 'del' ? 'LEFT' : 'RIGHT'
        const lineComments = lineNumber ? getCommentsForLine(lineNumber) : []
        const isActiveComment = activeCommentLine?.line === lineNumber && activeCommentLine?.side === side
        
        return (
          <DiffLine
            key={changeIndex}
            change={change}
            language={language}
            comments={lineComments}
            filePath={filePath}
            showCommentForm={isActiveComment}
            onAddComment={() => lineNumber && onAddComment(lineNumber, side)}
            onCancelComment={onCancelComment}
            onCommentSubmit={onCommentSubmit}
            onCommentCreated={onCommentCreated}
          />
        )
      })}
    </>
  )
})
