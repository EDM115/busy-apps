import { parse, type AnyNode, type MemberExpression, type Pattern } from 'acorn'
import { toolLabel } from './tool-activity.ts'

const maxSourceLength = 32 * 1024

function isNode(value: unknown): value is AnyNode {
  return value !== null && typeof value === 'object' && 'type' in value && typeof value.type === 'string'
}

function bindsTools(pattern: Pattern): boolean {
  switch (pattern.type) {
    case 'Identifier': return pattern.name === 'tools'
    case 'AssignmentPattern': return bindsTools(pattern.left)
    case 'RestElement': return bindsTools(pattern.argument)
    case 'ArrayPattern': return pattern.elements.some(element => element && bindsTools(element))
    case 'ObjectPattern': return pattern.properties.some(property => bindsTools(property.type === 'RestElement' ? property.argument : property.value))
    default: return false
  }
}

function shadowsTools(node: AnyNode): boolean {
  switch (node.type) {
    case 'VariableDeclarator': return bindsTools(node.id)
    case 'CatchClause': return !!node.param && bindsTools(node.param)
    case 'FunctionExpression':
    case 'FunctionDeclaration':
    case 'ArrowFunctionExpression': return node.id?.name === 'tools' || node.params.some(bindsTools)
    case 'ClassExpression':
    case 'ClassDeclaration': return node.id?.name === 'tools'
    case 'AssignmentExpression': return bindsTools(node.left)
    default: return false
  }
}

function memberToolName(member: MemberExpression): string | undefined {
  if (member.object.type !== 'Identifier' || member.object.name !== 'tools') return
  if (!member.computed && member.property.type === 'Identifier') return member.property.name
  if (member.computed && member.property.type === 'Literal' && typeof member.property.value === 'string') return member.property.value
}

export function codeModeLabel(source: string | undefined): string | undefined {
  if (!source || source.length > maxSourceLength || !source.includes('tools')) return
  try {
    const calls: { name: string, start: number }[] = []
    const pending: unknown[] = [parse(source, { ecmaVersion: 'latest', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true })]
    while (pending.length) {
      const current = pending.pop()
      if (Array.isArray(current)) {
        for (const child of current) pending.push(child)
      } else if (isNode(current)) {
        // A cell with its own tools binding is ambiguous without resolving JavaScript scopes
        if (shadowsTools(current)) return
        if (current.type === 'CallExpression' && current.callee.type === 'MemberExpression') {
          const name = memberToolName(current.callee)
          if (name && /^[A-Za-z_$][\w$]{0,255}$/.test(name)) calls.push({ name, start: current.start })
        }
        for (const child of Object.values(current)) if (Array.isArray(child) || isNode(child)) pending.push(child)
      }
    }
    const names = [...new Set(calls.sort((a, b) => a.start - b.start).map(({ name }) => toolLabel(name)))]
    if (names.length) return names.slice(0, 3).join(' / ') + (names.length > 3 ? ` +${names.length - 3}` : '')
  } catch { /* Older or truncated cells can be incomplete JavaScript */ }
}
