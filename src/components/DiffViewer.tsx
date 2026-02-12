import { useState, useEffect } from 'react'
import FileBlock from './FileBlock'
import type { PRInfo, DiffFile, CommentsResponse, ViewPrefs } from '../types'

interface DiffViewerProps {
  files: DiffFile[]
  prInfo: PRInfo
  comments: CommentsResponse
  onCommentCreated: () => Promise<void>
}

// Get storage key for collapse state
function getStorageKey(prInfo: PRInfo): string {
  return `github-diff-collapse-${prInfo.owner}-${prInfo.repo}-${prInfo.number}`
}

// Get storage key for view preferences
function getPrefsKey(): string {
  return 'github-diff-prefs'
}

export default function DiffViewer({ files, prInfo, comments, onCommentCreated }: DiffViewerProps) {
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>(() => {
    // Load from localStorage
    if (prInfo) {
      const saved = localStorage.getItem(getStorageKey(prInfo))
      if (saved) {
        try {
          return JSON.parse(saved)
        } catch {
          return {}
        }
      }
    }
    return {}
  })
  
  const [viewPrefs, setViewPrefs] = useState<ViewPrefs>(() => {
    const saved = localStorage.getItem(getPrefsKey())
    if (saved) {
      try {
        return JSON.parse(saved)
      } catch {
        return { sideBySide: false, ignoreWhitespace: false }
      }
    }
    return { sideBySide: false, ignoreWhitespace: false }
  })

  // Save collapse state when it changes
  useEffect(() => {
    if (prInfo) {
      localStorage.setItem(getStorageKey(prInfo), JSON.stringify(collapsedFiles))
    }
  }, [collapsedFiles, prInfo])
  
  // Save view preferences when they change
  useEffect(() => {
    localStorage.setItem(getPrefsKey(), JSON.stringify(viewPrefs))
  }, [viewPrefs])
  
  const toggleSideBySide = () => {
    setViewPrefs(prev => ({ ...prev, sideBySide: !prev.sideBySide }))
  }
  
  const toggleIgnoreWhitespace = () => {
    setViewPrefs(prev => ({ ...prev, ignoreWhitespace: !prev.ignoreWhitespace }))
  }

  const toggleFile = (filePath: string) => {
    setCollapsedFiles(prev => ({
      ...prev,
      [filePath]: !prev[filePath]
    }))
  }

  const collapseAll = () => {
    const allCollapsed: Record<string, boolean> = {}
    files.forEach(file => {
      allCollapsed[file.to || file.from] = true
    })
    setCollapsedFiles(allCollapsed)
  }

  const expandAll = () => {
    setCollapsedFiles({})
  }

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="flex justify-between items-center flex-wrap gap-2">
        <div className="text-sm text-base-content/70">
          {files.length} file{files.length !== 1 ? 's' : ''} changed
        </div>
        <div className="flex gap-2 flex-wrap items-center">
          {/* View options */}
          <label className="label cursor-pointer gap-2">
            <span className="label-text text-xs">Side-by-side</span>
            <input 
              type="checkbox" 
              className="toggle toggle-sm toggle-primary" 
              checked={viewPrefs.sideBySide}
              onChange={toggleSideBySide}
            />
          </label>
          <label className="label cursor-pointer gap-2">
            <span className="label-text text-xs">Ignore whitespace</span>
            <input 
              type="checkbox" 
              className="toggle toggle-sm toggle-primary" 
              checked={viewPrefs.ignoreWhitespace}
              onChange={toggleIgnoreWhitespace}
            />
          </label>
          <div className="divider divider-horizontal mx-1"></div>
          <button className="btn btn-xs btn-ghost" onClick={expandAll}>
            Expand all
          </button>
          <button className="btn btn-xs btn-ghost" onClick={collapseAll}>
            Collapse all
          </button>
        </div>
      </div>

      {/* File list */}
      {files.map((file, index) => {
        const filePath = file.to || file.from
        const isCollapsed = collapsedFiles[filePath] || false
        
        return (
          <FileBlock
            key={index}
            file={file}
            isCollapsed={isCollapsed}
            onToggle={() => toggleFile(filePath)}
            comments={comments}
            onCommentCreated={onCommentCreated}
            sideBySide={viewPrefs.sideBySide}
            ignoreWhitespace={viewPrefs.ignoreWhitespace}
          />
        )
      })}
    </div>
  )
}
