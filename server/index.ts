import express, { Request, Response } from 'express'
import cors from 'cors'
import { createServer as createViteServer } from 'vite'
import { createServer as createHttpServer } from 'http'
import { readFileSync } from 'fs'
import { join } from 'path'
import { homedir } from 'os'
import parseDiff from 'parse-diff'
import { Octokit } from 'octokit'
import YAML from 'yaml'
import { WebSocketServer, WebSocket } from 'ws'
import { getAvailableAgents, createChatSession, sendPrompt, cancelPrompt, closeSession, categorizeFiles, setConfigOption } from './chat.js'

// Load GitHub token from gh CLI config (~/.config/gh/hosts.yml) or GITHUB_TOKEN env
function getGhAuth(): string {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN
  const configDir = process.env.GH_CONFIG_DIR || join(homedir(), '.config', 'gh')
  for (const name of ['hosts.yml', 'hosts.yaml']) {
    try {
      const filePath = join(configDir, name)
      const raw = readFileSync(filePath, 'utf8')
      const hosts = YAML.parse(raw) as Record<string, { oauth_token?: string; user?: string; users?: Record<string, { oauth_token?: string }> }>
      const github = hosts['github.com']
      if (github?.oauth_token) return github.oauth_token
      if (github?.user && github?.users?.[github.user]?.oauth_token) return github.users[github.user].oauth_token
    } catch {
      continue
    }
  }
  throw new Error('No GitHub token found. Set GITHUB_TOKEN or run: gh auth login')
}

const octokit = new Octokit({ auth: getGhAuth() })

// Types
interface PRInfo {
  owner: string
  repo: string
  number: number
  title: string
  body: string | null
  state: string
  user: string
  head: string
  base: string
  url: string
}

interface ParsedFile {
  from: string
  to: string
  chunks?: Array<{
    content: string
    changes?: Array<{ content: string }>
  }>
}

type FileBucket = 'must_review' | 'skim' | 'cosmetic'

interface FileCategory {
  path: string
  bucket: FileBucket
  reason: string
  reviewNote?: string
}

interface SessionState {
  prInfo: PRInfo | null
  diffContent: string
  parsedDiff: ParsedFile[]
  diffFiles: string[]
  categories: FileCategory[]
  categorized: boolean
}

// Session state - in memory only; client persists prUrl + categories in localStorage
let session: SessionState = {
  prInfo: null,
  diffContent: '',
  parsedDiff: [],
  diffFiles: [],
  categories: [],
  categorized: false
}

// Create Express app
const app = express()
app.use(cors({
  origin: ['http://localhost:3001', 'http://127.0.0.1:3001']
}))
app.use(express.json({ limit: '50mb' })) // Large limit for big diffs

// File object from List pull request files API
interface PRFile {
  filename: string
  previous_filename?: string | null
  status: string
  patch?: string | null
}

// Fetch all PR files via "List pull request files" (paginated), then build combined diff.
// This ensures we have every file before building the diff or running categorization.
async function fetchPRDiff(owner: string, repo: string, prNumber: number): Promise<string> {
  const allFiles = await octokit.paginate(octokit.rest.pulls.listFiles, {
    owner,
    repo,
    pull_number: prNumber,
    per_page: 100
  }) as PRFile[]

  console.log(`   Fetched ${allFiles.length} files, building diff...`)

  const parts: string[] = []
  for (const file of allFiles) {
    const from = file.status === 'added' ? '/dev/null' : (file.previous_filename ?? file.filename)
    const to = file.status === 'removed' ? '/dev/null' : file.filename
    const gitHeader = `diff --git a/${from} b/${to}`

    if (file.patch) {
      // GitHub's patch field starts with ---/+++, but parse-diff needs "diff --git" to see file boundaries
      parts.push(file.patch.startsWith('diff ') ? file.patch : `${gitHeader}\n${file.patch}`)
    } else {
      // Binary or too-large file: minimal entry so file still appears in the list
      parts.push(`${gitHeader}\n--- a/${from}\n+++ b/${to}\n(Binary or large file not shown)`)
    }
  }
  return parts.join('\n\n')
}

