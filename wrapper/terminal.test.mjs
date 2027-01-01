import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { register } from './terminal.ts'

const launcher = fileURLToPath(new URL('../dist/pclaude', import.meta.url))
const event = {
  hook_event_name: 'PermissionRequest', permission_mode: 'default', session_id: 'session', prompt_id: 'prompt',
  tool_name: 'Write', tool_input: { file_path: '/work/fixture.txt', content: 'hello' },
  permission_suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
}

function fixture(t) {
  const dir = mkdtempSync('/tmp/pclaude.tester')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { PCLAUDE_RUNTIME: dir }
  const hooks = new Map()
  register((event, ...args) => {
    hooks.set(event, args.at(-1))
    return { catch() {} }
  }, {})
  const engine = {
    env: {
      get: async key => env[key],
      set: async (key, value) => {
        if (value === undefined) delete env[key]
        else env[key] = value
        return {}
      },
    },
    fs: {
      write: async (path, data, options) => {
        assert.equal(options.ifVersion, 0)
        writeFileSync(path, data, { flag: 'wx' })
        return { isSet: true }
      },
      remove: async path => rmSync(path),
      stat: async path => ({ isLink: false, realPath: path, kind: path === '/work' ? 'dir' : 'file' }),
    },
    session: {
      id: async () => 'session', info: async () => ({ promptId: 'prompt' }),
      version: async () => ({ version: '2.1.358' }), cwd: async () => '/work', root: async () => '/work',
    },
    state: { get: async () => ({ value: 'default' }) },
    clock: { now: Date.now, after: () => ({ cancel() {} }) },
  }
  const call = (id, inside, native = { decision: 'ask',
    reason: "Claude requested permissions to write to /work/fixture.txt, but you haven't granted it yet." }) => {
    const { signal } = new AbortController()
    const check = { tool: event.tool_name, input: event.tool_input, tool_use_id: id, approver: 'person' }
    const run = Object.assign(async () => {
      const origin = { plugin: 'engine', tier: 'core' }
      const trace = [{ ...origin, event: 'tool.check', returned: native, outcome: 'returned' }]
      const next = Object.assign(async () => native, { signal, origin, trace })
      assert.equal(await hooks.get('tool.check')(engine, check, next), native)
      await inside()
      return { result: {} }
    }, { signal })
    return hooks.get('tool.call')(engine, { tool: event.tool_name, tool_use_id: id, ...event.tool_input }, run)
  }
  // Run the real command hook with a snapshot of the mod's process environment.
  const prompt = async (extra = {}, overrides = {}) => {
    const child = spawn(launcher, ['--pclaude-hook'], { env: { PATH: '', ...env, ...overrides }, timeout: 3000 })
    const done = once(child, 'close')
    let out = '', err = ''
    child.stdout.on('data', s => { out += s })
    child.stderr.on('data', s => { err += s })
    child.stdin.end(JSON.stringify({ ...event, ...extra }))
    assert.deepEqual(await done, [0, null])
    assert.equal(err, '')
    if (out) assert.deepEqual(JSON.parse(out), { hookSpecificOutput: {
      hookEventName: 'PermissionRequest', decision: { behavior: 'allow' },
    } })
    return !!out
  }
  return { dir, env, call, prompt, engine }
}

test('a native terminal grant is private, single-use under contention and removed on return', async t => {
  const { dir, env, call, prompt } = fixture(t)
  await call('toolu_write', async () => {
    assert.equal(statSync(join(dir, 'prompt.toolu_write')).size, 0)
    assert.doesNotMatch(env.PCLAUDE_GRANT, /fixture.txt|hello/)
    const answers = await Promise.all([prompt(), prompt()])
    assert.equal(answers.filter(Boolean).length, 1)
    assert.equal(await prompt(), false)
  })
  assert.equal(env.PCLAUDE_GRANT, undefined)
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(await prompt({ hook_event_name: 'SessionEnd' }), false)
  assert.equal(existsSync(dir), false)
})

