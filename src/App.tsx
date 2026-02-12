import { useState, useEffect, useCallback, useMemo } from 'react'
import DiffViewer from './components/DiffViewer'
import Header from './components/Header'
import ChatPanel from './components/ChatPanel'
import type { PRInfo, DiffResponse, CommentsResponse } from './types'

// Get display path handling /dev/null
function getDisplayPath(file: { from: string; to: string }): string {
  if (file.to === '/dev/null' || !file.to) return file.from
  if (file.from === '/dev/null' || !file.from) return file.to
  return file.to
}

function App() {
  const [prInfo, setPrInfo] = useState<PRInfo | null>(null)
  const [diff, setDiff] = useState<DiffResponse | null>(null)
  const [comments, setComments] = useState<CommentsResponse>({ comments: [], grouped: {} })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [chatOpen, setChatOpen] = useState(false)

  useEffect(() => {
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
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unknown error')
      } finally {
        setLoading(false)
      }
    }
    
    fetchData()
  }, [])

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
      <Header prInfo={prInfo} />
      <main className={`container mx-auto px-4 py-6 max-w-7xl ${chatOpen ? 'pb-96' : ''}`}>
        {diff && prInfo && (
          <DiffViewer 
            files={diff.parsed} 
            prInfo={prInfo}
            comments={comments}
            onCommentCreated={refreshComments}
          />
        )}
      </main>
      
      {/* AI Chat Panel */}
      <ChatPanel
        files={filePaths}
        prInfo={prInfo}
        isOpen={chatOpen}
        onToggle={toggleChat}
      />
    </div>
  )
}

export default App