interface PRResponse {
  title: string
  body: string | null
  state: string
  user: { login: string }
  head: { sha: string }
  base: { sha: string }
}

interface CommentResponse {
  id: number
  body: string
  user: { login: string }
  created_at: string
  updated_at: string
  path: string
  line: number
  original_line?: number
  side: string
  in_reply_to_id?: number
}

// API: Get current session state
app.get('/api/session', (_req: Request, res: Response) => {
  res.json({
    loaded: session.prInfo !== null,
    prInfo: session.prInfo,
    fileCount: session.diffFiles.length,
    categorized: session.categorized,
    categories: session.categories
  })
})

// API: Import a PR by URL
app.post('/api/import', async (req: Request, res: Response) => {
  try {
    const { prUrl } = req.body
    
    if (!prUrl) {
      res.status(400).json({ error: 'Missing prUrl' })
      return
    }
    
    // Parse PR URL
    const prUrlMatch = prUrl.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/)
    if (!prUrlMatch) {
      res.status(400).json({ error: 'Invalid PR URL. Expected format: https://github.com/owner/repo/pull/123' })
      return
    }
    
    const [, owner, repo, prNumberStr] = prUrlMatch
    const prNumber = parseInt(prNumberStr)
    
    console.log(`\n📥 Importing PR: ${owner}/${repo}#${prNumber}`)
    
    // Fetch PR info
    const { data: pr } = await octokit.rest.pulls.get({ owner, repo, pull_number: prNumber })
    
    // Fetch diff
    console.log('   Fetching diff...')
    const diffContent = await fetchPRDiff(owner, repo, prNumber)
    const parsedDiff = parseDiff(diffContent)
    const diffFiles = parsedDiff.map(file => {
      if (file.to === '/dev/null' || !file.to) return file.from
      if (file.from === '/dev/null' || !file.from) return file.to
      return file.to
    })
    
    // Update session state
    session = {
      prInfo: {
        owner,
        repo,
        number: prNumber,
        title: pr.title,
        body: pr.body,
        state: pr.state,
        user: pr.user.login,
        head: pr.head.sha,
        base: pr.base.sha,
        url: prUrl
      },
      diffContent,
      parsedDiff: parsedDiff as ParsedFile[],
      diffFiles,
      categories: [],
      categorized: false
    }
    
    console.log(`   ✅ Loaded ${diffFiles.length} files`)

    res.json({
      success: true,
      prInfo: session.prInfo,
      fileCount: diffFiles.length,
      files: diffFiles
    })
  } catch (error) {
    console.error('Error importing PR:', error)
    res.status(500).json({ error: error instanceof Error ? error.message : 'Unknown error' })
  }
})

// API: Categorize files using AI (optional stream=true for progress events)
app.post('/api/categorize', async (req: Request, res: Response) => {
  const { agentId, stream: wantStream } = req.body

  if (!session.prInfo) {
    res.status(400).json({ error: 'No PR loaded. Import a PR first.' })
    return
  }

  if (!agentId) {
    res.status(400).json({ error: 'Missing agentId' })
    return
  }

  console.log(`\n🤖 Categorizing ${session.diffFiles.length} files with ${agentId}...`)

  if (wantStream) {
    res.setHeader('Content-Type', 'application/x-ndjson')
    res.setHeader('Transfer-Encoding', 'chunked')
  }

  const PROGRESS_INTERVAL_MS = 500
  let lastProgressTime = 0
  const sendProgress = (charsReceived: number) => {
    if (!wantStream || res.writableEnded) return
    const now = Date.now()
    if (now - lastProgressTime >= PROGRESS_INTERVAL_MS || lastProgressTime === 0) {
      lastProgressTime = now
      res.write(JSON.stringify({ type: 'progress', chars: charsReceived }) + '\n')
    }
  }

  try {
    const categories = await categorizeFiles(
      agentId,
      session.diffContent,
      session.diffFiles,
      session.prInfo,
      wantStream ? sendProgress : undefined
    )

    session.categories = categories
    session.categorized = true

    console.log('   ✅ Categorization complete')
    console.log(`   - Must review: ${categories.filter(c => c.bucket === 'must_review').length}`)
    console.log(`   - Skim: ${categories.filter(c => c.bucket === 'skim').length}`)
    console.log(`   - Cosmetic: ${categories.filter(c => c.bucket === 'cosmetic').length}`)

    if (wantStream) {
      res.write(JSON.stringify({ type: 'done', categories }) + '\n')
      res.end()
    } else {
      res.json({ success: true, categories })
    }
  } catch (error) {
    console.error('Error categorizing files:', error)
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (wantStream) {
      res.write(JSON.stringify({ type: 'error', message }) + '\n')
      res.end()
    } else if (!res.headersSent) {
      res.status(500).json({ error: message })
    }
  }
})