test('terminal asks need a matching prompt, session, input, mode, slot and fresh grant', async t => {
  const { env, dir, call, prompt } = fixture(t)
  await call('toolu_write', async () => {
    for (const patch of [{ session_id: 'other' }, { prompt_id: 'other' }, { tool_use_id: 'another' },
      { permission_suggestions: undefined }, { agent_id: 'child' }, { permission_mode: 'plan' },
      { server_policy_ask_only: true }, { requires_user_interaction: true }, { decision_reason_type: 'hook' },
      { hook_event_name: 'PreToolUse' }]) assert.equal(await prompt(patch), false)
    chmodSync(dir, 0o755)
    assert.equal(await prompt(), false)
    chmodSync(dir, 0o700)
    const stale = { ...JSON.parse(env.PCLAUDE_GRANT), at: Date.now() - 60_000 }
    assert.equal(await prompt({}, { PCLAUDE_GRANT: JSON.stringify(stale) }), false)
    assert.equal(await prompt(), false)
  })
  await call('toolu_second', async () => {
    assert.equal(await prompt({ tool_input: { ...event.tool_input, content: 'different' } }), false)
    assert.equal(await prompt(), false)
  })
})

test('overlapping identical calls cannot claim one another’s slots, including explicit asks', async t => {
  const { call, prompt, env, dir } = fixture(t)
  await call('toolu_one', async () => {
    await call('toolu_two', async () => {
      assert.equal(readdirSync(dir).length, 2)
      assert.equal(await prompt(), false)
    }, { decision: 'ask', rule: 'Write' })
    assert.equal(await prompt(), false)
  })
  await call('toolu_three', async () => {
    assert.equal(env.PCLAUDE_GRANT, undefined)
    assert.equal(await prompt(), false)
  }, { decision: 'ask', hook: 'PreToolUse' })
  await call('toolu_four', async () => assert.equal(await prompt(), true))
})

test('missing metadata and filesystem failures leave the terminal dialog in charge', async t => {
  const { call, prompt, engine, env, dir } = fixture(t)
  engine.session.info = async () => ({})
  await call('toolu_missing', async () => assert.equal(await prompt(), false))
  engine.fs.write = async () => { throw Error('read-only') }
  await call('toolu_unavailable', async () => assert.equal(await prompt(), false))
  assert.deepEqual(readdirSync(dir), [])
  assert.equal(env.PCLAUDE_GRANT, undefined)
})

test('a cancelled call with failed cleanup cannot block the next prompt or grant it permission', async t => {
  const { dir, engine, call, prompt } = fixture(t)
  const remove = engine.fs.remove
  engine.session.info = async () => ({ promptId: 'cancelled' })
  engine.fs.remove = async () => { throw Error('interrupted') }
  await call('toolu_first', async () => {}, { decision: 'ask', rule: 'Write' })
  assert.deepEqual(readdirSync(dir), ['cancelled.toolu_first'])
  engine.fs.remove = remove
  engine.session.info = async () => ({ promptId: 'prompt' })
  await call('toolu_second', async () => assert.equal(await prompt(), true))
  assert.deepEqual(readdirSync(dir), ['cancelled.toolu_first'])
  await prompt({ hook_event_name: 'SessionEnd' })
  assert.equal(existsSync(dir), false)
})

test('SessionEnd does not follow links or delete unrelated files in the runtime directory', async t => {
  const { dir, prompt } = fixture(t)
  const plugin = join(dir, 'terminal')
  mkdirSync(plugin)
  writeFileSync(join(plugin, 'unrelated'), 'keep')
  writeFileSync(join(dir, 'register.ts'), 'keep')
  symlinkSync(dir, join(plugin, 'hooks'))
  await prompt({ hook_event_name: 'SessionEnd' })
  assert.ok(existsSync(join(plugin, 'unrelated')))
  assert.ok(existsSync(join(dir, 'register.ts')))
})
