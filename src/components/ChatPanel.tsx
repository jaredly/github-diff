import { useState, useEffect, useRef, useCallback, memo, useMemo, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import type { PRInfo } from '../types'

interface Agent {
  id: string
  name: string
  type: 'acp' | 'cli'
}

interface ConfigOptionValue {
  value: string
  name: string
  description?: string
}

interface ConfigOption {
  id: string
  name: string
  description?: string
  category?: string
  type: 'select'
  currentValue: string
  options: ConfigOptionValue[]
}

interface Message {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  timestamp: string
}

interface Conversation {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messages: Message[]
}

interface ChatPanelProps {
  files: string[]
  prInfo: PRInfo | null
  isOpen: boolean
  onToggle: () => void
  onScrollToFile?: (path: string) => void
}

function getBasename(path: string): string {
  return path.split('/').pop() || path
}

function matchFilePath(files: string[], text: string): string | null {
  const t = text.trim().replace(/^\//, '')
  if (!t) return null
  const exact = files.find(f => f === t || f === text.trim() || f.replace(/^\//, '') === t)
  if (exact) return exact
  const byBasename = files.find(f => getBasename(f) === getBasename(t))
  if (byBasename) return byBasename
  const bySuffix = files.find(f => f.endsWith('/' + t) || f === t)
  if (bySuffix) return bySuffix
  return null
}

// Storage key for conversations
function getConversationsStorageKey(prInfo: PRInfo | null): string | null {
  if (!prInfo) return null
  return `chat-conversations-${prInfo.owner}-${prInfo.repo}-${prInfo.number}`
}

// Load all conversations from localStorage
function loadConversations(prInfo: PRInfo | null): Conversation[] {
  const key = getConversationsStorageKey(prInfo)
  if (!key) return []
  try {
    const stored = localStorage.getItem(key)
    if (stored) {
      return JSON.parse(stored)
    }
  } catch {
    // Ignore parse errors
  }
  return []
}

// Save conversations to localStorage
function saveConversations(prInfo: PRInfo | null, conversations: Conversation[]): void {
  const key = getConversationsStorageKey(prInfo)
  if (!key) return
  try {
    // Filter out streaming messages from each conversation
    const toSave = conversations.map(conv => ({
      ...conv,
      messages: conv.messages.filter(m => !m.id.startsWith('streaming-'))
    }))
    localStorage.setItem(key, JSON.stringify(toSave))
  } catch {
    // Ignore storage errors
  }
}

// Generate a title from the first user message
function generateTitle(messages: Message[]): string {
  const firstUserMsg = messages.find(m => m.role === 'user')
  if (firstUserMsg) {
    const content = firstUserMsg.content.trim()
    return content.length > 50 ? content.slice(0, 47) + '...' : content
  }
  return 'New conversation'
}

// Create a new conversation
function createNewConversation(): Conversation {
  return {
    id: crypto.randomUUID(),
    title: 'New conversation',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: []
  }
}

const MIN_HEIGHT = 200
const MAX_HEIGHT = 800
const DEFAULT_HEIGHT = 350

const ChatPanel = memo(function ChatPanel({ files, prInfo, isOpen, onToggle, onScrollToFile }: ChatPanelProps) {
  const [agents, setAgents] = useState<Agent[]>([])
  const [selectedAgent, setSelectedAgent] = useState<string>('')
  const [selectedFiles, setSelectedFiles] = useState<string[]>([])
  const [useAllFiles, setUseAllFiles] = useState(true)
  const [connected, setConnected] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [conversations, setConversations] = useState<Conversation[]>(() => loadConversations(prInfo))
  const [currentConversationId, setCurrentConversationId] = useState<string | null>(() => {
    const convs = loadConversations(prInfo)
    return convs.length > 0 ? convs[0].id : null
  })
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [panelHeight, setPanelHeight] = useState(DEFAULT_HEIGHT)
  const [isDragging, setIsDragging] = useState(false)
  const [configOptions, setConfigOptions] = useState<ConfigOption[]>([])
  const wsRef = useRef<WebSocket | null>(null)
  const messagesEndRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  // Get current conversation and messages
  const currentConversation = useMemo(() => 
    conversations.find(c => c.id === currentConversationId) || null,
    [conversations, currentConversationId]
  )
  
  const messages = currentConversation?.messages || []

  // Markdown: make file paths (full path or basename) clickable to scroll to that file in the diff
  const markdownComponents = useMemo(() => ({
    code: ({ node, inline, className, children, ...props }: { node?: unknown; inline?: boolean; className?: string; children?: ReactNode }) => {
      const text = (Array.isArray(children) ? children.join('') : String(children ?? '')).trim()
      const isLikelyInline = inline !== false && !text.includes('\n')
      if (isLikelyInline && text && onScrollToFile) {
        const fullPath = matchFilePath(files, text)
        if (fullPath) {
          return (
            <button
              type="button"
              onClick={() => onScrollToFile(fullPath)}
              className={`${className ?? ''} font-mono text-primary hover:underline cursor-pointer bg-base-300/50 px-1 rounded border border-primary/30`}
              title={`Scroll to ${fullPath}`}
            >
              {children}
            </button>
          )
        }
      }
      return <code className={className} {...props}>{children}</code>
    }
  }), [files, onScrollToFile])

  // Update messages for current conversation
  const setMessages = useCallback((updater: Message[] | ((prev: Message[]) => Message[])) => {
    setConversations(prevConvs => {
      return prevConvs.map(conv => {
        if (conv.id !== currentConversationId) return conv
        const newMessages = typeof updater === 'function' 
          ? updater(conv.messages)
          : updater
        // Update title from first user message if it's still default
        const newTitle = conv.title === 'New conversation' 
          ? generateTitle(newMessages)
          : conv.title
        return {
          ...conv,
          messages: newMessages,
          title: newTitle,
          updatedAt: new Date().toISOString()
        }
      })
    })
  }, [currentConversationId])

  // Handle drag resize
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    setIsDragging(true)
  }, [])

  useEffect(() => {
    if (!isDragging) return

    // Add class to body to prevent text selection and change cursor
    document.body.classList.add('resize-dragging')

    const handleMouseMove = (e: MouseEvent) => {
      const newHeight = window.innerHeight - e.clientY
      setPanelHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, newHeight)))
    }

    const handleMouseUp = () => {
      setIsDragging(false)
      document.body.classList.remove('resize-dragging')
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)

    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
      document.body.classList.remove('resize-dragging')
    }
  }, [isDragging])

  // Load conversations when prInfo changes
  useEffect(() => {
    if (prInfo) {
      const loaded = loadConversations(prInfo)
      setConversations(loaded)
      setCurrentConversationId(loaded.length > 0 ? loaded[0].id : null)
    }
  }, [prInfo])

  // Save conversations when they change (debounced)
  useEffect(() => {
    const timer = setTimeout(() => {
      saveConversations(prInfo, conversations)
    }, 500)
    return () => clearTimeout(timer)
  }, [conversations, prInfo])

  // Fetch available agents
  useEffect(() => {
    fetch('/api/agents')
      .then(r => r.json())
      .then(data => {
        setAgents(data)
        if (data.length > 0) {
          setSelectedAgent(data[0].id)
        }
      })
      .catch(console.error)
  }, [])

  // Auto-scroll to bottom on new messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  // Focus input when panel opens
  useEffect(() => {
    if (isOpen && connected) {
      inputRef.current?.focus()
    }
  }, [isOpen, connected])

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return

    setConnecting(true)
    const ws = new WebSocket(`ws://${window.location.host}/ws/chat`)
    wsRef.current = ws

    ws.onopen = () => {
      // Send connect message with agent, file selection, and conversation history
      ws.send(JSON.stringify({
        type: 'connect',
        agentId: selectedAgent,
        selectedFiles: useAllFiles ? [] : selectedFiles,
        // Send existing messages for context continuity when resuming
        conversationHistory: messages.map(m => ({ role: m.role, content: m.content }))
      }))
    }

    ws.onmessage = (event) => {
      const data = JSON.parse(event.data)
      
      switch (data.type) {
        case 'session-created':
          setConnected(true)
          setConnecting(false)
          // Capture config options if available (ACP)
          if (data.configOptions) {
            setConfigOptions(data.configOptions)
          } else {
            setConfigOptions([])
          }
          // Append connection message to existing history
          setMessages(prev => [...prev, {
            id: crypto.randomUUID(),
            role: 'system',
            content: `Connected to ${data.agentName}. Ask me anything about the diff!`,
            timestamp: new Date().toISOString()
          }])
          break
          
        case 'config_options_update':
          // Update config options when agent sends changes
          if (data.configOptions) {
            setConfigOptions(data.configOptions)
          }
          break
          
        case 'chunk':
          // Handle streaming chunks from the CLI
          setMessages(prev => {
            const lastMsg = prev[prev.length - 1]
            if (lastMsg?.role === 'assistant' && lastMsg.id.startsWith('streaming-')) {
              return [
                ...prev.slice(0, -1),
                { ...lastMsg, content: lastMsg.content + data.content }
              ]
            }
            return prev
          })
          break
          
        case 'done':
          setSending(false)
          // Finalize the streaming message
          setMessages(prev => {
            const lastMsg = prev[prev.length - 1]
            if (lastMsg?.role === 'assistant' && lastMsg.id.startsWith('streaming-')) {
              return [
                ...prev.slice(0, -1),
                { ...lastMsg, id: crypto.randomUUID() }
              ]
            }
            return prev
          })
          break

        case 'tool_call':
          // ACP: Agent is using a tool
          setMessages(prev => {
            const lastMsg = prev[prev.length - 1]
            if (lastMsg?.role === 'assistant' && lastMsg.id.startsWith('streaming-')) {
              const toolInfo = `\n\n*🔧 ${data.title}...*`
              return [
                ...prev.slice(0, -1),
                { ...lastMsg, content: lastMsg.content + toolInfo }
              ]
            }
            return prev
          })
          break

        case 'tool_call_update':
          // ACP: Tool call status update (could show completion)
          break

        case 'permission_denied':
          // ACP: Agent tried to do something that's blocked
          setMessages(prev => {
            const lastMsg = prev[prev.length - 1]
            if (lastMsg?.role === 'assistant' && lastMsg.id.startsWith('streaming-')) {
              const notice = `\n\n*⚠️ Blocked: ${data.title} - ${data.reason}*`
              return [
                ...prev.slice(0, -1),
                { ...lastMsg, content: lastMsg.content + notice }
              ]
            }
            return prev
          })
          break
          
        case 'cancelled':
          setSending(false)
          setMessages(prev => {
            const lastMsg = prev[prev.length - 1]
            if (lastMsg?.role === 'assistant' && lastMsg.id.startsWith('streaming-')) {
              if (lastMsg.content) {
                return [
                  ...prev.slice(0, -1),
                  { ...lastMsg, id: crypto.randomUUID(), content: lastMsg.content + '\n\n*[stopped]*' }
                ]
              }
              // Remove empty streaming message
              return prev.slice(0, -1)
            }
            return prev
          })
          // If ACP session was killed, we need to reconnect
          if (data.needsReconnect) {
            setConnected(false)
          }
          break
          
        case 'error':
          setSending(false)
          // Remove empty streaming message if present
          setMessages(prev => {
            const lastMsg = prev[prev.length - 1]
            const filtered = (lastMsg?.role === 'assistant' && lastMsg.id.startsWith('streaming-') && !lastMsg.content)
              ? prev.slice(0, -1)
              : prev
            return [...filtered, {
              id: crypto.randomUUID(),
              role: 'system',
              content: `Error: ${data.message}`,
              timestamp: new Date().toISOString()
            }]
          })
          break
          
        case 'disconnected':
          setConnected(false)
          setMessages(prev => [...prev, {
            id: crypto.randomUUID(),
            role: 'system',
            content: 'Disconnected.',
            timestamp: new Date().toISOString()
          }])
          break
      }
    }

    ws.onerror = () => {
      setConnecting(false)
      setConnected(false)
    }

    ws.onclose = () => {
      setConnected(false)
      setConnecting(false)
    }
  }, [selectedAgent, selectedFiles, useAllFiles, messages])

  const disconnect = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.send(JSON.stringify({ type: 'disconnect' }))
      wsRef.current.close()
      wsRef.current = null
    }
    setConnected(false)
    setConfigOptions([])
  }, [])

  // Change a config option (e.g., model selection)
  const setConfigOption = useCallback((configId: string, value: string) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: 'set_config',
        configId,
        value
      }))
    }
  }, [])

  // Create a new conversation
  const newConversation = useCallback(() => {
    const conv = createNewConversation()
    setConversations(prev => [conv, ...prev])
    setCurrentConversationId(conv.id)
  }, [])

  // Switch to a different conversation
  const switchConversation = useCallback((convId: string) => {
    // Disconnect if connected
    if (wsRef.current) {
      wsRef.current.send(JSON.stringify({ type: 'disconnect' }))
      wsRef.current.close()
      wsRef.current = null
    }
    setConnected(false)
    setCurrentConversationId(convId)
  }, [])

  // Delete current conversation
  const deleteConversation = useCallback(() => {
    if (!currentConversationId) return
    
    setConversations(prev => {
      const filtered = prev.filter(c => c.id !== currentConversationId)
      // Switch to next conversation or null
      if (filtered.length > 0) {
        setCurrentConversationId(filtered[0].id)
      } else {
        setCurrentConversationId(null)
      }
      return filtered
    })
  }, [currentConversationId])

  // Clear all conversations
  const clearAllHistory = useCallback(() => {
    setConversations([])
    setCurrentConversationId(null)
    const key = getConversationsStorageKey(prInfo)
    if (key) {
      localStorage.removeItem(key)
    }
  }, [prInfo])

  const sendMessage = useCallback(() => {
    if (!input.trim() || !wsRef.current || sending) return

    const userMessage: Message = {
      id: crypto.randomUUID(),
      role: 'user',
      content: input.trim(),
      timestamp: new Date().toISOString()
    }
    
    setMessages(prev => [...prev, userMessage])
    setSending(true)
    
    // Add placeholder for assistant response
    setMessages(prev => [...prev, {
      id: 'streaming-' + crypto.randomUUID(),
      role: 'assistant',
      content: '',
      timestamp: new Date().toISOString()
    }])
    
    wsRef.current.send(JSON.stringify({
      type: 'prompt',
      text: input.trim()
    }))
    
    setInput('')
  }, [input, sending])

  const stopGeneration = useCallback(() => {
    if (wsRef.current && sending) {
      wsRef.current.send(JSON.stringify({ type: 'cancel' }))
    }
  }, [sending])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendMessage()
    } else if (e.key === 'Escape' && sending) {
      e.preventDefault()
      stopGeneration()
    }
  }

  const toggleFile = (filePath: string) => {
    setSelectedFiles(prev => 
      prev.includes(filePath)
        ? prev.filter(f => f !== filePath)
        : [...prev, filePath]
    )
  }

  if (!isOpen) {
    return (
      <button
        onClick={onToggle}
        className="fixed bottom-4 right-4 btn btn-primary btn-circle shadow-lg z-50"
        title="Open AI Chat"
      >
        <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
        </svg>
      </button>
    )
  }

  return (
    <div 
      ref={panelRef}
      className="fixed bottom-0 left-0 right-0 bg-base-200 border-t border-base-300 shadow-lg z-50 flex flex-col" 
      style={{ height: `${panelHeight}px` }}
    >
      {/* Drag handle */}
      <div
        className={`absolute top-0 left-0 right-0 h-2 cursor-ns-resize hover:bg-primary/20 transition-colors ${isDragging ? 'bg-primary/30' : ''}`}
        onMouseDown={handleMouseDown}
      >
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-12 h-1 bg-base-content/30 rounded-full" />
      </div>
      
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-2 bg-base-300 border-b border-base-300 mt-2">
        <div className="flex items-center gap-2">
          <span className="font-semibold">AI Assistant</span>
          {connected && (
            <span className="badge badge-success badge-sm">Connected</span>
          )}
          
          {/* Config options (model selector, etc.) - shown when connected */}
          {connected && configOptions.length > 0 && (
            <div className="flex items-center gap-2 ml-2 border-l border-base-content/20 pl-2">
              {configOptions.map(option => (
                <div key={option.id} className="flex items-center gap-1">
                  <span className="text-xs text-base-content/60">{option.name}:</span>
                  <select
                    className="select select-xs select-bordered"
                    value={option.currentValue}
                    onChange={(e) => setConfigOption(option.id, e.target.value)}
                    title={option.description}
                  >
                    {option.options.map(opt => (
                      <option key={opt.value} value={opt.value} title={opt.description}>
                        {opt.name}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          )}
          
          {/* Conversation selector */}
          {conversations.length > 0 && (
            <select
              className="select select-xs select-bordered ml-2 max-w-[200px]"
              value={currentConversationId || ''}
              onChange={(e) => switchConversation(e.target.value)}
              disabled={connecting}
            >
              {conversations.map(conv => (
                <option key={conv.id} value={conv.id}>
                  {conv.title}
                </option>
              ))}
            </select>
          )}
          
          {/* New conversation button */}
          <button
            className="btn btn-xs btn-ghost"
            onClick={newConversation}
            title="New conversation"
            disabled={connecting}
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
          </button>
        </div>
        <div className="flex items-center gap-2">
          {currentConversation && (
            <button 
              className="btn btn-xs btn-ghost text-error" 
              onClick={deleteConversation} 
              title="Delete this conversation"
            >
              Delete
            </button>
          )}
          {conversations.length > 0 && (
            <button 
              className="btn btn-xs btn-ghost text-error" 
              onClick={clearAllHistory} 
              title="Clear all conversations"
            >
              Clear All
            </button>
          )}
          {connected && (
            <button className="btn btn-xs btn-ghost" onClick={disconnect}>
              Disconnect
            </button>
          )}
          <button className="btn btn-xs btn-ghost" onClick={onToggle}>
            ✕
          </button>
        </div>
      </div>
      
      {!connected ? (
        /* Connection UI */
        <div className="flex-1 p-4 overflow-auto">
          {/* Show current conversation history if exists */}
          {currentConversation && messages.length > 0 && (
            <div className="max-w-2xl mx-auto mb-4 space-y-3 pb-4 border-b border-base-300">
              <div className="text-xs text-base-content/60 text-center sticky top-0 bg-base-200 py-1">
                {currentConversation.title} ({messages.length} messages)
              </div>
              {messages.map(msg => (
                <div
                  key={msg.id}
                  className={`chat ${msg.role === 'user' ? 'chat-end' : 'chat-start'}`}
                >
                  <div className={`chat-bubble ${
                    msg.role === 'user' 
                      ? 'chat-bubble-primary' 
                      : msg.role === 'system'
                      ? 'chat-bubble-info'
                      : ''
                  } max-w-[85%]`}>
                    {msg.role === 'assistant' ? (
                      <div className="prose prose-sm prose-invert max-w-none">
                        <ReactMarkdown components={markdownComponents}>{msg.content}</ReactMarkdown>
                      </div>
                    ) : (
                      msg.content
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
          
          {/* No conversation selected prompt */}
          {!currentConversation && (
            <div className="max-w-md mx-auto mb-4 text-center">
              <p className="text-base-content/60 mb-2">No conversation selected</p>
              <button className="btn btn-sm btn-primary" onClick={newConversation}>
                Start New Conversation
              </button>
            </div>
          )}
          
          {currentConversation && <div className="max-w-md mx-auto space-y-4">
            <div className="form-control">
              <label className="label">
                <span className="label-text">Select AI Agent</span>
              </label>
              {agents.length === 0 ? (
                <div className="alert alert-warning text-sm">
                  <span>No AI agents found. Install <code>claude</code> or <code>codex</code> CLI and restart the server.</span>
                </div>
              ) : (
                <select
                  className="select select-bordered w-full"
                  value={selectedAgent}
                  onChange={(e) => setSelectedAgent(e.target.value)}
                  disabled={connecting}
                >
                  {agents.map(agent => (
                    <option key={agent.id} value={agent.id}>
                      {agent.name} {agent.type === 'acp' ? '(ACP)' : '(CLI)'}
                    </option>
                  ))}
                </select>
              )}
            </div>
            
            <div className="form-control">
              <label className="label cursor-pointer justify-start gap-2">
                <input
                  type="checkbox"
                  className="checkbox checkbox-sm"
                  checked={useAllFiles}
                  onChange={(e) => setUseAllFiles(e.target.checked)}
                  disabled={connecting}
                />
                <span className="label-text">Include all files in context</span>
              </label>
            </div>
            
            {!useAllFiles && (
              <div className="form-control">
                <label className="label">
                  <span className="label-text">Select files to include</span>
                </label>
                <div className="max-h-32 overflow-auto border border-base-300 rounded-lg p-2 space-y-1">
                  {files.map(file => (
                    <label key={file} className="flex items-center gap-2 cursor-pointer hover:bg-base-300 p-1 rounded">
                      <input
                        type="checkbox"
                        className="checkbox checkbox-xs"
                        checked={selectedFiles.includes(file)}
                        onChange={() => toggleFile(file)}
                        disabled={connecting}
                      />
                      <span className="text-xs font-mono truncate">{file}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
            
            <button
              className="btn btn-primary w-full"
              onClick={connect}
              disabled={connecting || !selectedAgent}
            >
              {connecting ? (
                <>
                  <span className="loading loading-spinner loading-sm"></span>
                  Connecting...
                </>
              ) : (
                messages.length > 0 ? 'Resume Conversation' : 'Connect'
              )}
            </button>
          </div>}
        </div>
      ) : (
        /* Chat UI */
        <>
          <div className="flex-1 overflow-auto p-4 space-y-3">
            {messages.map(msg => (
              <div
                key={msg.id}
                className={`chat ${msg.role === 'user' ? 'chat-end' : 'chat-start'}`}
              >
                <div className={`chat-bubble ${
                  msg.role === 'user' 
                    ? 'chat-bubble-primary' 
                    : msg.role === 'system'
                    ? 'chat-bubble-info'
                    : ''
                } ${msg.content === '' ? 'opacity-50' : ''} max-w-[85%]`}>
                  {msg.content ? (
                    msg.role === 'assistant' ? (
                      <div className="prose prose-sm prose-invert max-w-none">
                        <ReactMarkdown components={markdownComponents}>{msg.content}</ReactMarkdown>
                      </div>
                    ) : (
                      msg.content
                    )
                  ) : (
                    <span className="loading loading-dots loading-sm"></span>
                  )}
                </div>
              </div>
            ))}
            <div ref={messagesEndRef} />
          </div>
          
          <div className="p-3 border-t border-base-300">
            <div className="flex gap-2">
              <textarea
                ref={inputRef}
                className="textarea textarea-bordered flex-1 min-h-[2.5rem] max-h-24 resize-none"
                placeholder="Ask about the diff..."
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={sending}
                rows={1}
              />
              {sending ? (
                <button
                  className="btn btn-error"
                  onClick={stopGeneration}
                  title="Stop generation"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" viewBox="0 0 20 20" fill="currentColor">
                    <rect x="5" y="5" width="10" height="10" rx="1" />
                  </svg>
                  Stop
                </button>
              ) : (
                <button
                  className="btn btn-primary"
                  onClick={sendMessage}
                  disabled={!input.trim()}
                >
                  Send
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
})

export default ChatPanel
