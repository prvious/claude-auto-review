import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const launcher = fileURLToPath(new URL('../dist/pclaude', import.meta.url))
const fake = fileURLToPath(new URL('fixtures/claude.mjs', import.meta.url))
const sdk = ['--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json',
  '--permission-prompt-tool=stdio', '--permission-mode=default', '--model=haiku']
const unmanaged = 'No managed policy on this machine. Every setting belongs to the user.\n\n' +
  'The running server (pid 42, started 2026-12-01T00:00:00Z) runs without a policy, as installed.'

function fixture(t, scenario = '') {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'pclaude test ')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const claude = join(cwd, 'real claude')
  writeFileSync(claude, '#!/bin/sh\nexec "$TEST_RUNNER" "$TEST_CLI" "$@"\n', { mode: 0o755 })
  writeFileSync(join(cwd, 't3'), '#!/bin/sh\n[ "$*" = "policy show" ] || exit 2\necho "$TEST_POLICY"\n', { mode: 0o755 })
  const binary = join(cwd, 'pclaude')
  symlinkSync(launcher, binary)
  const env = { PATH: cwd, TEST_RUNNER: process.execPath, TEST_CLI: fake,
    PCLAUDE_CLAUDE: claude, TEST_POLICY: unmanaged, CASE: scenario, EXAMPLE: 'space & \nλ',
    CLAUDE_CODE_ENTRYPOINT: 't3-code', CLAUDE_AGENT_SDK_VERSION: '0.3.326' }
  const options = { cwd, env, timeout: 10_000 }
  const run = (args, input = '') => spawnSync(binary, args, { ...options, input,
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  return { binary, options, run, env, cwd }
}

test('a symlinked launcher preserves commands, empty arguments, cwd, environment and stdin', t => {
  const { run, env, cwd } = fixture(t)
  for (const args of [['--version'], ['auth', 'status', '--json'], ['plugin', 'list'], ['mcp', 'list'],
    ['--print', 'a b', '', '--', '--version'], ['--bare', 'λ'], ['--help'], [], ['--output-format=stream-json']]) {
    const r = run(args, 'original\n')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stderr, '')
    assert.deepEqual(JSON.parse(r.stdout), { args, cwd, env: env.EXAMPLE, stdin: 'original\n' })
  }
})

test('a missing CLI or a direct or symlink loop fails without running a second wrapper', t => {
  const { run, env, cwd } = fixture(t)
  env.PCLAUDE_CLAUDE = join(cwd, 'missing')
  assert.equal(run([]).status, 127)
  env.PCLAUDE_CLAUDE = launcher
  assert.equal(run([]).status, 126)
  symlinkSync(launcher, join(cwd, 'claude'))
  delete env.PCLAUDE_CLAUDE
  assert.equal(run(['auth', 'status']).status, 126)
})

test('only the tested supervised T3 SDK command loads the session plugin', t => {
  const { run, env } = fixture(t)
  const args = JSON.parse(run(sdk).stdout).args
  assert.match(args[0], /^--plugin-dir=(?:\/private)?\/tmp\/pclaude\.[A-Za-z0-9]{12}\/approval-reviewer$/)
  assert.equal(existsSync(args[0].slice('--plugin-dir='.length)), false, 'private plugin survived child exit')
  assert.deepEqual(args.slice(1), sdk)
  for (const cmd of [sdk.filter(a => !a.includes('permission-prompt')), [...sdk, '--permission-mode', 'plan'],
    [...sdk, '--permission-mode=bypassPermissions'], [...sdk, '--bare'], [...sdk, '--dangerously-skip-permissions']]) {
    assert.deepEqual(JSON.parse(run(cmd).stdout).args, cmd)
  }
  env.CLAUDE_CODE_ENTRYPOINT = 'sdk-ts'
  assert.deepEqual(JSON.parse(run(sdk).stdout).args, sdk)
  env.CLAUDE_CODE_ENTRYPOINT = 't3-code'
  env.CLAUDE_AGENT_SDK_VERSION = 'unknown'
  assert.deepEqual(JSON.parse(run(sdk).stdout).args, sdk)
})

test('managed, unknown or ambiguous T3 policy output leaves Claude alone and stays off stdout', t => {
  const { run, env } = fixture(t)
  for (const policy of ['', 'Managed policy installed', unmanaged.split('\n')[0], unmanaged + '\nPolicy has changed.']) {
    env.TEST_POLICY = policy
    const r = run(sdk)
    assert.deepEqual(JSON.parse(r.stdout).args, sdk)
    assert.match(r.stderr, /stock Claude/)
    assert.doesNotMatch(r.stderr, /policy installed|Policy has changed/)
  }
})

test('both direct and stream modes preserve exit status and bytes across long, invalid and unterminated frames', t => {
  const { run } = fixture(t, 'echo')
  const input = ' {"type":"other","value":"λ"} \r\nnot-json\n' + 'm'.repeat(9 * 1024 * 1024) + '\nlast'
  for (const args of [['--version'], sdk]) {
    const result = run(args, input)
    assert.equal(result.status, 23, result.error?.message)
    assert.equal(result.stderr, 'stderr intact')
    assert.equal(result.stdout.length, input.length)
    assert.ok(result.stdout === input)
  }
})

for (const scenario of ['allowed', 'fallback', 'denied']) {
  test('end to end ' + scenario + ' with split frames, duplicate requests and no private output', async t => {
    const { binary, options, cwd } = fixture(t, scenario)
    const child = spawn(binary, sdk, options)
    const done = once(child, 'close')
    let stderr = ''
    child.stderr.on('data', b => { stderr += b })
    child.stdin.write('{"type":"us')
    child.stdin.write('er","message":"test"}\n')
    const frames = []
    for await (const line of createInterface({ input: child.stdout })) {
      const frame = JSON.parse(line)
      frames.push(frame)
      if (frame.type === 'control_request') {
        child.stdin.write(JSON.stringify({ type: 'control_response', response: {
          subtype: 'success', request_id: frame.request_id, response: { behavior: 'deny', message: 'declined' },
        } }) + '\n')
      }
    }
    assert.deepEqual(await done, [0, null], stderr)
    assert.equal(stderr, '')
    assert.equal(frames.filter(f => f.type === 'control_request').length, scenario === 'fallback' ? 1 : 0)
    assert.ok(frames.every(f => f.subtype !== 'ui_log' && f.type !== 'control_response'))
    assert.equal(frames.at(-1).result, { allowed: 'allow', denied: 'blocked', fallback: 'deny' }[scenario])
    const marker = join(cwd, 'marker')
    if (scenario === 'allowed') assert.equal(readFileSync(marker, 'utf8'), 'x')
    else assert.equal(existsSync(marker), false)
  })
}

test('a termination signal reaches the real child and is reflected to the parent', async t => {
  const { binary, options } = fixture(t, 'signal')
  for (const args of [['--version'], sdk]) {
    const child = spawn(binary, args, options)
    const done = once(child, 'close')
    await once(child.stdout, 'data')
    child.kill('SIGTERM')
    assert.deepEqual(await done, [null, 'SIGTERM'])
  }
})
