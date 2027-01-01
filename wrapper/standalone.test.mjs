import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('a single copied binary serves Claude and its command hooks without any runtime on PATH', async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "user's pclaude ")))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const binary = join(cwd, 'pclaude')
  copyFileSync(new URL('../dist/pclaude', import.meta.url), binary)
  const env = { PATH: cwd }
  // Only shell builtins are available. Also catch Bun reading a project's
  // settings before finding Claude or executing the standalone hook.
  writeFileSync(join(cwd, '.env'), 'PCLAUDE_CLAUDE=/missing\n')
  writeFileSync(join(cwd, 'bunfig.toml'), 'preload = ["./missing.ts"]\n')
  writeFileSync(join(cwd, 'claude'), `#!/bin/sh
set -eu
if [ "$1" = --version ]; then printf 'stock version'; exit; fi
test -t 0 && test -t 1 || exit 2
printf '%s\\n' "$1" "$PCLAUDE_RUNTIME" > launch.txt
`, { mode: 0o755 })
  const version = spawnSync(binary, ['--version'], { cwd, env, encoding: 'utf8' })
  assert.equal(version.status, 0, version.stderr)
  assert.equal(version.stdout, 'stock version')

  const tty = Bun.spawn([binary], { cwd, env, terminal: { data() {} }, timeout: 5000 })
  try {
    assert.equal(await tty.exited, 0)
  } finally {
    tty.terminal.close()
  }
  const [flag, runtime] = readFileSync(join(cwd, 'launch.txt'), 'utf8').split('\n')
  assert.match(runtime, /^\/tmp\/pclaude\.[A-Za-z0-9]{12}$/)
  t.after(() => rmSync(runtime, { recursive: true, force: true }))
  assert.equal(statSync(runtime).mode & 0o777, 0o700)
  const plugin = join(realpathSync(runtime), 'terminal')
  assert.equal(flag, '--plugin-dir=' + plugin)
  for (const file of ['.claude-plugin/plugin.json', 'hooks/policy.ts', 'hooks/register.ts',
    'hooks/reviewer.ts', 'hooks/workspace.ts', 'wrapper/launcher.ts', 'wrapper/terminal.ts']) {
    assert.ok(readFileSync(join(plugin, file)).equals(readFileSync(new URL('../' + file, import.meta.url))), file)
  }
  const { hooks, modules } = JSON.parse(readFileSync(join(plugin, 'hooks/hooks.json')))
  assert.deepEqual(modules, ['../wrapper/terminal.ts'])
  const command = hooks.SessionEnd[0].hooks[0].command
  assert.equal(hooks.PermissionRequest[0].hooks[0].command, command)
  // Claude writes its own tsconfig and editor declarations after loading.
  const types = join(plugin, '.claude-plugin', 'types')
  mkdirSync(join(types, 'claude-code'), { recursive: true })
  writeFileSync(join(types, 'claude-code', 'index.d.ts'), '')
  writeFileSync(join(types, 'tsconfig.json'), '{}')
  writeFileSync(join(plugin, 'tsconfig.json'), '{}')
  for (const reason of ['clear', 'resume', 'prompt_input_exit']) {
    const result = spawnSync('/bin/sh', ['-c', command], {
      cwd, env: { ...env, PCLAUDE_RUNTIME: runtime }, encoding: 'utf8', timeout: 3000,
      input: JSON.stringify({ hook_event_name: 'SessionEnd', reason }),
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, '')
    assert.equal(existsSync(runtime), reason !== 'prompt_input_exit')
  }
})