// API: Get PR info
app.get('/api/pr-info', (_req: Request, res: Response) => {
  if (!session.prInfo) {
    res.status(400).json({ error: 'No PR loaded' })
    return
  }
  res.json(session.prInfo)
})

// API: Get diff
app.get('/api/diff', (_req: Request, res: Response) => {
  if (!session.prInfo) {
    res.status(400).json({ error: 'No PR loaded' })
    return
  }
  res.json({
    raw: session.diffContent,
    parsed: session.parsedDiff,
    files: session.diffFiles,
    categories: session.categories
  })
})

// API: Get comments for files in the diff (including pending review comments)
app.get('/api/comments', async (_req: Request, res: Response) => {
  if (!session.prInfo) {
    res.status(400).json({ error: 'No PR loaded' })
    return
  }
  
  try {
    const { owner, repo, number } = session.prInfo
    
    // Fetch published review comments on the PR
    const commentsList = await octokit.paginate(octokit.rest.pulls.listReviewComments, { owner, repo, pull_number: number })

    // Also fetch pending reviews to get pending comments
    interface ReviewResponse {
      id: number
      state: string
      user: { login: string }
    }
    interface PendingCommentResponse {
      id: number
      body: string
      path: string
      line: number
      original_line?: number
      side: string
      created_at: string
      updated_at: string
      user: { login: string }
    }

    const { data: reviews } = await octokit.rest.pulls.listReviews({ owner, repo, pull_number: number })
    const pendingReviews = (reviews as ReviewResponse[]).filter(r => r.state === 'PENDING')

    // Fetch comments from pending reviews (API: list review comments for a specific review)
    const pendingCommentsArrays = await Promise.all(
      pendingReviews.map(async (review) => {
        try {
          const { data } = await octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}/comments', {
            owner,
            repo,
            pull_number: number,
            review_id: review.id
          })
          return (Array.isArray(data) ? data : []) as PendingCommentResponse[]
        } catch {
          return []
        }
      })
    )
    const pendingComments = pendingCommentsArrays.flat()
    
    // Combine and filter relevant comments
    const allComments = [
      ...commentsList.map((c: CommentResponse) => ({ ...c, pending: false })),
      ...pendingComments.map((c: PendingCommentResponse) => ({ ...c, pending: true }))
    ]
    
    const relevantComments = allComments.filter(c => session.diffFiles.includes(c.path))
    
    const grouped: Record<string, Array<{
      id: number
      body: string
      user: string
      createdAt: string
      updatedAt: string
      path: string
      line: number
      side: string
      inReplyToId?: number
      pending?: boolean
    }>> = {}
    
    for (const comment of relevantComments) {
      const key = `${comment.path}:${comment.original_line || comment.line}`
      if (!grouped[key]) {
        grouped[key] = []
      }
      grouped[key].push({
        id: comment.id,
        body: comment.body,
        user: comment.user.login,
        createdAt: comment.created_at,
        updatedAt: comment.updated_at,
        path: comment.path,
        line: comment.original_line || comment.line,
        side: comment.side,
        inReplyToId: (comment as CommentResponse).in_reply_to_id,
        pending: (comment as { pending?: boolean }).pending
      })
    }
    
    res.json({ comments: relevantComments, grouped, hasPendingReview: pendingReviews.length > 0 })
  } catch (error) {
    console.error('Error fetching comments:', error)
    res.status(500).json({ error: error instanceof Error ? error.message : 'Unknown error' })
  }
})

