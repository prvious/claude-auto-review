import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const script = readFileSync(new URL('../install.sh', import.meta.url))
const dist = join(import.meta.dirname, '..', 'dist')
const archive = `pclaude-${process.platform}-${process.arch}.tar.gz`

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'pclaude home '))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const dir = join(home, '.local/bin')
  const binary = join(dir, 'pclaude')
  // Exercise the piped script with local downloads, including the exact URLs.
  writeFileSync(join(home, 'curl'), `#!/bin/sh
set -eu
while [ "$1" != -o ]; do shift; done
test "$3" = "https://github.com/prvious/claude-auto-review/releases/latest/download/$2"
cp "$HOME/$2" "$2"
`, { mode: 0o755 })
  const install = () => spawnSync('/bin/sh', [], {
    input: script, encoding: 'utf8', timeout: 15000,
    env: { HOME: home, PATH: home + ':' + process.env.PATH },
  })
  return { home, dir, binary, install }
}

test('curl installer verifies the native build on install and update', { timeout: 30000 }, t => {
  const { home, dir, binary, install } = fixture(t)
  const file = join(home, archive)
  execFileSync('tar', ['-czf', file, '-C', dist, 'pclaude'], { env: { ...process.env, COPYFILE_DISABLE: '1' } })
  const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
  writeFileSync(file + '.sha256', digest + '  ' + archive + '\n')
  const first = install()
  assert.equal(first.status, 0, first.stderr)
  assert.ok(readFileSync(binary).equals(readFileSync(join(dist, 'pclaude'))))
  assert.deepEqual(readdirSync(dir), ['pclaude'])
  writeFileSync(binary, 'old version')
  const update = install()
  assert.equal(update.status, 0, update.stderr)
  assert.ok(readFileSync(binary).equals(readFileSync(join(dist, 'pclaude'))))
})

test('failed downloads and bad checksums preserve the existing install and clean up temporary files', t => {
  const { home, dir, binary, install } = fixture(t)
  mkdirSync(dir, { recursive: true })
  writeFileSync(binary, 'previous')
  assert.notEqual(install().status, 0)
  writeFileSync(join(home, archive), 'corrupt')
  writeFileSync(join(home, archive + '.sha256'), '0'.repeat(64) + '  ' + archive + '\n')
  const result = install()
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /SHA-256 verification failed/)
  assert.equal(readFileSync(binary, 'utf8'), 'previous')
  assert.deepEqual(readdirSync(dir), ['pclaude'])
})

test('installer leaves a symlink-managed pclaude alone', t => {
  const { dir, binary, install } = fixture(t)
  mkdirSync(dir, { recursive: true })
  symlinkSync(join(dist, 'pclaude'), binary)
  assert.match(install().stderr, /Refusing to replace/)
})
