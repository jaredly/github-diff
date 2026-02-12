import { useState, useEffect } from 'react'
import type { Agent, FileCategory } from '../types'

interface ImportViewProps {
  onImportComplete: () => void
}

type ImportStep = 'url' | 'fetching' | 'categorizing' | 'complete'

export default function ImportView({ onImportComplete }: ImportViewProps) {
  const [step, setStep] = useState<ImportStep>('url')
  const [prUrl, setPrUrl] = useState('')
  const [agents, setAgents] = useState<Agent[]>([])
  const [selectedAgent, setSelectedAgent] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [fileCount, setFileCount] = useState(0)
  const [categories, setCategories] = useState<FileCategory[]>([])
  const [categorizationProgress, setCategorizationProgress] = useState('')
  const [categorizeChars, setCategorizeChars] = useState(0)

  // Fetch available agents on mount
  useEffect(() => {
    fetch('/api/agents')
      .then(r => r.json())
      .then((data: Agent[]) => {
        setAgents(data)
        if (data.length > 0) {
          // Prefer CLI agents for categorization
          const cliAgent = data.find(a => a.type === 'cli')
          setSelectedAgent(cliAgent?.id || data[0].id)
        }
      })
      .catch(err => {
        console.error('Error fetching agents:', err)
      })
  }, [])

  const handleImport = async () => {
    if (!prUrl.trim()) {
      setError('Please enter a PR URL')
      return
    }

    setError(null)
    setStep('fetching')

    try {
      // Import the PR
      const importRes = await fetch('/api/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prUrl: prUrl.trim() })
      })

      if (!importRes.ok) {
        const data = await importRes.json()
        throw new Error(data.error || 'Failed to import PR')
      }

      const importData = await importRes.json()
      setFileCount(importData.fileCount)
      setStep('categorizing')
      setCategorizationProgress('Analyzing files with AI...')
      setCategorizeChars(0)

      const categorizeRes = await fetch('/api/categorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId: selectedAgent, stream: true })
      })

      if (!categorizeRes.ok) {
        const data = await categorizeRes.json().catch(() => ({}))
        throw new Error(data.error || 'Failed to categorize files')
      }

      const contentType = categorizeRes.headers.get('Content-Type') || ''
      if (contentType.includes('application/x-ndjson')) {
        const reader = categorizeRes.body?.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        if (!reader) throw new Error('No response body')
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) {
            if (!line.trim()) continue
            const payload = JSON.parse(line) as { type: string; chars?: number; categories?: FileCategory[]; message?: string }
            if (payload.type === 'progress' && typeof payload.chars === 'number') {
              setCategorizeChars(payload.chars)
            } else if (payload.type === 'done' && Array.isArray(payload.categories)) {
              setCategories(payload.categories)
              setStep('complete')
              return
            } else if (payload.type === 'error') {
              throw new Error(payload.message ?? 'Categorization failed')
            }
          }
        }
        if (buffer.trim()) {
          const payload = JSON.parse(buffer) as { type: string; categories?: FileCategory[]; message?: string }
          if (payload.type === 'done' && Array.isArray(payload.categories)) {
            setCategories(payload.categories)
            setStep('complete')
          } else if (payload.type === 'error') {
            throw new Error(payload.message ?? 'Categorization failed')
          }
        }
      } else {
        const categorizeData = await categorizeRes.json()
        setCategories(categorizeData.categories)
        setStep('complete')
      }

    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error')
      setStep('url')
    }
  }

  const handleSkipCategorization = async () => {
    if (!prUrl.trim()) {
      setError('Please enter a PR URL')
      return
    }

    setError(null)
    setStep('fetching')

    try {
      const importRes = await fetch('/api/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prUrl: prUrl.trim() })
      })

      if (!importRes.ok) {
        const data = await importRes.json()
        throw new Error(data.error || 'Failed to import PR')
      }

      // Skip categorization and go directly to review
      onImportComplete()

    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error')
      setStep('url')
    }
  }

  const getCategorySummary = () => {
    const mustReview = categories.filter(c => c.bucket === 'must_review')
    const skim = categories.filter(c => c.bucket === 'skim')
    const cosmetic = categories.filter(c => c.bucket === 'cosmetic')
    return { mustReview, skim, cosmetic }
  }

  return (
    <div className="min-h-screen bg-base-100 flex items-center justify-center p-4">
      <div className="card bg-base-200 shadow-xl w-full max-w-2xl">
        <div className="card-body">
          <h2 className="card-title text-2xl mb-4">
            <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            GitHub Diff Review
          </h2>

          {step === 'url' && (
            <>
              <p className="text-base-content/70 mb-4">
                Enter a GitHub PR URL to import and categorize the changes for efficient review.
              </p>

              <div className="form-control">
                <label className="label">
                  <span className="label-text">Pull Request URL</span>
                </label>
                <input
                  type="text"
                  placeholder="https://github.com/owner/repo/pull/123"
                  className="input input-bordered w-full"
                  value={prUrl}
                  onChange={(e) => setPrUrl(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleImport()}
                />
              </div>

              <div className="form-control mt-4">
                <label className="label">
                  <span className="label-text">AI Agent for Categorization</span>
                </label>
                <select
                  className="select select-bordered w-full"
                  value={selectedAgent}
                  onChange={(e) => setSelectedAgent(e.target.value)}
                >
                  {agents.map(agent => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name} ({agent.type.toUpperCase()})
                    </option>
                  ))}
                </select>
                {agents.length === 0 && (
                  <p className="text-warning text-sm mt-1">
                    No AI agents available. Install Claude or Codex CLI to enable categorization.
                  </p>
                )}
              </div>

              {error && (
                <div className="alert alert-error mt-4">
                  <span>{error}</span>
                </div>
              )}

              <div className="card-actions justify-end mt-6">
                <button
                  className="btn btn-ghost"
                  onClick={handleSkipCategorization}
                  disabled={!prUrl.trim()}
                >
                  Skip Categorization
                </button>
                <button
                  className="btn btn-primary"
                  onClick={handleImport}
                  disabled={!prUrl.trim() || !selectedAgent}
                >
                  Import & Categorize
                </button>
              </div>
            </>
          )}

          {step === 'fetching' && (
            <div className="flex flex-col items-center py-8">
              <span className="loading loading-spinner loading-lg mb-4"></span>
              <p className="text-lg">Fetching PR diff from GitHub...</p>
            </div>
          )}

          {step === 'categorizing' && (
            <div className="flex flex-col items-center py-8">
              <span className="loading loading-spinner loading-lg mb-4"></span>
              <p className="text-lg mb-2">{categorizationProgress}</p>
              {categorizeChars > 0 && (
                <p className="text-base-content/60 mb-2">
                  Received {categorizeChars.toLocaleString()} characters from AI...
                </p>
              )}
              <p className="text-base-content/60">
                Analyzing {fileCount} files...
              </p>
            </div>
          )}

          {step === 'complete' && (
            <>
              <div className="alert alert-success mb-4">
                <svg xmlns="http://www.w3.org/2000/svg" className="stroke-current shrink-0 h-6 w-6" fill="none" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <span>Categorization complete! {fileCount} files analyzed.</span>
              </div>

              <div className="grid grid-cols-3 gap-4 mb-6">
                <div className="stat bg-error/20 rounded-lg p-4">
                  <div className="stat-title text-error">Must Review</div>
                  <div className="stat-value text-error">{getCategorySummary().mustReview.length}</div>
                </div>
                <div className="stat bg-warning/20 rounded-lg p-4">
                  <div className="stat-title text-warning">Just Skim</div>
                  <div className="stat-value text-warning">{getCategorySummary().skim.length}</div>
                </div>
                <div className="stat bg-success/20 rounded-lg p-4">
                  <div className="stat-title text-success">Cosmetic</div>
                  <div className="stat-value text-success">{getCategorySummary().cosmetic.length}</div>
                </div>
              </div>

              <div className="collapse collapse-arrow bg-base-300 mb-4">
                <input type="checkbox" />
                <div className="collapse-title font-medium">
                  View categorization details
                </div>
                <div className="collapse-content">
                  <div className="space-y-4 max-h-64 overflow-y-auto">
                    {categories.map((cat, idx) => (
                      <div key={idx} className="flex items-start gap-2 text-sm">
                        <span className={`badge badge-sm ${
                          cat.bucket === 'must_review' ? 'badge-error' :
                          cat.bucket === 'skim' ? 'badge-warning' :
                          'badge-success'
                        }`}>
                          {cat.bucket.replace('_', ' ')}
                        </span>
                        <div>
                          <code className="text-xs">{cat.path}</code>
                          <p className="text-base-content/60">{cat.reason}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="card-actions justify-end">
                <button
                  className="btn btn-primary"
                  onClick={onImportComplete}
                >
                  Start Reviewing
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
