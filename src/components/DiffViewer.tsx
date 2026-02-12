import { useState, useEffect, useRef, useCallback, useMemo, memo, forwardRef, useImperativeHandle } from 'react'
import FileBlock from './FileBlock'
import ScrollMarker from './ScrollMarker'
import type { PRInfo, DiffFile, CommentsResponse, ViewPrefs, GroupedComments, FileCategory } from '../types'

// Memoized wrapper to prevent re-renders when other files change
interface FileWrapperProps {
  file: DiffFile
  filePath: string
  isCollapsed: boolean
  onToggle: (filePath: string) => void
  groupedComments: GroupedComments
  onCommentCreated: () => Promise<void>
  sideBySide: boolean
  ignoreWhitespace: boolean
  setFileRef: (filePath: string, el: HTMLDivElement | null) => void
  category?: FileCategory
}

const MemoizedFileWrapper = memo(function FileWrapper({
  file,
  filePath,
  isCollapsed,
  onToggle,
  groupedComments,
  onCommentCreated,
  sideBySide,
  ignoreWhitespace,
  setFileRef,
  category
}: FileWrapperProps) {
  const handleToggle = useCallback(() => {
    onToggle(filePath)
  }, [onToggle, filePath])
  
  const refCallback = useCallback((el: HTMLDivElement | null) => {
    setFileRef(filePath, el)
  }, [setFileRef, filePath])
  
  return (
    <div ref={refCallback}>
      <FileBlock
        file={file}
        filePath={filePath}
        isCollapsed={isCollapsed}
        onToggle={handleToggle}
        groupedComments={groupedComments}
        onCommentCreated={onCommentCreated}
        sideBySide={sideBySide}
        ignoreWhitespace={ignoreWhitespace}
        category={category}
      />
    </div>
  )
})

type ViewFilter = 'all' | 'must_review' | 'skim' | 'cosmetic'

export interface DiffViewerHandle {
  scrollToFile: (pathOrBasename: string) => void
}

interface DiffViewerProps {
  files: DiffFile[]
  prInfo: PRInfo
  comments: CommentsResponse
  onCommentCreated: () => Promise<void>
  categoryMap?: Map<string, FileCategory>
  viewFilter: ViewFilter
}

// Get storage key for collapse state
function getStorageKey(prInfo: PRInfo): string {
  return `github-diff-collapse-${prInfo.owner}-${prInfo.repo}-${prInfo.number}`
}

// Get storage key for view preferences
function getPrefsKey(): string {
  return 'github-diff-prefs'
}

// Get storage key for scroll progress (per bucket)
function getScrollKey(prInfo: PRInfo): string {
  return `github-diff-scroll-buckets-${prInfo.owner}-${prInfo.repo}-${prInfo.number}`
}

type ScrollProgress = Record<ViewFilter, string | null>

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

