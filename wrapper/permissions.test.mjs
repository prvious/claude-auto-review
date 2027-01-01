import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fingerprint } from './launcher.ts'
import { Permissions } from './permissions.mjs'

const { init, assistant, ask, write, explicit } = JSON.parse(
  readFileSync(new URL('fixtures/permission.json', import.meta.url), 'utf8'),
)
const now = 10_000
const { request_id, request } = ask
const cancel = { type: 'control_cancel_request', request_id }
const response = { type: 'control_response', response: {
  subtype: 'success', request_id, response: { behavior: 'allow', toolUseID: request.tool_use_id },
} }
function start(boot = init, call = assistant) {
  const p = new Permissions('/test/plugin', () => now)
  p.fromClaude(boot)
  p.fromClaude(call)
  return p
}
async function signal(r = request, extra = {}) {
  const hash = await fingerprint(r.tool_name, r.input)
  return { type: 'system', subtype: 'ui_log', session_id: init.session_id, plugin: 'approval-reviewer',
    text: 'pclaude/v1 ' + JSON.stringify({ id: r.tool_use_id, hash, at: now, ...extra }) }
}

test('a reviewed native ask gets one narrow reply and never an updated rule', async () => {
  const p = start()
  assert.equal(p.fromClaude(await signal()), null)
  assert.deepEqual(p.fromClaude(ask), response)
  assert.equal(p.fromClaude(ask), null)
  assert.equal(p.fromClaude(cancel), null)
  assert.equal(p.fromClaude({ ...ask, request_id: 'retry' }), undefined)
  assert.equal(p.fromClaude({ type: 'result' }), undefined)
  assert.equal(p.fromClaude(ask), null)
})

test('concurrent identical commands and a write are matched by ID, even in reverse order', async () => {
  const second = { ...request, tool_use_id: 'toolu_b' }
  const p = start()
  p.fromClaude({ ...assistant, message: { content: [second, write.request].map(r =>
    ({ type: 'tool_use', name: r.tool_name, id: r.tool_use_id, input: r.input })) } })
  p.fromClaude(await signal(second))
  p.fromClaude(await signal(write.request))
  assert.equal(p.fromClaude(ask), undefined)
  assert.equal(p.fromClaude(write).response.response.toolUseID, 'toolu_write')
  assert.equal(p.fromClaude({ ...ask, request_id: 'b', request: second }).response.request_id, 'b')
})

test('a late review cannot race a human, duplicate the prompt or swallow its first cancellation', async () => {
  const p = start()
  assert.equal(p.fromClaude(ask), undefined)
  p.fromClaude(await signal())
  assert.equal(p.fromClaude(ask), null)
  assert.equal(p.fromClaude(cancel), undefined)
  assert.equal(p.fromClaude(cancel), null)
  assert.equal(p.fromClaude({ ...ask, request_id: 'later' }), undefined)
  const early = start()
  early.fromClaude(await signal())
  early.fromClaude(cancel)
  assert.equal(early.fromClaude(ask), null)
})

test('explicit, interaction-only, managed, unknown and changed requests stay with the SDK', async () => {
  for (const extra of [explicit, { decision_reason_type: 'hook' }, { server_policy_ask_only: true },
    { requires_user_interaction: true }, { agent_id: 'child' }, { tool_name: 'ExitPlanMode' },
    { tool_name: 'AskUserQuestion' }, { decision_reason: 'Special approval required' },
    { permission_suggestions: [] }, { unknown_field: true }, { input: { command: 'different' } }]) {
    const p = start()
    p.fromClaude(await signal())
    assert.equal(p.fromClaude({ ...ask, request: { ...request, ...extra } }), undefined)
  }
  const p = start()
  p.fromClaude(await signal())
  assert.equal(p.fromClaude({ ...ask, session_id: 'other' }), undefined)
})

test('version, plugin provenance, mode, parent and session identity are required', async () => {
  const [plugin] = init.plugins
  for (const patch of [{ permissionMode: 'plan' }, { permissionMode: 'auto' }, { session_id: 'different' },
    { claude_code_version: '2.1.359' }, { plugins: undefined }, { plugins: [plugin, plugin] },
    { plugins: [{ ...plugin, path: '/other' }] }, { plugins: [{ ...plugin, source: 'marketplace' }] }]) {
    const p = start({ ...init, ...patch })
    p.fromClaude(await signal())
    assert.equal(p.fromClaude(ask), undefined)
  }
  for (const patch of [{ parent_tool_use_id: 'parent' }, { agent_id: 'child' }, { session_id: 'other' }]) {
    const p = start(init, { ...assistant, ...patch })
    p.fromClaude(await signal())
    assert.equal(p.fromClaude(ask), undefined)
  }
})

test('untrusted or stale signals never decide a request, and ordinary logs are transparent', async () => {
  const valid = await signal()
  for (const frame of [{ ...valid, plugin: 'wrong' }, { ...valid, session_id: 'other' },
    { ...valid, text: 'pclaude/v1 broken' }, { ...valid, type: 'assistant' },
    await signal(request, { at: now - 5001 }), await signal(request, { at: now + 1 }),
    await signal(request, { id: 'toolu_other' }), await signal(request, { hash: 'invalid' })]) {
    const p = start()
    p.fromClaude(frame)
    assert.equal(p.fromClaude(ask), undefined)
  }
  const p = start()
  assert.equal(p.fromClaude({ ...valid, text: 'ordinary status' }), undefined)
  p.fromClaude(valid)
  p.fromClaude(valid)
  assert.equal(p.fromClaude(ask), undefined)
})

test('interruption, new input, mode updates and results retire proofs before the next request', async () => {
  for (const frame of [{ type: 'user' }, ...['interrupt', 'set_permission_mode', 'apply_flag_settings']
    .map(subtype => ({ type: 'control_request', request: { subtype } }))]) {
    const p = start()
    p.fromClaude(await signal())
    p.fromHost(frame)
    assert.equal(p.fromClaude(ask), undefined)
  }
  for (const frame of [{ type: 'result' }, { type: 'system', subtype: 'status', permissionMode: 'plan' },
    { type: 'user', session_id: init.session_id, message: { content: [
      { type: 'tool_result', tool_use_id: request.tool_use_id },
    ] } }]) {
    const p = start()
    p.fromClaude(await signal())
    p.fromClaude(frame)
    assert.equal(p.fromClaude(ask), undefined)
  }
})
