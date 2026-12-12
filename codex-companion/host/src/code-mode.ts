import { parse, type AnyNode, type MemberExpression, type Pattern } from 'acorn'
import { toolLabel } from './tool-activity.ts'
import { readPlan, type PlanStep } from './plan.ts'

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

function literal(node: AnyNode): unknown {
  if (node.type === 'Literal') return node.value
  if (node.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0].value.cooked
  if (node.type === 'ArrayExpression') return node.elements.map(value => value && literal(value))
  if (node.type === 'ObjectExpression') {
    const fields: Record<string, unknown> = Object.create(null)
    for (const prop of node.properties) {
      if (prop.type !== 'Property' || prop.computed) continue
      const key = prop.key.type === 'Identifier' ? prop.key.name : prop.key.type === 'Literal' ? prop.key.value : undefined
      if (typeof key === 'string') fields[key] = literal(prop.value)
    }
    return fields
  }
}

export function codeModeLabel(source: string | undefined, onPlan?: (plan: PlanStep[]) => void, helpers?: Map<string, string>): string | undefined {
  if (!source || source.length > maxSourceLength || !/tools|store|load/.test(source)) return
  try {
    const calls: { label: string, start: number, plan?: AnyNode }[] = []
    const stored: { key: string, value: unknown }[] = []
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
          if (name && /^[A-Za-z_$][\w$]{0,255}$/.test(name)) calls.push({ label: toolLabel(name), start: current.start, plan: name === 'update_plan' ? current.arguments[0] : undefined })
        } else if (helpers && current.type === 'CallExpression') {
          // Record only the static label of a saved helper, never execute a cell or retain its source
          const fn = current.callee
          if (fn.type === 'Identifier' && fn.name === 'store' && current.arguments.length >= 2) {
            const key = literal(current.arguments[0])
            if (typeof key === 'string' && key.length <= 128) stored.push({ key, value: literal(current.arguments[1]) })
          } else if (fn.type === 'CallExpression' && fn.callee.type === 'Identifier' && fn.callee.name === 'eval') {
            const load = fn.arguments[0]
            if (load?.type === 'CallExpression' && load.callee.type === 'Identifier' && load.callee.name === 'load' && load.arguments[0]) {
              const key = literal(load.arguments[0])
              const label = typeof key === 'string' && helpers.get(key)
              if (label) calls.push({ label, start: current.start })
            }
          }
        }
        for (const child of Object.values(current)) if (Array.isArray(child) || isNode(child)) pending.push(child)
      }
    }
    for (const { key, value } of stored.reverse()) {
      helpers?.delete(key)
      const label = typeof value === 'string' && codeModeLabel(value)
      if (label && helpers && helpers.size < 32) helpers.set(key, label)
    }
    const names = [...new Set(calls.sort((a, b) => a.start - b.start).map(call => call.label).filter(label => label !== 'Code Mode'))]
    const update = calls.findLast(call => call.plan)?.plan
    if (update && onPlan) {
      const value = literal(update) as { plan?: unknown } | undefined
      const plan = readPlan(value?.plan)
      if (plan) onPlan(plan)
    }
    if (names.length) return names.slice(0, 64).join(' / ')
  } catch { /* Older or truncated cells can be incomplete JavaScript */ }
}
