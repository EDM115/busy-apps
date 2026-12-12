import { object, string } from './usage.ts'

const builtInLabels: Readonly<Record<string, string>> = {
  exec: 'Code Mode',
  wait: 'Code Mode',
  exec_command: 'Terminal',
  write_stdin: 'Terminal',
  apply_patch: 'Edit files',
  update_plan: 'Update plan',
}

export function toolLabel(name: string, namespace?: string): string {
  if (namespace === 'mcp__cua_repl' || namespace === 'cua_repl' || /^mcp__cua_repl(?:__|\.)/.test(name)) return 'Computer use'
  if (name === 'web__run') return 'Browse web'
  if (name === 'view_image') return 'View image'
  const tool = name.replace(/^functions\./, '').split('__').at(-1) ?? ''
  if ((!namespace || namespace === 'functions') && !name.startsWith('mcp__') && Object.hasOwn(builtInLabels, tool)) return builtInLabels[tool]
  return /^[\w.-]{1,64}$/.test(tool) ? tool.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ') : 'Tool call'
}

// Use the server's item metadata, keeping command arguments, output and paths off the status display
export function itemToolLabel(item: Record<string, unknown>): string | undefined {
  switch (item.type) {
    case 'commandExecution': {
      const actions = Array.isArray(item.commandActions) ? item.commandActions.map(action => object(action).type) : []
      if (actions.length && actions.every(action => action === 'read')) return 'Read files'
      if (actions.length && actions.every(action => action === 'listFiles')) return 'List files'
      if (actions.length && actions.every(action => action === 'search')) return 'Search files'
      return 'Terminal'
    }
    case 'fileChange': return 'Edit files'
    case 'webSearch': return 'Web search'
    case 'imageView': return 'View image'
    case 'imageGeneration': return 'Generate image'
    case 'mcpToolCall':
    case 'dynamicToolCall':
    case 'collabAgentToolCall': {
      const name = string(item.tool)
      return name ? toolLabel(name, string(item.server ?? item.namespace)) : undefined
    }
  }
}