interface CreateCommentBody {
  path: string
  line: number
  body: string
  side?: string
}

interface CreateCommentResponse {
  id: number
  body: string
  user: { login: string }
  created_at: string
  path: string
  line: number
  side: string
}

// API: Create a pending review comment
// This creates comments as part of a pending review - they won't be visible until
// the user submits the review on GitHub
app.post('/api/comment', async (req: Request<object, unknown, CreateCommentBody>, res: Response) => {
  if (!session.prInfo) {
    res.status(400).json({ error: 'No PR loaded' })
    return
  }
  
  try {
    const { path, line, body, side = 'RIGHT' } = req.body
    const { owner, repo, number } = session.prInfo
    
    if (!path || !line || !body) {
      res.status(400).json({ error: 'Missing required fields: path, line, body' })
      return
    }
    
    const { data: pr } = await octokit.rest.pulls.get({ owner, repo, pull_number: number })

    // Check for existing pending review
    interface ReviewResponse {
      id: number
      state: string
      user: { login: string }
    }

    const { data: reviews } = await octokit.rest.pulls.listReviews({ owner, repo, pull_number: number })
    const pendingReview = (reviews as ReviewResponse[]).find(r => r.state === 'PENDING')

    let commentId: number

    if (pendingReview) {
      const { data } = await octokit.request('POST /repos/{owner}/{repo}/pulls/{pull_number}/comments', {
        owner,
        repo,
        pull_number: number,
        commit_id: pr.head.sha,
        path,
        line: parseInt(String(line)),
        side,
        body,
        pull_request_review_id: pendingReview.id
      })
      commentId = data.id
    } else {
      // Omit event to create a PENDING review (docs: "By leaving this blank, you set the review action state to PENDING")
      const { data: review } = await octokit.rest.pulls.createReview({
        owner,
        repo,
        pull_number: number,
        commit_id: pr.head.sha,
        comments: [{ path, line: parseInt(String(line)), side: side as 'LEFT' | 'RIGHT', body }]
      })
      commentId = review.id
    }

    res.json({
      id: commentId,
      body,
      user: pr.user?.login ?? '',
      createdAt: new Date().toISOString(),
      path,
      line,
      side,
      pending: true
    })
  } catch (error) {
    console.error('Error creating pending review comment:', error)
    res.status(500).json({ error: error instanceof Error ? error.message : 'Unknown error' })
  }
})

interface ReplyBody {
  commentId: number
  body: string
}

interface ReplyResponse {
  id: number
  body: string
  user: { login: string }
  created_at: string
  path: string
  line: number
}

// API: Reply to a comment
app.post('/api/reply', async (req: Request<object, unknown, ReplyBody>, res: Response) => {
  if (!session.prInfo) {
    res.status(400).json({ error: 'No PR loaded' })
    return
  }
  
  try {
    const { commentId, body } = req.body
    const { owner, repo, number } = session.prInfo
    
    if (!commentId || !body) {
      res.status(400).json({ error: 'Missing required fields: commentId, body' })
      return
    }
    
    const { data: reply } = await octokit.rest.pulls.createReplyForReviewComment({
      owner,
      repo,
      pull_number: number,
      comment_id: commentId,
      body
    })
    
    res.json({
      id: reply.id,
      body: reply.body,
      user: reply.user.login,
      createdAt: reply.created_at,
      path: reply.path,
      line: reply.line
    })
  } catch (error) {
    console.error('Error replying to comment:', error)
    res.status(500).json({ error: error instanceof Error ? error.message : 'Unknown error' })
  }
})

