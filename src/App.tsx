import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import DiffViewer, { type DiffViewerHandle } from './components/DiffViewer'
import Header from './components/Header'
import ChatPanel from './components/ChatPanel'
import ImportView from './components/ImportView'
import type { PRInfo, DiffResponse, CommentsResponse, FileBucket, FileCategory } from './types'

const SESSION_STORAGE_KEY = 'github-diff-session'

interface StoredSession {
  prUrl: string | null
  categories: FileCategory[]
  categorized: boolean
}

function loadSessionFromStorage(): StoredSession | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as StoredSession
    if (data && typeof data.prUrl === 'string' && Array.isArray(data.categories)) {
      return { prUrl: data.prUrl, categories: data.categories, categorized: Boolean(data.categorized) }
    }
  } catch {
    // ignore
  }
  return null
}

function saveSessionToStorage(s: StoredSession): void {
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(s))
  } catch {
    // ignore
  }
}

function clearSessionFromStorage(): void {
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY)
  } catch {
    // ignore
  }
}

// Get display path handling /dev/null
function getDisplayPath(file: { from: string; to: string }): string {
  if (file.to === '/dev/null' || !file.to) return file.from
  if (file.from === '/dev/null' || !file.from) return file.to
  return file.to
}

type ViewFilter = 'all' | FileBucket

