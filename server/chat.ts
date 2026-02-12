import { ChildProcess, spawn, spawnSync } from 'child_process'
import type { WebSocket } from 'ws'

interface AgentConfig {
  name: string
  command: string
  args: string[]
  // How to pass the prompt: 'stdin' pipes to stdin, 'arg' appends as final argument
  promptMode: 'stdin' | 'arg'
}

const AGENTS: Record<string, AgentConfig> = {
  'claude': {
    name: 'Claude Code',
    command: 'claude',
    args: ['-p'], // -p for print mode (non-interactive)
    promptMode: 'stdin'
  },
  'codex': {
    name: 'Codex CLI',
    command: 'codex',
    args: ['exec', '--full-auto'], // exec subcommand for non-interactive use
    promptMode: 'arg' // prompt goes as final positional argument
  }
}

// Check if a command exists
function commandExists(cmd: string): boolean {
  try {
    const result = spawnSync('which', [cmd], { encoding: 'utf-8' })
    return result.status === 0
  } catch {
    return false
  }
}

interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
}

interface ChatSession {
  process: ChildProcess | null
  context: string
  conversationHistory: ChatMessage[]
  agentId: string
}

// Active sessions by websocket
const sessions = new Map<WebSocket, ChatSession>()

export function getAvailableAgents() {
  return Object.entries(AGENTS)
    .filter(([, config]) => commandExists(config.command))
    .map(([id, config]) => ({
      id,
      name: config.name,
      available: true
    }))
}

export function createChatSession(
  ws: WebSocket,
  agentId: string,
  diffContext: string,
  prInfo: { owner: string; repo: string; number: number; title: string },
  conversationHistory: ChatMessage[] = []
): void {
  const agentConfig = AGENTS[agentId]
  if (!agentConfig) {
    ws.send(JSON.stringify({ type: 'error', message: `Unknown agent: ${agentId}` }))
    return
  }

  // Build the system context
  let systemContext = `You are a code review assistant helping review a GitHub Pull Request.

PR: ${prInfo.owner}/${prInfo.repo}#${prInfo.number}
Title: ${prInfo.title}

The user is reviewing a subset of the changes in this PR. Here is the diff they are looking at:

\`\`\`diff
${diffContext}
\`\`\`

Help the user understand and review these changes. You can:
- Explain what specific changes do
- Compare changes to other files if asked
- Suggest improvements or identify potential issues
- Answer questions about the code

Be concise and focus on what's relevant to the specific changes shown.`

  // Filter out system messages from history and add previous conversation context
  const relevantHistory = conversationHistory.filter(m => m.role !== 'system')
  if (relevantHistory.length > 0) {
    systemContext += `\n\n--- Previous conversation (for context) ---\n`
    for (const msg of relevantHistory) {
      const roleLabel = msg.role === 'user' ? 'User' : 'Assistant'
      systemContext += `\n${roleLabel}: ${msg.content}\n`
    }
    systemContext += `\n--- End of previous conversation ---\n\nPlease continue helping with the code review, keeping the above conversation in mind.`
  }

  const session: ChatSession = {
    process: null,
    context: systemContext,
    conversationHistory: relevantHistory,
    agentId
  }

  sessions.set(ws, session)

  ws.send(JSON.stringify({ 
    type: 'session-created', 
    agentName: agentConfig.name
  }))
}

export async function sendPrompt(ws: WebSocket, message: string): Promise<void> {
  const session = sessions.get(ws)
  if (!session) {
    ws.send(JSON.stringify({ type: 'error', message: 'No active session' }))
    return
  }

  const agentConfig = AGENTS[session.agentId]
  if (!agentConfig) {
    ws.send(JSON.stringify({ type: 'error', message: 'Invalid agent' }))
    return
  }

  // Build the full prompt with context
  const fullPrompt = `${session.context}\n\nUser question: ${message}`

  try {
    // Spawn the CLI process - handle different prompt modes
    const args = [...agentConfig.args]
    
    // For 'arg' mode, append the prompt as the final argument
    if (agentConfig.promptMode === 'arg') {
      args.push(fullPrompt)
    }
    
    const proc = spawn(agentConfig.command, args, {
      stdio: agentConfig.promptMode === 'stdin' ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe']
    })

    session.process = proc

    let outputBuffer = ''
    let errorBuffer = ''
    let hasError = false

    // Handle stdin errors (e.g., EPIPE if process exits early) - only for stdin mode
    if (agentConfig.promptMode === 'stdin') {
      proc.stdin?.on('error', (err) => {
        // Ignore EPIPE - process may have exited, we'll handle it in 'close'
        if ((err as NodeJS.ErrnoException).code !== 'EPIPE') {
          console.error('stdin error:', err)
        }
      })
    }

    // Handle stdout - stream chunks to the client
    proc.stdout?.on('data', (data: Buffer) => {
      const chunk = data.toString()
      outputBuffer += chunk
      try {
        ws.send(JSON.stringify({ type: 'chunk', content: chunk }))
      } catch {
        // WebSocket may be closed
      }
    })

    // Handle stderr
    proc.stderr?.on('data', (data: Buffer) => {
      errorBuffer += data.toString()
    })

    // Handle process completion
    proc.on('close', (code) => {
      session.process = null
      
      if (hasError) return // Already sent error
      
      try {
        if (code === 0) {
          ws.send(JSON.stringify({ type: 'done', content: outputBuffer }))
        } else {
          ws.send(JSON.stringify({ 
            type: 'error', 
            message: errorBuffer || `Process exited with code ${code}` 
          }))
        }
      } catch {
        // WebSocket may be closed
      }
    })

    proc.on('error', (err) => {
      session.process = null
      hasError = true
      try {
        ws.send(JSON.stringify({ 
          type: 'error', 
          message: `Failed to start ${agentConfig.name}: ${err.message}. Make sure '${agentConfig.command}' is installed and in your PATH.`
        }))
      } catch {
        // WebSocket may be closed
      }
    })

    // Send the prompt to stdin and close it - only for stdin mode
    if (agentConfig.promptMode === 'stdin') {
      proc.stdin?.write(fullPrompt, (err) => {
        if (err && (err as NodeJS.ErrnoException).code !== 'EPIPE') {
          console.error('Error writing to stdin:', err)
        }
        proc.stdin?.end()
      })
    }

  } catch (error) {
    try {
      ws.send(JSON.stringify({ 
        type: 'error', 
        message: error instanceof Error ? error.message : 'Unknown error' 
      }))
    } catch {
      // WebSocket may be closed
    }
  }
}

export function cancelPrompt(ws: WebSocket): void {
  const session = sessions.get(ws)
  if (session?.process) {
    session.process.kill('SIGTERM')
    session.process = null
    ws.send(JSON.stringify({ type: 'cancelled' }))
  }
}

export function closeSession(ws: WebSocket): void {
  const session = sessions.get(ws)
  if (session) {
    if (session.process) {
      session.process.kill('SIGTERM')
    }
    sessions.delete(ws)
  }
}

export function hasSession(ws: WebSocket): boolean {
  return sessions.has(ws)
}
