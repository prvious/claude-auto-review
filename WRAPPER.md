# pclaude

Run Claude Code with automatic permission review in T3's built-in Claude provider or the native terminal. Keep your signed-in native Claude Code installation. The launcher is one executable and runs without Node.js, npm, Bun, a repository checkout or a separate plugin install.

## Install

Use the signed-in native Claude Code **2.1.358**. To install or update on macOS or Linux, run

```sh
curl -fsSL https://raw.githubusercontent.com/prvious/claude-auto-review/main/install.sh | sh
```

The [installer](install.sh) detects your OS and CPU, downloads the latest stable release and checks its SHA-256 checksum. On macOS it also verifies the signature. It replaces `~/.local/bin/pclaude` only after verification and prints the absolute path for T3. It needs no `sudo` and leaves your shell profile and Claude settings alone.

Both macOS builds have an **ad hoc signature**. They have no Apple Developer ID or notarization, so [Gatekeeper may warn or block the first launch](https://support.apple.com/en-us/102445). The checksum lets you compare the download with the release asset. It does not establish the publisher's identity.

### Manual installation

Download the archive for your machine and the matching `.sha256` file from [GitHub Releases](https://github.com/prvious/claude-auto-review/releases).

| System | Archive |
| --- | --- |
| macOS on Apple Silicon | `pclaude-darwin-arm64.tar.gz` |
| macOS on Intel | `pclaude-darwin-x64.tar.gz` |
| Linux on ARM64 | `pclaude-linux-arm64.tar.gz` |
| Linux on x86-64 | `pclaude-linux-x64.tar.gz` |

In the download directory, set `archive` to the filename from the table and run the following commands.

```sh
archive=pclaude-darwin-arm64.tar.gz
if [ "$(uname -s)" = Darwin ]; then
  shasum -a 256 -c "$archive.sha256"
else
  sha256sum -c "$archive.sha256"
fi &&
  mkdir -p "$HOME/.local/bin" &&
  tar -xzf "$archive" -C "$HOME/.local/bin" pclaude &&
  "$HOME/.local/bin/pclaude" --version
```

The version is Claude's. Set `PCLAUDE_CLAUDE` to the absolute path of the real Claude executable if it is missing from PATH. Keep the original `claude` command in place.

## Use it

- **T3 Code** — With T3 open, run `t3 policy show`. Both the installed policy and the running server must be unmanaged. In **Settings → Providers → Claude → Launch settings → Command**, enter the absolute path printed by `printf '%s/.local/bin/pclaude\n' "$HOME"`. Keep your config folder, model and sign-in. Choose **Approval required** and start a fresh provider session. The bridge needs T3's bundled `t3` command on PATH and Agent SDK **0.3.326**.
- **Terminal** — Run `pclaude` in a trusted workspace. The footer should say `approval reviewer active`. Use `/approval-history` to see the last 20 verdicts. Check the actual tool result to confirm execution.
- **Update or roll back** — Close running sessions and replace the one executable to update. To roll back, change T3's Command back to `claude`, start a fresh provider session and run `claude` in the terminal. No settings or global hooks are installed. A previously installed marketplace plugin keeps its original state.

## What gets reviewed

Only ordinary main-conversation Bash, Write, Edit and NotebookEdit asks in default mode are candidates. The launcher checks the native decision, origin, organization ceiling and current engine mode. It leaves explicit asks, questions, plan exits, native allows and denials, special safety prompts, sandbox overrides, subagents and MCP calls with Claude or the host. Existing hooks and plugins are trusted parts of Claude's permission chain. Managed environments should use their administrator's approved setup.

The [existing reviewer](README.md#how-it-decides) checks the workspace and bounds transcript, evidence, owner attribution, retries and time. A verified workspace edit can take the fast path without a model call. This checks location only. Other candidates use Claude's own `$.model.complete`, with Sonnet by default, using the same account and consuming its usage. There is no second Claude process for review. A clear prohibition, malicious instruction or Critical assessment is denied. Insufficient authorization, uncertainty, model failure and timeout leave the native prompt available. Approvals never save a permission rule.

The launcher uses a session-local `approval-reviewer@inline` plugin. In the tested release it shadowed `approval-reviewer@prvious-plugins` v0.2.0. The same wrapper also worked with the marketplace plugin disabled. No prior installation is needed. If you see duplicate reviewers after an upgrade, disable the marketplace copy before retrying. A custom reviewer model for the marketplace plugin may need to be set separately for `approval-reviewer@inline` via Claude's `pluginConfigs` options. The tested T3 override was a Claude `--settings` file in launch arguments.

## Compatibility and evidence

Tested on macOS arm64 with a Claude Team sign-in, Claude Code 2.1.358, T3 Code Nightly 0.1.19-nightly.20261229.6992 and its bundled Agent SDK 0.3.326. The Bun executable passed the native permission cases below with both Node and Bun removed from PATH. The extended SDK, usage and agent checks were made during the original launcher investigation.

| Surface | Observed live |
| --- | --- |
| Native T3 provider | The installed adapter passed Command as `pathToClaudeCodeExecutable`. In supervised mode, stock Claude raised one pending command request. With the wrapper, a reviewed Bash append wrote exactly one byte and T3 received zero approval requests. |
| Human fallback and denial | A rule ask and an unavailable reviewer each reached T3 once. Declining left no file. A prohibited change was denied without a prompt. Interrupting a turn stopped the pending action. Each session accepted a follow-up. |
| Sign-in, models and usage | The native version, auth and plugin probes matched. T3's non-persisting SDK probe returned account, commands, models, settings and rate-limit data. The terminal's `/usage` displayed Team limits and reset windows. SDK token counts measure per-model consumption. |
| Sessions and agents | The bundled SDK resumed a wrapped session and recalled its earlier result. T3 emitted native subagent updates and received a read-only Explore agent's answer. Haiku handled the main turn and Sonnet reviewed Bash. No custom provider or transcript store was used. |
| Terminal | Rex drove Claude's real TTY. Bash and Write ran once via PermissionRequest. An explicit Bash ask showed the native dialog and cancellation left no file. `/tasks`, `/resume`, `/usage` and `/approval-history` opened. The resume picker was opened without selecting a different conversation. |

The integration harness exercises the actual provider, SDK and Claude executable with a simulated developer declining pending requests. It does not render the desktop or browser UI. Visual placement of approvals, usage and subagent cards remains unverified. Managed policies, duplicate or malformed frames, and terminal concurrency have offline coverage. No managed account was used. NotebookEdit, Windows, other Claude or SDK versions and third-party permission hook combinations have not been verified live.

An early run of the original launcher forwarded an eligible ask to T3. The test declined it and no file was written. The full six-case suite later passed with the Bun executable. During repeat tests Claude occasionally skipped the command in the denial case. The harness now clearly distinguishes the requested file from the protected file. A skipped command still fails the test, even if no file was written.

## How the two paths work

The executable contains the launcher, stream relay, command hook and the plugin sources. Claude loads plugins from disk, so each reviewed session gets its own private directory under `/tmp`. T3's child exit or Claude's terminal SessionEnd hook removes the files on a normal exit. A forced kill may leave plugin files and empty slots there. The wrapper stores no conversation or approval text in these files.

- T3 owns the [SDK permission callback](https://code.claude.com/docs/en/agent-sdk/user-input). A classic PermissionRequest hook alone raced T3 and briefly exposed a prompt. The wrapper instead relays newline-delimited SDK frames. A private, plugin-tagged signal must precede a matching ask in the same session, with the same tool ID and input digest, within five seconds. It responds once or forwards the original request immediately. Unknown metadata stays with the host. This wire format is version-sensitive.
- The terminal stays attached directly to Claude. Its [PermissionRequest hook](https://code.claude.com/docs/en/hooks#permissionrequest) lacks a tool-use ID on this release. A short-lived process variable carries a session, prompt, input digest and call ID. A private temporary directory holds an empty, atomically claimed file per call. Overlap disables review. Normal call and session cleanup remove the files and directory. A forced kill can leave an inert empty slot.
- [Claude's managed mod rules](https://code.claude.com/docs/en/plugins/mods/admin) can leave a permission prompt standing even after a plugin records ALLOW. The wrapper reads `engine.mode` directly instead of relying on the skipped Plan attachment. It never enables bypass mode. The [native T3 provider](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-claude.md) keeps its normal authentication and usage paths.
- CLI commands, print mode, unsupported SDK invocations and unverified T3 policy states delegate to stock Claude. On unseen CLI versions the launcher grants nothing. Any independently installed plugin may still operate when stock Claude runs.

## Build and test from source

Use Bun 1.5.0 on the target machine. There are no package dependencies to install. The build uses [Bun's experimental ahead-of-time compiler](https://bun.com/docs/compiler/aot) with `bun compile --aot --trim`. It compiles the launcher to machine code for the host OS and CPU. Claude runs the embedded plugin in its own mod runtime. On an older development machine the build invokes `bun x bun@1.5.0`, which can download the compiler on first use without changing the global Bun installation.

```sh
bun run build
./dist/pclaude --version
bun test
claude plugin test .
bun run package
```

`dist/pclaude` is the file to copy. The repository's `./pclaude` is a convenience symlink. On macOS the build signs the binary ad hoc and verifies it with `codesign --verify --strict`. Xcode’s `strings` utility rejects the AOT binary's Mach-O segment names. The packaging command uses system `tar` and writes a single-file archive and a SHA-256 checksum in `dist/`. Build separately on each target platform. The four targets have offline coverage. Live Claude and T3 integration was tested on macOS arm64.

`bun test` rebuilds the executable and runs the offline suite. It checks the reviewer, framed protocol, signal forwarding and a copied executable in a pseudo-terminal with only a fake Claude on PATH. `claude plugin test .` runs the mod test that requires Claude's own runtime.

For the optional live provider test, open the pinned T3 Nightly build and run `bun run smoke:t3`. Set `T3_APP` to a different macOS app path or `PCLAUDE_TEST_BIN` to an installed launcher if needed. This consumes Claude usage and creates ordinary Claude transcripts. The harness uses disposable directories, no saved T3 threads and no provider changes. The denial case redirects a test append to a second, expressly prohibited disposable filename. The harness declines every approval it receives and checks actual files and follow-up turns.

## Publish a release

The [Release pclaude workflow](.github/workflows/release-pclaude.yml) uses the launcher version in [package.json](package.json). The Claude marketplace plugin has its own version. For the first release, after the workflow is on `main`, tag the merged commit.

```sh
git fetch origin main &&
  git tag pclaude-v0.1.0 FETCH_HEAD &&
  git push origin refs/tags/pclaude-v0.1.0
```

For subsequent releases, merge a version bump in `package.json` and use the matching tag. A tag like `pclaude-v0.2.0-rc.1` publishes a GitHub prerelease when the package version is `0.2.0-rc.1`.

GitHub Actions builds on native macOS and Linux runners for arm64 and x64. Each runner runs the offline suite, verifies the package and starts the extracted executable with a stand-in Claude. Publication requires all four builds and all four checksum files to pass. Only the publish job gets write access, using GitHub's built-in token. No Apple account, Claude credentials or additional repository secrets are needed.

To test without publishing, use **Actions → Release pclaude → Run workflow**. Pull requests that change the build or reviewer also run the checks. Only a matching tag push publishes a release.