function App() {
  const [prInfo, setPrInfo] = useState<PRInfo | null>(null)
  const [diff, setDiff] = useState<DiffResponse | null>(null)
  const [comments, setComments] = useState<CommentsResponse>({ comments: [], grouped: {} })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [chatOpen, setChatOpen] = useState(false)
  const [sessionLoaded, setSessionLoaded] = useState(false)
  const [viewFilter, setViewFilter] = useState<ViewFilter>('all')
  const [categories, setCategories] = useState<FileCategory[]>([])
  const diffViewerRef = useRef<DiffViewerHandle>(null)
  const appliedInitialViewFilter = useRef(false)

  // Default to must_review only when we have categories (categorization wasn't skipped)
  useEffect(() => {
    if (!sessionLoaded || categories.length === 0) {
      if (!sessionLoaded) appliedInitialViewFilter.current = false
      return
    }
    if (appliedInitialViewFilter.current) return
    appliedInitialViewFilter.current = true
    setViewFilter('must_review')
  }, [sessionLoaded, categories.length])

  // Check for existing session on mount: server first, then restore from localStorage if needed
  useEffect(() => {
    async function checkSession() {
      try {
        const res = await fetch('/api/session')
        const data = await res.json()

        if (data.loaded) {
          setSessionLoaded(true)
          setCategories(data.categories || [])
          await fetchData()
          return
        }

        const stored = loadSessionFromStorage()
        if (stored?.prUrl) {
          const importRes = await fetch('/api/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prUrl: stored.prUrl })
          })
          if (!importRes.ok) {
            setLoading(false)
            return
          }
          if (stored.categories?.length) {
            await fetch('/api/set-categories', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ categories: stored.categories })
            })
          }
          setSessionLoaded(true)
          await fetchData()
        } else {
          setLoading(false)
        }
      } catch (err) {
        console.error('Error checking session:', err)
        setLoading(false)
      }
    }

    checkSession()
  }, [])

  async function fetchData() {
    try {
      setLoading(true)
      
      const [prRes, diffRes, commentsRes] = await Promise.all([
        fetch('/api/pr-info').then(r => r.json()),
        fetch('/api/diff').then(r => r.json()),
        fetch('/api/comments').then(r => r.json())
      ])
      
      setPrInfo(prRes)
      setDiff(diffRes)
      setComments(commentsRes)

      const cats = diffRes.categories ?? []
      if (cats.length) setCategories(cats)

      saveSessionToStorage({
        prUrl: prRes?.url ?? null,
        categories: cats,
        categorized: cats.length > 0
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error')
    } finally {
      setLoading(false)
    }
  }

  const handleImportComplete = async () => {
    setSessionLoaded(true)
    await fetchData()
  }

  const refreshComments = async () => {
    try {
      const commentsRes = await fetch('/api/comments').then(r => r.json())
      setComments(commentsRes)
    } catch (err) {
      console.error('Error refreshing comments:', err)
    }
  }
  
  const toggleChat = useCallback(() => {
    setChatOpen(prev => !prev)
  }, [])
  
  // Get file paths for the chat panel
  const filePaths = useMemo(() => {
    if (!diff) return []
    return diff.parsed.map(file => getDisplayPath(file))
  }, [diff])

  // Create a map of file path to category for quick lookup
  const categoryMap = useMemo(() => {
    const map = new Map<string, FileCategory>()
    for (const cat of categories) {
      map.set(cat.path, cat)
    }
    return map
  }, [categories])

  // Filter files based on view filter
  const filteredDiff = useMemo(() => {
    if (!diff || viewFilter === 'all') return diff
    
    const filteredParsed = diff.parsed.filter(file => {
      const path = getDisplayPath(file)
      const category = categoryMap.get(path)
      return category?.bucket === viewFilter
    })
    
    return {
      ...diff,
      parsed: filteredParsed,
      files: filteredParsed.map(f => getDisplayPath(f))
    }
  }, [diff, viewFilter, categoryMap])

  // Get counts for each bucket
  const bucketCounts = useMemo(() => {
    const counts = { all: 0, must_review: 0, skim: 0, cosmetic: 0 }
    
    if (!diff) return counts
    
    counts.all = diff.parsed.length
    
    for (const file of diff.parsed) {
      const path = getDisplayPath(file)
      const category = categoryMap.get(path)
      if (category) {
        counts[category.bucket]++
      } else {
        counts.must_review++ // Default uncategorized to must_review
      }
    }
    
    return counts
  }, [diff, categoryMap])

  const handleClearSession = async () => {
    try {
      await fetch('/api/clear', { method: 'POST' })
      clearSessionFromStorage()
      setPrInfo(null)
      setDiff(null)
      setComments({ comments: [], grouped: {} })
      setCategories([])
      setSessionLoaded(false)
      setViewFilter('all')
    } catch (err) {
      console.error('Error clearing session:', err)
    }
  }

  // Show import view if no session is loaded
  if (!sessionLoaded && !loading) {
    return <ImportView onImportComplete={handleImportComplete} />
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-base-100 flex items-center justify-center">
        <span className="loading loading-spinner loading-lg"></span>
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen bg-base-100 flex items-center justify-center">
        <div className="alert alert-error max-w-md">
          <span>Error: {error}</span>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-base-100">
      <Header prInfo={prInfo} onClearSession={handleClearSession} />
      
      {/* Bucket filter tabs */}
      {categories.length > 0 && (
        <div className="sticky top-0 z-40 bg-base-100 border-b border-base-300">
          <div className="container mx-auto px-4 max-w-7xl">
            <div className="tabs tabs-boxed bg-transparent py-2 gap-2">
              <button
                className={`tab ${viewFilter === 'all' ? 'tab-active' : ''}`}
                onClick={() => setViewFilter('all')}
              >
                All ({bucketCounts.all})
              </button>
              <button
                className={`tab ${viewFilter === 'must_review' ? 'tab-active bg-error text-error-content' : 'text-error'}`}
                onClick={() => setViewFilter('must_review')}
              >
                Must Review ({bucketCounts.must_review})
              </button>
              <button
                className={`tab ${viewFilter === 'skim' ? 'tab-active bg-warning text-warning-content' : 'text-warning'}`}
                onClick={() => setViewFilter('skim')}
              >
                Just Skim ({bucketCounts.skim})
              </button>
              <button
                className={`tab ${viewFilter === 'cosmetic' ? 'tab-active bg-success text-success-content' : 'text-success'}`}
                onClick={() => setViewFilter('cosmetic')}
              >
                Cosmetic ({bucketCounts.cosmetic})
              </button>
            </div>
          </div>
        </div>
      )}
      
      <main className={`container mx-auto px-4 py-6 max-w-7xl ${chatOpen ? 'pb-96' : ''}`}>
        {filteredDiff && prInfo && (
          <DiffViewer
            ref={diffViewerRef}
            files={filteredDiff.parsed}
            prInfo={prInfo}
            comments={comments}
            onCommentCreated={refreshComments}
            categoryMap={categoryMap}
            viewFilter={viewFilter}
          />
        )}
        
        {filteredDiff && filteredDiff.parsed.length === 0 && viewFilter !== 'all' && (
          <div className="text-center py-12 text-base-content/60">
            <p className="text-lg">No files in this category</p>
            <button
              className="btn btn-ghost btn-sm mt-2"
              onClick={() => setViewFilter('all')}
            >
              Show all files
            </button>
          </div>
        )}
      </main>
      
      {/* AI Chat Panel */}
      <ChatPanel
        files={filePaths}
        prInfo={prInfo}
        isOpen={chatOpen}
        onToggle={toggleChat}
        onScrollToFile={(path) => diffViewerRef.current?.scrollToFile(path)}
      />
    </div>
  )
}

export default App
