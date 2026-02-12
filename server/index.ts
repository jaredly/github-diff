import express, { Request, Response } from 'express'
import cors from 'cors'
import { createServer as createViteServer } from 'vite'
import { createServer as createHttpServer } from 'http'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import parseDiff from 'parse-diff'
import { execa } from 'execa'
import { WebSocketServer, WebSocket } from 'ws'
import { getAvailableAgents, createChatSession, sendPrompt, cancelPrompt, closeSession } from './chat.js'

// Parse CLI arguments
const args = process.argv.slice(2)
if (args.length < 2) {
  console.error('Usage: pnpm dev <pr-url> <diff-file>')
  console.error('Example: pnpm dev https://github.com/owner/repo/pull/123 ./changes.diff')
  process.exit(1)
}

const [prUrl, diffFilePath] = args

// Parse PR URL
const prUrlMatch = prUrl.match(/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)/)
if (!prUrlMatch) {
  console.error('Invalid PR URL. Expected format: https://github.com/owner/repo/pull/123')
  process.exit(1)
}

const [, owner, repo, prNumber] = prUrlMatch

// Read and parse diff file
const resolvedDiffPath = resolve(diffFilePath)
if (!existsSync(resolvedDiffPath)) {
  console.error(`Diff file not found: ${resolvedDiffPath}`)
  process.exit(1)
}

const diffContent = readFileSync(resolvedDiffPath, 'utf-8')
const parsedDiff = parseDiff(diffContent)

// Extract file paths from diff
const diffFiles = parsedDiff.map(file => file.to || file.from)

console.log(`\n📋 PR: ${owner}/${repo}#${prNumber}`)
console.log(`📄 Diff contains ${parsedDiff.length} file(s):`)
diffFiles.forEach(f => console.log(`   - ${f}`))
console.log('')

// Create Express app
const app = express()
app.use(cors())
app.use(express.json())

// Helper to run gh CLI commands
async function ghApi(endpoint: string, method = 'GET', data: Record<string, string> | null = null): Promise<unknown> {
  const args = ['api', endpoint, '-H', 'Accept: application/vnd.github+json']
  
  if (method !== 'GET') {
    args.push('-X', method)
  }
  
  if (data) {
    for (const [key, value] of Object.entries(data)) {
      args.push('-f', `${key}=${value}`)
    }
  }
  
  const result = await execa('gh', args)
  return JSON.parse(result.stdout)
}

// Helper to run gh CLI with raw JSON body
async function ghApiRaw(endpoint: string, method: string, body: unknown): Promise<unknown> {
  const args = ['api', endpoint, '-H', 'Accept: application/vnd.github+json', '-X', method, '--input', '-']
  const result = await execa('gh', args, { input: JSON.stringify(body) })
  return JSON.parse(result.stdout)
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

// API: Get PR info
app.get('/api/pr-info', async (_req: Request, res: Response) => {
  try {
    const pr = await ghApi(`/repos/${owner}/${repo}/pulls/${prNumber}`) as PRResponse
    res.json({
      owner,
      repo,
      number: parseInt(prNumber),
      title: pr.title,
      body: pr.body,
      state: pr.state,
      user: pr.user.login,
      head: pr.head.sha,
      base: pr.base.sha,
      url: prUrl
    })
  } catch (error) {
    console.error('Error fetching PR info:', error)
    res.status(500).json({ error: error instanceof Error ? error.message : 'Unknown error' })
  }
})

// API: Get diff
app.get('/api/diff', (_req: Request, res: Response) => {
  res.json({
    raw: diffContent,
    parsed: parsedDiff,
    files: diffFiles
  })
})

// API: Get comments for files in the diff
app.get('/api/comments', async (_req: Request, res: Response) => {
  try {
    const comments = await ghApi(`/repos/${owner}/${repo}/pulls/${prNumber}/comments`) as CommentResponse[]
    
    const relevantComments = comments.filter(c => diffFiles.includes(c.path))
    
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
        inReplyToId: comment.in_reply_to_id
      })
    }
    
    res.json({ comments: relevantComments, grouped })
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
app.post('/api/comment', async (req: Request<object, unknown, CreateCommentBody>, res: Response) => {
  try {
    const { path, line, body, side = 'RIGHT' } = req.body
    
    if (!path || !line || !body) {
      res.status(400).json({ error: 'Missing required fields: path, line, body' })
      return
    }
    
    const pr = await ghApi(`/repos/${owner}/${repo}/pulls/${prNumber}`) as PRResponse
    
    const comment = await ghApiRaw(`/repos/${owner}/${repo}/pulls/${prNumber}/comments`, 'POST', {
      body,
      commit_id: pr.head.sha,
      path,
      line: parseInt(String(line)),
      side
    }) as CreateCommentResponse
    
    res.json({
      id: comment.id,
      body: comment.body,
      user: comment.user.login,
      createdAt: comment.created_at,
      path: comment.path,
      line: comment.line,
      side: comment.side
    })
  } catch (error) {
    console.error('Error creating comment:', error)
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
  try {
    const { commentId, body } = req.body
    
    if (!commentId || !body) {
      res.status(400).json({ error: 'Missing required fields: commentId, body' })
      return
    }
    
    const reply = await ghApiRaw(`/repos/${owner}/${repo}/pulls/${prNumber}/comments/${commentId}/replies`, 'POST', {
      body
    }) as ReplyResponse
    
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

// Store PR info for ACP context
const prInfoForChat = {
  owner,
  repo,
  number: parseInt(prNumber),
  title: '' // Will be populated on first PR info fetch
}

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
            // Connect to an AI agent
            const { agentId, selectedFiles, conversationHistory } = message
            
            // Build context from selected files or full diff
            let contextDiff = diffContent
            if (selectedFiles && selectedFiles.length > 0) {
              // Filter diff to only include selected files
              const selectedParsed = parsedDiff.filter(file => {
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
            
            // Fetch PR title if we don't have it yet
            if (!prInfoForChat.title) {
              try {
                const pr = await ghApi(`/repos/${owner}/${repo}/pulls/${prNumber}`) as PRResponse
                prInfoForChat.title = pr.title
              } catch {
                prInfoForChat.title = 'Unknown'
              }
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
  
  server.listen(PORT, () => {
    console.log(`🚀 Server running at http://localhost:${PORT}`)
    console.log(`   Reviewing PR: ${prUrl}`)
    console.log(`   Diff file: ${resolvedDiffPath}\n`)
  })
}

start().catch(console.error)