// API: Get available AI agents
app.get('/api/agents', (_req: Request, res: Response) => {
  res.json(getAvailableAgents())
})

// API: Set categories (used when restoring session from localStorage)
app.post('/api/set-categories', (req: Request, res: Response) => {
  if (!session.prInfo) {
    res.status(400).json({ error: 'No PR loaded' })
    return
  }
  const { categories: cats } = req.body as { categories?: FileCategory[] }
  if (!Array.isArray(cats)) {
    res.status(400).json({ error: 'Missing or invalid categories array' })
    return
  }
  session.categories = cats
  session.categorized = cats.length > 0
  res.json({ success: true, categories: session.categories })
})

// API: Clear session (unload PR)
app.post('/api/clear', (_req: Request, res: Response) => {
  session = {
    prInfo: null,
    diffContent: '',
    parsedDiff: [],
    diffFiles: [],
    categories: [],
    categorized: false
  }
  res.json({ success: true })
})

// Start server
const PORT = 3001

async function start() {
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'spa'
  })
  
  app.use(vite.middlewares)
  
  // Create HTTP server
  const server = createHttpServer(app)
  
  // Create WebSocket server for chat
  const wss = new WebSocketServer({ server, path: '/ws/chat' })
  
  wss.on('connection', (ws: WebSocket) => {
    console.log('Chat WebSocket connected')
    
    ws.on('message', async (data) => {
      try {
        const message = JSON.parse(data.toString())
        
        switch (message.type) {
          case 'connect': {
            if (!session.prInfo) {
              ws.send(JSON.stringify({ type: 'error', message: 'No PR loaded' }))
              return
            }
            
            // Connect to an AI agent
            const { agentId, selectedFiles, conversationHistory } = message
            
            // Build context from selected files or full diff
            let contextDiff = session.diffContent
            if (selectedFiles && selectedFiles.length > 0) {
              // Filter diff to only include selected files
              const selectedParsed = session.parsedDiff.filter(file => {
                const filePath = file.to === '/dev/null' ? file.from : (file.to || file.from)
                return selectedFiles.includes(filePath)
              })
              // Rebuild diff string for selected files
              contextDiff = selectedParsed.map(file => {
                const header = `diff --git a/${file.from} b/${file.to}\n`
                const chunks = file.chunks?.map(chunk => {
                  const chunkHeader = chunk.content + '\n'
                  const changes = chunk.changes?.map(c => c.content).join('\n') || ''
                  return chunkHeader + changes
                }).join('\n') || ''
                return header + chunks
              }).join('\n\n')
            }
            
            const prInfoForChat = {
              owner: session.prInfo.owner,
              repo: session.prInfo.repo,
              number: session.prInfo.number,
              title: session.prInfo.title
            }
            
            // Pass conversation history for context continuity
            await createChatSession(ws, agentId, contextDiff, prInfoForChat, conversationHistory || [])
            break
          }
          
          case 'prompt': {
            // Send a message to the connected agent
            await sendPrompt(ws, message.text)
            break
          }
          
          case 'cancel': {
            // Cancel ongoing prompt
            await cancelPrompt(ws)
            break
          }
          
          case 'disconnect': {
            closeSession(ws)
            ws.send(JSON.stringify({ type: 'disconnected' }))
            break
          }
          
          case 'set_config': {
            // Set a config option for ACP sessions
            const { configId, value } = message
            await setConfigOption(ws, configId, value)
            break
          }
        }
      } catch (error) {
        console.error('WebSocket message error:', error)
        ws.send(JSON.stringify({ 
          type: 'error', 
          message: error instanceof Error ? error.message : 'Unknown error' 
        }))
      }
    })
    
    ws.on('close', () => {
      console.log('Chat WebSocket disconnected')
      closeSession(ws)
    })
  })
  
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`\n🚀 GitHub Diff Review server running at http://127.0.0.1:${PORT}`)
    console.log(`   Open the URL to import a PR and start reviewing\n`)
  })
}

start().catch(console.error)
