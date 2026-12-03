// @ts-check
//
// Genesis commit-time secret scan. Runs as a git `pre-commit` hook (through the `pre-commit` shim in
// this folder, which `core.hooksPath` points git at) and looks at what the commit is about to ADD:
//   - a file that is a secrets store by nature (.env, private keys, credential files), and
//   - added lines that look like a credential (the same detector the push-time scan uses).
//
// Why at commit time as well as at push time: a secret committed locally sits in history until the
// push, and the push scan then has to refuse a history that already contains it. Stopping it here
// keeps it out of history to begin with.
//
// It is a speed bump for a person and a hard stop for an agent: the guard blocks `git commit
// --no-verify` and `core.hooksPath` changes run by the agent. A person can still skip it from their
// own terminal when they know better. Anything it cannot read counts as a refusal, never as a pass.
//
// Only added lines are judged, so removing a line that held a secret is always allowed.
import { spawnSync } from 'node:child_process'
import { scanForSecrets, sensitiveFiles } from '../guard/policy.js'

/** @param {string[]} args */
function git(args) {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  return r.status === 0 ? { ok: true, out: r.stdout } : { ok: false, out: '' }
}

/** The text of every line a patch adds (not the `+++` file headers). @param {string} patch */
function addedLines(patch) {
  return patch
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1))
    .join('\n')
}

function main() {
  // Staged additions, copies, modifications and renames. A deletion adds nothing to judge.
  const names = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])
  const patch = git(['diff', '--cached', '--no-color', '--no-ext-diff', '--unified=0', '--diff-filter=ACMR'])
  if (!names.ok || !patch.ok) {
    process.stderr.write('Genesis blocked this commit: git could not say what is staged, so it cannot be checked for secrets.\n')
    process.exit(1)
  }
  const findings = scanForSecrets(addedLines(patch.out))
  const files = sensitiveFiles([...new Set(names.out.split('\0').filter(Boolean))])
  if (!findings.length && !files.length) return

  const lines = ['Genesis blocked this commit: it would add secrets or sensitive files to the history.', '']
  if (findings.length) {
    lines.push('Detected secrets in what you are committing:')
    for (const f of findings) lines.push(`  • ${f.type} — ${f.sample}`)
    lines.push('')
  }
  if (files.length) {
    lines.push('Sensitive files staged:')
    for (const f of files) lines.push(`  • ${f}`)
    lines.push('')
  }
  lines.push(
    'Take the value out (read it from an environment variable or a secrets manager) and unstage the file',
    '(`git restore --staged <file>`), then commit again. If a real credential was already pasted anywhere,',
    'treat it as exposed and rotate it.',
  )
  process.stderr.write(lines.join('\n') + '\n')
  process.exit(1)
}

main()