const DiffViewer = forwardRef<DiffViewerHandle, DiffViewerProps>(function DiffViewer({ files, prInfo, comments, onCommentCreated, categoryMap, viewFilter }, ref) {
  const fileRefs = useRef<Map<string, HTMLDivElement>>(new Map())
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
  
  // Track progress by file path per bucket (furthest file scrolled to in each view)
  const [scrollProgress, setScrollProgress] = useState<ScrollProgress>(() => {
    const saved = localStorage.getItem(getScrollKey(prInfo))
    if (saved) {
      try {
        return JSON.parse(saved)
      } catch {
        return { all: null, must_review: null, skim: null, cosmetic: null }
      }
    }
    return { all: null, must_review: null, skim: null, cosmetic: null }
  })
  const [currentFilePath, setCurrentFilePath] = useState<string | null>(null)
  const [showScrollMarker, setShowScrollMarker] = useState(false)
  
  // Get max file path for current bucket
  const maxFilePath = scrollProgress[viewFilter]
  
  // Memoize file paths to avoid recalculating on every render (needed early for scroll tracking)
  const filePaths = useMemo(() => 
    files.map(file => getDisplayPath(file)),
    [files]
  )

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
  
  // Save scroll progress when it changes
  useEffect(() => {
    if (prInfo) {
      localStorage.setItem(getScrollKey(prInfo), JSON.stringify(scrollProgress))
    }
  }, [scrollProgress, prInfo])
  
  // Track scroll position by file path (per bucket)
  useEffect(() => {
    const handleScroll = () => {
      // Find the file path that has scrolled past the top of the viewport
      // (with some offset to account for the header)
      const headerOffset = 120 // Account for header + bucket tabs
      let highestVisiblePath: string | null = null
      let highestVisibleTop = -Infinity
      
      fileRefs.current.forEach((element, path) => {
        const rect = element.getBoundingClientRect()
        // If the top of this file is above the viewport (plus offset), we've scrolled past it
        if (rect.top < headerOffset && rect.top > highestVisibleTop) {
          highestVisibleTop = rect.top
          highestVisiblePath = path
        }
      })
      
      setCurrentFilePath(highestVisiblePath)
      
      // Determine if we've scrolled further than before in this bucket
      const currentIndex = highestVisiblePath ? filePaths.indexOf(highestVisiblePath) : -1
      const maxIndex = maxFilePath ? filePaths.indexOf(maxFilePath) : -1
      
      if (highestVisiblePath && currentIndex > maxIndex) {
        setScrollProgress(prev => ({ ...prev, [viewFilter]: highestVisiblePath }))
        setShowScrollMarker(false)
      } else if (maxFilePath && maxIndex >= 0 && currentIndex >= 0 && currentIndex < maxIndex - 1) {
        // Show marker when user has scrolled up past at least 2 files
        setShowScrollMarker(true)
      } else if (maxFilePath && maxIndex === -1) {
        // Max file not in current view - hide marker
        setShowScrollMarker(false)
      } else {
        setShowScrollMarker(false)
      }
    }
    
    window.addEventListener('scroll', handleScroll, { passive: true })
    // Initial check
    handleScroll()
    return () => window.removeEventListener('scroll', handleScroll)
  }, [maxFilePath, filePaths, viewFilter])
  
  const scrollToMarker = useCallback(() => {
    if (!maxFilePath) return
    const element = fileRefs.current.get(maxFilePath)
    if (element) {
      const headerOffset = 120
      const elementPosition = element.getBoundingClientRect().top + window.scrollY
      window.scrollTo({ top: elementPosition - headerOffset, behavior: 'smooth' })
    }
  }, [maxFilePath])
  
  const resetScrollMarker = useCallback(() => {
    if (currentFilePath) {
      setScrollProgress(prev => {
        const updated = { ...prev, [viewFilter]: currentFilePath }
        localStorage.setItem(getScrollKey(prInfo), JSON.stringify(updated))
        return updated
      })
    }
    setShowScrollMarker(false)
  }, [prInfo, currentFilePath, viewFilter])
  
  const setFileRef = useCallback((filePath: string, element: HTMLDivElement | null) => {
    if (element) {
      fileRefs.current.set(filePath, element)
    } else {
      fileRefs.current.delete(filePath)
    }
  }, [])

  const scrollToFile = useCallback((pathOrBasename: string) => {
    const path = pathOrBasename.trim()
    if (!path) return
    let el: HTMLDivElement | undefined
    if (fileRefs.current.has(path)) {
      el = fileRefs.current.get(path)
    } else {
      const basename = path.includes('/') ? path.split('/').pop()! : path
      const fullPath = filePaths.find(fp => fp === path || fp.endsWith('/' + path) || getFileName(fp) === basename)
      if (fullPath) el = fileRefs.current.get(fullPath)
    }
    if (el) {
      const headerOffset = 120
      const top = el.getBoundingClientRect().top + window.scrollY - headerOffset
      window.scrollTo({ top, behavior: 'smooth' })
    }
  }, [filePaths])

  useImperativeHandle(ref, () => ({ scrollToFile }), [scrollToFile])
  
  const toggleSideBySide = () => {
    setViewPrefs(prev => ({ ...prev, sideBySide: !prev.sideBySide }))
  }
  
  const toggleIgnoreWhitespace = () => {
    setViewPrefs(prev => ({ ...prev, ignoreWhitespace: !prev.ignoreWhitespace }))
  }

  const toggleFile = useCallback((filePath: string) => {
    setCollapsedFiles(prev => ({
      ...prev,
      [filePath]: !prev[filePath]
    }))
  }, [])

  const collapseAll = useCallback(() => {
    const allCollapsed: Record<string, boolean> = {}
    files.forEach(file => {
      allCollapsed[getDisplayPath(file)] = true
    })
    setCollapsedFiles(allCollapsed)
  }, [files])

  const expandAll = useCallback(() => {
    setCollapsedFiles({})
  }, [])
  
  // Pre-compute comments for each file to ensure stable references
  const commentsByFile = useMemo(() => {
    const result: Record<string, GroupedComments> = {}
    for (const filePath of filePaths) {
      result[filePath] = {}
    }
    for (const key in comments.grouped) {
      const colonIndex = key.lastIndexOf(':')
      if (colonIndex > 0) {
        const filePath = key.substring(0, colonIndex)
        if (result[filePath]) {
          result[filePath][key] = comments.grouped[key]
        }
      }
    }
    return result
  }, [filePaths, comments.grouped])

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
      {files.map((file, index) => (
        <MemoizedFileWrapper
          key={filePaths[index]}
          file={file}
          filePath={filePaths[index]}
          isCollapsed={collapsedFiles[filePaths[index]] || false}
          onToggle={toggleFile}
          groupedComments={commentsByFile[filePaths[index]] || {}}
          onCommentCreated={onCommentCreated}
          sideBySide={viewPrefs.sideBySide}
          ignoreWhitespace={viewPrefs.ignoreWhitespace}
          setFileRef={setFileRef}
          category={categoryMap?.get(filePaths[index])}
        />
      ))}
      
      {/* Scroll progress marker */}
      <ScrollMarker
        show={showScrollMarker}
        maxFileIndex={maxFilePath ? filePaths.indexOf(maxFilePath) : -1}
        currentFileIndex={currentFilePath ? filePaths.indexOf(currentFilePath) : -1}
        totalFiles={files.length}
        fileName={maxFilePath ? getFileName(maxFilePath) : ''}
        onJumpToMarker={scrollToMarker}
        onReset={resetScrollMarker}
      />
    </div>
  )
})

export default DiffViewer
