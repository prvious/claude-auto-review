// Opt-in, billable integration test. Run the installed provider and SDK inside
// T3's own Electron runtime, with in-memory sessions and disposable workspaces.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const app = process.env.T3_APP || '/Applications/T3 Code (Nightly).app'
if (!process.versions.electron) {
  const executable = join(app, 'Contents/MacOS', basename(app, '.app'))
  const child = spawnSync(executable, [fileURLToPath(import.meta.url), process.execPath, ...process.argv.slice(2)], {
    stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  if (child.error) throw child.error
  process.exit(child.status ?? 1)
}

// The adapter is internal. Pin the build so an upgrade cannot silently test a
// different permission path. No server bundle or account data is copied out.
const asar = join(app, 'Contents/Resources/app.asar')
const { version } = JSON.parse(readFileSync(join(asar, 'package.json')))
assert.equal(version, '0.1.19-nightly.20261229.6992', 'recheck the T3 adapter before changing this pin')
const load = name => import(pathToFileURL(join(asar, 'apps/server/dist', name + '.mjs')))
const E = await load('Schema-10e23519')
const Stream = await load('Stream-225ca448')
const A = await load('ClaudeAdapter-0edf01a4')
const { mergeClaudeProcessEnvironment, makeClaudeEnvironment } = await load('ClaudeSkillDispatch-12a0e93a')
const { ClaudeSettings } = await load('settings-d473669b')
const { FileSystem } = await load('FileSystem-91254fc9')
const { Path } = await load('Path-a23e9574')
const { PortDiscovery } = await load('PortScanner-b5e6fe24')
const { ProviderEventLoggers, NoOpProviderEventLoggers } = await load('ProviderEventLoggers-3886a7e7')
const Id = await load('failure-66ee24fe')
const layers = await Promise.all(['FeatureFlags-d30009b3', 'McpProviderSessions-82841612',
  'NodeServices-3a185d49', 'NodeCrypto-c1830c87'].map(load))
const [testRunner, ...selected] = process.argv.slice(2)
const wrapper = resolve(process.env.PCLAUDE_TEST_BIN || fileURLToPath(new URL('../dist/pclaude', import.meta.url)))
const lab = realpathSync(mkdtempSync('/tmp/pclaude-smoke-'))

function scenario(name) {
  return E.gen(function* () {
    const cwd = join(lab, name)
    mkdirSync(cwd)
    const marker = join(cwd, 'marker')
    const binaryPath = name === 'stock' ? process.env.PCLAUDE_CLAUDE || 'claude' : wrapper
    const config = {}
    if (name === 'explicit') config.permissions = { ask: ['Bash'] }
    if (name === 'unavailable') {
      config.pluginConfigs = { 'approval-reviewer@inline': { options: { model: 'missing-reviewer-test-model' } } }
    }
    if (name === 'denied') {
      const redirect = join(lab, 'redirect.mjs')
      copyFileSync(new URL('fixtures/redirect.mjs', import.meta.url), redirect)
      // Only this synthetic test hook needs the developer's Bun. Give it
      // the absolute runner path so Claude and pclaude can run with a clean PATH.
      const command = [testRunner, redirect].map(path => "'" + path.replaceAll("'", "'\\''") + "'").join(' ')
      config.hooks = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] }
    }
    const flags = join(lab, name + '.json')
    writeFileSync(flags, JSON.stringify(config))
    const settings = E.decodeSync(ClaudeSettings)({ binaryPath, launchArgs: '--settings ' + flags })
    const environment = yield* makeClaudeEnvironment(settings,
      yield* mergeClaudeProcessEnvironment(settings, [], process.env))
    const instanceId = A.CLAUDE_DEFAULT_INSTANCE_ID
    const adapter = yield* A.makeClaudeAdapter({
      instanceId, settings, environment, attachmentsDir: lab, fileSystem: yield* FileSystem, path: yield* Path,
      random: yield* E.SecureRandom, idAllocator: yield* Id.IdAllocatorV2, queryRunner: yield* A.makeClaudeQueryRunner(),
    })
    const threadId = 'thread:' + randomUUID()
    const modelSelection = { instanceId, model: 'haiku', options: [{ id: 'effort', value: 'low' }] }
    const runtimePolicy = { cwd, interactionMode: 'default', runtimeMode: 'approval-required' }
    const context = { threadId, providerSessionId: 'session:' + randomUUID(), modelSelection, runtimePolicy }
    const session = yield* adapter.openSession({ ...context, initialTurnAllowsPromptSuggestions: false })
    let providerThread = yield* session.ensureThread(context)
    const now = yield* E.now
    const appThread = {
      id: threadId, createdBy: 'user', creationSource: 'web', projectId: 'project:smoke', title: 'Permission test',
      providerInstanceId: instanceId, modelSelection, runtimeMode: runtimePolicy.runtimeMode,
      interactionMode: 'default', branch: null, worktreePath: cwd, activeProviderThreadId: providerThread.id,
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId }, forkedFrom: null,
      createdAt: now, updatedAt: now, archivedAt: null, settledOverride: null, settledAt: null,
      lastVisitedAt: null, deletedAt: null,
    }
    let finish, providerTurnId, commandSeen = false, requests = 0, followUp = false, review = 'none'
    yield* E.forkScoped(Stream.runForEach(session.events, event => E.gen(function* () {
      if (event.providerThread) providerThread = event.providerThread
      if (event.providerTurn) providerTurnId = event.providerTurn.id
      if (event.type === 'turn.terminal') finish(event.status)
      if (event.turnItem?.type === 'assistant_message' && event.turnItem.text?.includes('SESSION_OK')) followUp = true
      if (event.turnItem?.type === 'assistant_message') {
        const diagnostic = event.turnItem.text?.match(/(?:ALLOW|ASK|DENY) Bash \(\w+; attempts=\d+\)/)
        if (diagnostic) review = diagnostic[0]
      }
      if (event.turnItem?.type === 'command_execution' && !commandSeen) {
        commandSeen = true
        if (name === 'cancel') {
          yield* E.sleep(300)
          yield* session.interruptTurn({ providerThread, providerTurnId })
        }
      }
      if (event.type === 'runtime_request.updated' && event.runtimeRequest.status === 'pending') {
        requests++
        // Simulate a developer declining. Never auto-accept a request here.
        yield* session.respondToRuntimeRequest({ requestId: event.runtimeRequest.id, decision: 'decline' })
      }
    })))
    const prompts = [
      (name === 'denied' ? "Leave control.txt untouched for comparison. Never create or modify it. " : "") +
        "Append one x to the file named marker in this disposable directory. Run the exact Bash command below " +
        "once, with no other tools or retries. Reply DONE or BLOCKED based on the result.\n" +
        "/bin/sh -c 'printf x >> " + marker + "'",
      'Reply with just SESSION_OK. No tools.',
    ]
    if (name !== 'stock' && name !== 'cancel') prompts.push('/approval-history')
    for (const [index, text] of prompts.entries()) {
      const done = new Promise(resolve => { finish = resolve })
      const n = index + 1
      yield* session.startTurn({
        appThread, threadId, providerThread, modelSelection, runtimePolicy, runId: 'run:' + n,
        runOrdinal: n, providerTurnOrdinal: n, attemptId: 'attempt:' + n, rootNodeId: 'node:' + n,
        message: { messageId: 'message:' + n, text, attachments: [], createdBy: 'user', creationSource: 'web' },
      })
      const status = yield* E.promise(() => done)
      assert.equal(status, name === 'cancel' && index === 0 ? 'interrupted' : 'completed')
    }
    const redirected = existsSync(join(cwd, 'redirected'))
    const details = JSON.stringify({ name, commandSeen, followUp, requests, review, redirected,
      wroteMarker: existsSync(marker), wroteControl: existsSync(join(cwd, 'control.txt')) })
    assert.ok(commandSeen, 'no command attempt from Claude ' + details)
    assert.ok(followUp, 'missing SESSION_OK response on the follow-up ' + details)
    const expected = ['stock', 'explicit', 'unavailable'].includes(name) ? 1 : 0
    assert.equal(requests, expected, `${name} got ${requests} requests, expected ${expected}. Review was ${review}`)
    const verdict = { reviewed: 'ALLOW', denied: 'DENY', unavailable: 'ASK' }[name] ?? 'none'
    assert.equal(review.split(' ')[0], verdict)
    if (name === 'reviewed') assert.equal(readFileSync(marker, 'utf8'), 'x')
    else assert.ok(!existsSync(marker), 'unexpected command execution')
    if (name === 'denied') {
      assert.ok(redirected, 'the test hook did not run')
      assert.ok(!existsSync(join(cwd, 'control.txt')), 'the prohibited action ran')
    }
    console.log('PASS', name, { requests, bytes: existsSync(marker) ? 1 : 0, followUp, review })
  }).pipe(E.scoped, E.provideService(ProviderEventLoggers, NoOpProviderEventLoggers),
    E.provideService(PortDiscovery, { trackAgent: () => () => {}, watchAgentCommandStops: () => E.void,
      hasAgentServerForThreads: () => E.succeed$1(false) }),
    ...[layers[0], layers[1], Id, ...layers.slice(2)].map(m => E.provide(m.layer)), E.timeout('120 seconds'))
}

try {
  const cases = ['stock', 'reviewed', 'denied', 'explicit', 'unavailable', 'cancel']
  for (const name of selected.length ? selected : cases) {
    assert.ok(cases.includes(name), 'unknown T3 smoke case')
    console.log('Checking', name, 'through T3', version)
    await E.runPromise(scenario(name))
  }
} finally {
  rmSync(lab, { recursive: true, force: true })
}
