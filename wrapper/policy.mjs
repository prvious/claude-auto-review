import { spawnSync } from 'node:child_process'

// T3 keeps maxRuntimeMode on its side of canUseTool. Only run the bridge
// when both the installed policy and the running server are known to be clear.
// Never use SDK stdin or forward policy output (which may include admin data).
const clear = /^No managed policy on this machine\. Every setting belongs to the user\.\s+The running server \(pid \d+, started [^)]+\) runs without a policy, as installed\.$/
export function unmanaged() {
  try {
    const result = spawnSync('t3', ['policy', 'show'], {
      cwd: '/', stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8',
      timeout: 4_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
    })
    return result.status === 0 && clear.test(result.stdout.trim())
  } catch {
    return false
  }
}
