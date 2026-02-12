import { useState, useEffect, useRef, useCallback } from 'react'
import FileBlock from './FileBlock'
import ScrollMarker from './ScrollMarker'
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

// Get storage key for scroll progress (by file index)
function getScrollKey(prInfo: PRInfo): string {
  return `github-diff-scroll-${prInfo.owner}-${prInfo.repo}-${prInfo.number}`
}

// Get the display path for a file, handling /dev/null for deleted/new files
function getDisplayPath(file: DiffFile): string {
  if (file.to === '/dev/null' || !file.to) {
    return file.from
  }
  if (file.from === '/dev/null' || !file.from) {
    return file.to
  }
  return file.to
}

// Get just the filename from a path
function getFileName(path: string): string {
  return path.split('/').pop() || path
}

export default function DiffViewer({ files, prInfo, comments, onCommentCreated }: DiffViewerProps) {
  const fileRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>(() => {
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
  
  // Track progress by file index (furthest file scrolled to)
  const [maxFileIndex, setMaxFileIndex] = useState<number>(() => {
    const saved = localStorage.getItem(getScrollKey(prInfo))
    return saved ? parseInt(saved, 10) : -1
  })
  const [currentFileIndex, setCurrentFileIndex] = useState(-1)
  const [showScrollMarker, setShowScrollMarker] = useState(false)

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
  
  // Save max file index when it changes
  useEffect(() => {
    if (prInfo && maxFileIndex >= 0) {
      localStorage.setItem(getScrollKey(prInfo), String(maxFileIndex))
    }
  }, [maxFileIndex, prInfo])
  
  // Track scroll position by file
  useEffect(() => {
    const handleScroll = () => {
      // Find the highest file index that has scrolled past the top of the viewport
      // (with some offset to account for the header)
      const headerOffset = 80
      let highestVisibleIndex = -1
      
      fileRefs.current.forEach((element, index) => {
        const rect = element.getBoundingClientRect()
        // If the top of this file is above the viewport (plus offset), we've scrolled past it
        if (rect.top < headerOffset) {
          highestVisibleIndex = Math.max(highestVisibleIndex, index)
        }
      })
      
      setCurrentFileIndex(highestVisibleIndex)
      
      if (highestVisibleIndex > maxFileIndex) {
        setMaxFileIndex(highestVisibleIndex)
        setShowScrollMarker(false)
      } else if (maxFileIndex >= 0 && highestVisibleIndex < maxFileIndex - 1) {
        // Show marker when user has scrolled up past at least 2 files
        setShowScrollMarker(true)
      } else {
        setShowScrollMarker(false)
      }
    }
    
    window.addEventListener('scroll', handleScroll, { passive: true })
    // Initial check
    handleScroll()
    return () => window.removeEventListener('scroll', handleScroll)
  }, [maxFileIndex, files.length])
  
  const scrollToMarker = useCallback(() => {
    const element = fileRefs.current.get(maxFileIndex)
    if (element) {
      const headerOffset = 70
      const elementPosition = element.getBoundingClientRect().top + window.scrollY
      window.scrollTo({ top: elementPosition - headerOffset, behavior: 'smooth' })
    }
  }, [maxFileIndex])
  
  const resetScrollMarker = useCallback(() => {
    setMaxFileIndex(currentFileIndex)
    localStorage.setItem(getScrollKey(prInfo), String(currentFileIndex))
    setShowScrollMarker(false)
  }, [prInfo, currentFileIndex])
  
  const setFileRef = useCallback((index: number, element: HTMLDivElement | null) => {
    if (element) {
      fileRefs.current.set(index, element)
    } else {
      fileRefs.current.delete(index)
    }
  }, [])
  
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
      allCollapsed[getDisplayPath(file)] = true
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
        const filePath = getDisplayPath(file)
        const isCollapsed = collapsedFiles[filePath] || false
        
        return (
          <div key={index} ref={(el) => setFileRef(index, el)}>
            <FileBlock
              file={file}
              isCollapsed={isCollapsed}
              onToggle={() => toggleFile(filePath)}
              comments={comments}
              onCommentCreated={onCommentCreated}
              sideBySide={viewPrefs.sideBySide}
              ignoreWhitespace={viewPrefs.ignoreWhitespace}
            />
          </div>
        )
      })}
      
      {/* Scroll progress marker */}
      <ScrollMarker
        show={showScrollMarker}
        maxFileIndex={maxFileIndex}
        currentFileIndex={currentFileIndex}
        totalFiles={files.length}
        fileName={maxFileIndex >= 0 && maxFileIndex < files.length 
          ? getFileName(getDisplayPath(files[maxFileIndex])) 
          : ''}
        onJumpToMarker={scrollToMarker}
        onReset={resetScrollMarker}
      />
    </div>
  )
}
