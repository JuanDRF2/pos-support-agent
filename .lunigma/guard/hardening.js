// @ts-check
//
// Lunigma Guard — hardening checks.
//
// Ported from the workspace guard (`.claude/hooks/guard/hardening.js`, itself ported in spirit from the fixes Genesis
// made after its 2026-10-03 security audit) so there is ONE engine. Pure functions used by policy.js and check.js:
// shell-aware parsing of `git push`, refusing to read credential files, flagging commands whose first word is a
// variable, and protecting the guard's own files by prefix. Like the rest of this guard it is best effort: it stops
// accidents and obvious bypasses, it is NOT a boundary against an agent with a shell. No dependencies beyond Node
// builtins, so it ships verbatim into generated projects next to policy.js.
//
// Differences from the workspace copy: GUARD_PREFIXES also lists Lunigma's own layout, and `pushSendsNothing` is new
// (a delete-only push sends no commits). Everything else is the same API and the same behaviour.
//
// What the guard SAYS (messages.js) is separate from what it DECIDES: the sentences are in the person's language and name the
// target, and no sentence changes a verdict.
import { msg, frag, short, snippet } from './messages.js'

/** Split a command into shell segments (on ; & | newline, outside quotes), plus `$(...)` / backtick bodies. */
export function splitSegments(cmd) {
  const text = String(cmd || '')
  /** @type {string[]} */
  const out = []
  let cur = ''
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      cur += ch
      if (ch === '\\' && quote === '"') cur += text[++i] ?? ''
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '\\') {
      cur += ch + (text[++i] ?? '')
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      cur += ch
      continue
    }
    // `2>&1`, `>&2` and `&>file` are redirects, not command separators.
    if (ch === '&' && (text[i - 1] === '>' || text[i + 1] === '>')) {
      cur += ch
      continue
    }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '\n') {
      if (cur.trim()) out.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) out.push(cur)
  const subs = []
  for (const m of text.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) subs.push(m[1] ?? m[2] ?? '')
  for (const s of subs) if (s.trim()) out.push(...splitSegments(s))
  return out
}

/** Split a segment into words and remove quotes, so `r""m` and `"git" "push"` read as `rm` and `git push`. */
export function tokenize(segment) {
  /** @type {string[]} */
  const tokens = []
  let cur = ''
  let quote = ''
  let started = false
  const s = String(segment || '')
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quote) {
      if (ch === quote) quote = ''
      else if (ch === '\\' && quote === '"' && i + 1 < s.length) cur += s[++i]
      else cur += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      started = true
      continue
    }
    if (ch === '\\' && i + 1 < s.length) {
      cur += s[++i]
      started = true
      continue
    }
    if (/\s/.test(ch)) {
      if (started || cur) tokens.push(cur)
      cur = ''
      started = false
      continue
    }
    cur += ch
    started = true
  }
  if (started || cur) tokens.push(cur)
  return tokens
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** What `resolveSegment` reports when wrappers are nested too deep to follow; a message is built from it where the command is known. */
const WRAPPER_DEPTH_WHY = 'wrappers nested more than eight deep'

/**
 * Programs that run another command given in their own arguments, and the options they accept before it. Reading these
 * options is what lets `sudo -n git push -f origin main` or `env -u X git commit --no-verify` be seen as the git command
 * they are: a wrapper's option (and its value) must be skipped, or the option's value is mistaken for the program.
 *   flags  short options with no value        vals  short options that take a value (`-u root`, or attached: `-uroot`)
 *   opt    short options whose value is only ever attached (`xargs -i{}`)
 *   long   long options with no value           longVal  long options that take a value (`--user root`, or `--user=root`)
 * An option that is not listed here is NOT guessed at: the segment is flagged as unreadable and the guard asks.
 * @type {Record<string, {flags?: string, vals?: string, opt?: string, long?: string[], longVal?: string[], numeric?: boolean, positional?: number}>}
 */
const WRAPPER_SPECS = {
  sudo: {
    flags: 'AbEeHKklnPSsVviB', vals: 'ugphCDRTUrtc',
    long: ['--preserve-env', '--login', '--shell', '--non-interactive', '--stdin', '--set-home', '--background', '--reset-timestamp', '--remove-timestamp', '--list', '--validate', '--edit', '--version', '--help', '--askpass', '--bell', '--preserve-groups'],
    longVal: ['--user', '--group', '--host', '--prompt', '--chdir', '--role', '--type', '--other-user', '--close-from', '--command-timeout', '--chroot'],
  },
  doas: { flags: 'nsL', vals: 'uC' },
  env: {
    flags: 'i0v', vals: 'uCSP',
    long: ['--ignore-environment', '--null', '--debug', '--help', '--version'],
    longVal: ['--unset', '--chdir', '--split-string', '--argv0', '--default-signal', '--ignore-signal', '--block-signal', '--list-signal-handling'],
  },
  nice: { vals: 'n', longVal: ['--adjustment'], numeric: true },
  ionice: { flags: 't', vals: 'cnpPu' },
  timeout: { flags: 'fpv', vals: 'sk', long: ['--foreground', '--preserve-status', '--verbose'], longVal: ['--signal', '--kill-after'], positional: 1 },
  time: { flags: 'plv', vals: 'fo', long: ['--portability', '--verbose'], longVal: ['--format', '--output'] },
  nohup: { long: ['--help', '--version'] },
  command: { flags: 'pvV' },
  builtin: {},
  exec: { flags: 'cl', vals: 'a' },
  stdbuf: { vals: 'ioe', longVal: ['--input', '--output', '--error'] },
  setsid: { flags: 'cfw', long: ['--ctty', '--fork', '--wait'] },
  caffeinate: { flags: 'dimsu', vals: 'tw' },
  watch: { flags: 'bceghpqtvx', vals: 'n', opt: 'd', long: ['--beep', '--color', '--errexit', '--exec', '--no-title', '--precise', '--chgexit', '--no-color'], longVal: ['--interval'] },
  xargs: {
    flags: '0rtpxo', vals: 'IJLnPsdEaR', opt: 'eil',
    long: ['--null', '--no-run-if-empty', '--verbose', '--interactive', '--open-tty', '--exit', '--help', '--version', '--show-limits', '--replace', '--max-lines', '--eof'],
    longVal: ['--arg-file', '--delimiter', '--max-args', '--max-procs', '--max-chars', '--process-slot-var'],
  },
}

/**
 * Read the options of one wrapper starting at `start`. Returns where its command begins, whether an option was not
 * understood, which short options were seen, and the values taken by the valued ones.
 * @param {string} name @param {string[]} tokens @param {number} start
 */
function readWrapperOptions(name, tokens, start) {
  const spec = WRAPPER_SPECS[name]
  let i = start
  let unsure = ''
  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {Record<string, string>} */
  const values = {}
  while (i < tokens.length && tokens[i].startsWith('-')) {
    const t = tokens[i]
    if (t === '--') {
      i++
      break
    }
    if (t === '-') {
      if (name === 'env') {
        i++ // `env -` is `env -i`
        continue
      }
      break
    }
    if (t.startsWith('--')) {
      const eq = t.indexOf('=')
      const long = eq >= 0 ? t.slice(0, eq) : t
      if (spec.longVal?.includes(long)) {
        if (eq >= 0) values[long] = t.slice(eq + 1)
        else values[long] = tokens[i + 1] ?? ''
        i += eq >= 0 ? 1 : 2
      } else if (spec.long?.includes(long) || eq >= 0) {
        i++
      } else {
        unsure ||= `${name} ${t}`
        i++
      }
      continue
    }
    if (spec.numeric && /^-\d+$/.test(t)) {
      i++
      continue
    }
    let consumed = 1
    for (let k = 1; k < t.length; k++) {
      const c = t[k]
      seen.add(c)
      if (spec.opt?.includes(c)) break
      if (spec.vals?.includes(c)) {
        if (k === t.length - 1) {
          values[c] = tokens[i + 1] ?? ''
          consumed = 2
        } else values[c] = t.slice(k + 1)
        break
      }
      if (spec.flags?.includes(c)) continue
      unsure ||= `${name} ${t}`
      break
    }
    i += consumed
  }
  return { i, unsure, seen, values }
}

/**
 * Peel a segment's leading assignments and wrapper commands, option values and all. `programAndArgs` is the short form of
 * this; `scripts` are command lines the wrappers hand to a shell (`sudo -s "..."`, `env -S "..."`, `su -c "..."`),
 * `unsure` says why the real command could not be told with confidence; `lastWrapper` is the last wrapper peeled
 * (`env` for a bare `env` or `sudo env`, which prints the environment), or '' when there was none.
 * @param {string[]} tokens
 * @returns {{ program: string, args: string[], scripts: string[], unsure: string, lastWrapper: string }}
 */
export function resolveSegment(tokens) {
  let i = 0
  let unsure = ''
  let lastWrapper = ''
  /** @type {string[]} */
  const scripts = []
  for (let depth = 0; ; depth++) {
    while (i < tokens.length && ASSIGNMENT.test(tokens[i])) i++
    const name = baseName(tokens[i] ?? '')
    if (!Object.hasOwn(WRAPPER_SPECS, name)) break
    if (depth >= 8) {
      unsure ||= WRAPPER_DEPTH_WHY
      break
    }
    const r = readWrapperOptions(name, tokens, i + 1)
    unsure ||= r.unsure
    i = r.i
    lastWrapper = name
    if (name === 'command' && (r.seen.has('v') || r.seen.has('V'))) return { program: '', args: [], scripts, unsure, lastWrapper: 'command' } // lookup only
    if (name === 'timeout') i += 1 // the duration
    if (name === 'sudo' && (r.seen.has('s') || r.seen.has('i')) && tokens[i] !== undefined) {
      scripts.push(tokens.slice(i).join(' ')) // `sudo -s cmd` hands the rest, joined by spaces, to a shell
    }
    if (name === 'env') {
      const split = r.values.S ?? r.values['--split-string']
      if (split) scripts.push(split)
    }
  }
  const program = tokens[i] ?? ''
  const args = tokens.slice(i + 1)
  if (baseName(program) === 'su') {
    const c = args.findIndex((a) => /^-[a-z]*c$/.test(a) || a === '--command')
    if (c >= 0 && args[c + 1] !== undefined) scripts.push(args[c + 1])
    for (const a of args) if (a.startsWith('--command=')) scripts.push(a.slice('--command='.length))
  }
  return { program, args, scripts, unsure, lastWrapper }
}

/** Drop leading `VAR=x` words and wrapper commands (with their options), returning the real program and its arguments. */
export function programAndArgs(tokens) {
  const { program, args } = resolveSegment(tokens)
  return { program, args }
}

/** Quote one word so that tokenizing it again gives the same word back. @param {string} word */
function quoteWord(word) {
  return word !== '' && !/[\s'"\\;&|<>()$`#!]/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`
}
/** @param {string[]} words */
function quoteJoin(words) {
  return words.map(quoteWord).join(' ')
}

const SHELL_NAMES = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'ash', 'fish'])
const SHELL_LONG_FLAGS = new Set(['--login', '--noprofile', '--norc', '--posix', '--restricted', '--verbose', '--version', '--help', '--noediting', '--debugger', '--no-rcs', '--no-globalrcs', '--pretty-print', '--dump-strings', '--dump-po-strings', '--rpm-requires'])
const SHELL_LONG_VALUE = new Set(['--rcfile', '--init-file'])

/**
 * What a shell is asked to run. `script` is the text after `-c`; `stdin` is true when the shell takes its script from
 * its input (`... | bash`, `bash -s`, `bash < f`, `bash <<< "..."`), which the guard cannot read; `unsure` is a reason when
 * the options could not be read. A shell given a script FILE is none of these: its content is not on the command line.
 * @param {string[]} args @param {string} shown the command as shown to the person in a message
 * @returns {{ script: string | null, stdin: boolean, unsure: string }}
 */
function readShellArgs(args, shown) {
  // Redirections are not arguments: `bash script.sh > out` has an operand, `bash <<< "x"` has none.
  const words = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (/^(\d*>>?|&>>?|\d*<<?<?)$/.test(a)) {
      i++
      continue
    }
    if (/^(\d*[<>]|&>)/.test(a)) continue
    words.push(a)
  }
  let cFlag = false
  let sFlag = false
  let unsure = ''
  let j = 0
  for (; j < words.length; j++) {
    const a = words[j]
    if (a === '--') {
      j++
      break
    }
    if (a.startsWith('--')) {
      if (SHELL_LONG_VALUE.has(a)) j++
      else if (!SHELL_LONG_FLAGS.has(a) && !SHELL_LONG_VALUE.has(a.split('=')[0])) unsure ||= msg('ask', 'unsure.shellopt', { option: a, cmd: shown })
      continue
    }
    if (a === '-') {
      sFlag = true // `bash -` reads its script from input
      j++
      break
    }
    if (!/^[-+][A-Za-z]/.test(a)) break
    for (let k = 1; k < a.length; k++) {
      const c = a[k]
      if (c === 'c' && a[0] === '-') cFlag = true
      else if (c === 's' && a[0] === '-') sFlag = true
      else if (c === 'o' || c === 'O') {
        if (k === a.length - 1) j++
        break
      } else if (!/[A-Za-z]/.test(c)) {
        unsure ||= msg('ask', 'unsure.shellopt', { option: a, cmd: shown })
        break
      }
    }
  }
  if (cFlag) {
    if (words[j] === undefined) return { script: null, stdin: false, unsure: unsure || msg('ask', 'unsure.shellc', { cmd: shown }) }
    return { script: words[j], stdin: false, unsure }
  }
  return { script: null, stdin: sFlag || words[j] === undefined, unsure }
}

/**
 * The command lines this one hands to something that runs them: `bash -c "..."`, `eval ...`, `sudo -s ...`, `su -c ...`,
 * `env -S ...`, `find -exec ...`, and, through `xargs` / `sudo` / `env` / `nohup`..., a shell or `eval` behind them.
 * `unsure` is why the guard could not be certain what runs (a shell that reads its script from input, an option it does not
 * know, a quote that never closes, nesting deeper than it follows): the caller asks rather than allows.
 * @param {string} text
 * @param {number} [depth]
 * @returns {{ scripts: string[], unsure: string }}
 */
export function nestedScripts(text, depth = 0) {
  /** @type {string[]} */
  const scripts = []
  let unsure = ''
  const raw = String(text || '')
  if (hasUnclosedQuote(raw)) unsure = msg('ask', 'unsure.quote', { cmd: short(raw) })
  for (const segment of splitSegments(raw)) {
    const tokens = tokenize(segment)
    const { program, args, scripts: fromWrappers, unsure: why } = resolveSegment(tokens)
    unsure ||= why ? (why === WRAPPER_DEPTH_WHY ? msg('ask', 'unsure.wrappers', { cmd: snippet(raw, segment) }) : msg('ask', 'unsure.option', { option: why, cmd: snippet(raw, segment) })) : ''
    /** @type {string[]} */
    const found = [...fromWrappers]
    const prog = baseName(program)
    if (prog === 'eval') {
      // The standard shell-profile lines (`eval "$(brew shellenv)"`) are known tools with fixed arguments: not unseen code.
      if (args.length && !KNOWN_TOOL_SETUP.test(args.join(' '))) found.push(args.join(' '))
    } else if (SHELL_NAMES.has(prog)) {
      const r = readShellArgs(args, snippet(raw, segment))
      if (r.script !== null) found.push(r.script)
      if (r.stdin) unsure ||= msg('ask', 'unsure.stdin', { cmd: snippet(raw, segment) })
      unsure ||= r.unsure
    } else if (prog === 'find') {
      for (let i = 0; i < args.length; i++) {
        if (!['-exec', '-execdir', '-ok', '-okdir'].includes(args[i])) continue
        const end = args.findIndex((a, k) => k > i && (a === ';' || a === '+'))
        found.push(quoteJoin(args.slice(i + 1, end < 0 ? undefined : end)))
      }
    }
    for (const script of found) {
      if (!script.trim()) continue
      if (depth >= 5) {
        unsure ||= msg('ask', 'unsure.deep', { cmd: short(raw) })
        continue
      }
      scripts.push(script)
      const inner = nestedScripts(script, depth + 1)
      scripts.push(...inner.scripts)
      unsure ||= inner.unsure
    }
  }
  return { scripts, unsure }
}

/**
 * Does a quote (' or ") stay open to the end? Comments (a `#` that starts a word) and `\x` escapes are honoured. A command
 * like this is one the shell itself would not run as written, so the guard cannot say what it does.
 * @param {string} text
 */
export function hasUnclosedQuote(text) {
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === '\\' && quote === '"') i++
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '#' && (i === 0 || /[\s;&|(]/.test(text[i - 1]))) {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (ch === "'" || ch === '"') quote = ch
  }
  return quote !== ''
}

const baseName = (/** @type {string} */ p) => String(p).split('/').pop() || ''

// --- git ----------------------------------------------------------------------------------------

const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--super-prefix'])
const PUSH_OPTS_WITH_VALUE = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec'])

/** The git subcommand and its arguments, skipping global options (`-C dir`, `-c k=v`, `--no-pager`). @param {string[]} args */
function gitSub(args) {
  let i = 0
  let dir = ''
  while (i < args.length && args[i].startsWith('-')) {
    if (args[i] === '-C' && args[i + 1]) dir = args[i + 1]
    i += GIT_OPTS_WITH_VALUE.has(args[i]) ? 2 : 1
  }
  return { sub: args[i] ?? '', rest: args.slice(i + 1), dir }
}

/**
 * Parse every `git push` in a command, whatever sits between `git` and `push`
 * (`git -C dir push`, `git -c k=v push`, `git "push"`, `FOO=1 git push`).
 * `dir` is the repository the push runs in: the `-C` directory, else the target of a `cd` earlier in the command.
 * @returns {null | {force:boolean, forceFlag:boolean, mirror:boolean, deleteFlag:boolean, all:boolean, tags:boolean, remote:string, refspecs:string[], dir:string}}
 */
export function parsePush(cmd) {
  let found = null
  let cdTarget = ''
  for (const segment of splitSegments(cmd)) {
    const { program, args } = programAndArgs(tokenize(segment))
    if (program === 'cd') cdTarget = args[0] ?? ''
    if (baseName(program) !== 'git') continue
    const { sub, rest, dir } = gitSub(args)
    if (sub !== 'push') continue
    const push = { dir: dir || cdTarget, force: false, forceFlag: false, mirror: false, deleteFlag: false, all: false, tags: false, remote: '', refspecs: /** @type {string[]} */ ([]) }
    const positional = []
    for (let j = 0; j < rest.length; j++) {
      const a = rest[j]
      if (/^(\d*>>?|&>>?|\d*<)$/.test(a)) {
        j++ // a bare redirect operator (`> file`): its target is not an argument either
        continue
      }
      if (/^(\d*[<>]|&>)/.test(a)) continue // a redirect such as 2>&1 or >/dev/null is not an argument
      if (PUSH_OPTS_WITH_VALUE.has(a)) {
        j++
        continue
      }
      if (a === '--') continue
      if (a.startsWith('--')) {
        if (a === '--force' || a.startsWith('--force-with-lease') || a === '--force-if-includes') push.forceFlag = true
        else if (a === '--mirror') push.mirror = true
        else if (a === '--delete') push.deleteFlag = true
        else if (a === '--all' || a === '--branches') push.all = true
        else if (a === '--tags') push.tags = true
        continue
      }
      if (a.startsWith('-') && a.length > 1) {
        if (/^-[a-zA-Z]*f[a-zA-Z]*$/.test(a)) push.forceFlag = true
        if (/^-[a-zA-Z]*d[a-zA-Z]*$/.test(a)) push.deleteFlag = true
        continue
      }
      positional.push(a)
    }
    push.remote = positional[0] ?? ''
    push.refspecs = positional.slice(1)
    push.force = push.forceFlag || push.refspecs.some((r) => r.startsWith('+'))
    if (!found) found = push
    else {
      found.dir ||= push.dir
      found.force ||= push.force
      found.forceFlag ||= push.forceFlag
      found.mirror ||= push.mirror
      found.deleteFlag ||= push.deleteFlag
      found.all ||= push.all
      found.tags ||= push.tags
      found.refspecs.push(...push.refspecs)
    }
  }
  return found
}

const PROTECTED_BRANCH = /^(?:refs\/heads\/)?(main|master)$/

/** The branch a refspec writes to: `+a:b` -> b, `:b` -> b, `b` -> b. */
function refspecTarget(r) {
  const s = r.replace(/^\+/, '')
  const parts = s.split(':')
  return parts.length > 1 ? parts[1] : parts[0]
}

/**
 * Verdict for a parsed push: block (never allowed), ask (a person must confirm) or null.
 * @param {ReturnType<typeof parsePush>} push
 * `code` says which rule fired, so callers never have to read the (translated) sentence.
 * @returns {{action:'block', reason:string, code?:string} | {action:'ask', reason:string, context:string, code?:string} | null}
 */
export function pushVerdict(push) {
  if (!push) return null
  const cmd = pushCommand(push)
  if (push.mirror) return { action: 'block', reason: msg('block', 'push.mirror', { remote: push.remote ? `\`${push.remote}\`` : frag('push.toDefault'), cmd }), code: 'mirror' }
  const targets = push.refspecs.map(refspecTarget)
  const toProtected = targets.some((t) => PROTECTED_BRANCH.test(t))
  const deletes = push.deleteFlag || push.refspecs.some((r) => r.startsWith(':'))
  const on = push.remote ? frag('push.on', { remote: push.remote }) : ''
  const to = push.remote ? frag('push.to', { remote: push.remote }) : frag('push.toDefault')
  if (deletes && toProtected) return { action: 'block', reason: msg('block', 'push.delete.main', { remote: on }), code: 'delete-main' }
  if (toProtected && push.force) return { action: 'block', reason: msg('block', 'push.force.main.verdict', { remote: to }), code: 'force-main' }
  const what = push.refspecs.length ? frag('push.what', { what: push.refspecs.join(' ') }) : ''
  if (deletes) return askWith(msg('ask', 'push.delete.remote', { remote: on, what }), frag('askContext'), 'delete')
  if (push.force) return askWith(msg('ask', 'push.force', { remote: to, what }), frag('askContext'), 'force')
  return null
}

/** A `git push` as a line a person can recognise, rebuilt from what was parsed. @param {NonNullable<ReturnType<typeof parsePush>>} push */
function pushCommand(push) {
  return short(['git push', push.mirror ? '--mirror' : '', push.forceFlag ? '--force' : '', push.deleteFlag ? '--delete' : '', push.remote, ...push.refspecs].filter(Boolean).join(' '))
}

// --- commit hooks -------------------------------------------------------------------------------

/** `git commit` options whose value is the next word (or the rest of a short bundle, `-mfoo`). */
const COMMIT_LONG_WITH_VALUE = new Set([
  '--message', '--file', '--author', '--date', '--template', '--reuse-message', '--reedit-message',
  '--fixup', '--squash', '--cleanup', '--pathspec-from-file', '--trailer',
])
/** Short options that must be followed by a value. */
const COMMIT_SHORT_WITH_VALUE = new Set(['m', 'F', 'C', 'c', 't'])
/** Short options whose value, if any, is attached (`-S<keyid>`, `-u<mode>`): nothing after them is a flag. */
const COMMIT_SHORT_OPTIONAL_VALUE = new Set(['S', 'u'])
const MERGE_LONG_WITH_VALUE = new Set(['--message', '--file', '--strategy', '--strategy-option', '--into-name', '--cleanup'])

const HOOK_SKIP_KEY = 'hook.skip'
const HOOKS_PATH_KEY_MSG = 'hook.path'

/** Does `--no-verify`, or any unique abbreviation of it that git accepts, spell this word? @param {string} word */
function isNoVerify(word) {
  return word.startsWith('--no-v') && '--no-verify'.startsWith(word)
}

/**
 * Is the commit skipping its hooks? Reads the arguments the way git does: a word that is the VALUE of
 * `-m` / `--message` / ... is a message, not a flag, so `git commit -m "--no-verify"` and `-m "-n"` are fine.
 * `-n` means no-verify on `commit` only (on `merge` it means no diffstat). @param {string[]} rest @param {boolean} isCommit
 */
function skipsHooks(rest, isCommit) {
  const longWithValue = isCommit ? COMMIT_LONG_WITH_VALUE : MERGE_LONG_WITH_VALUE
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]
    if (word === '--') break
    if (word.startsWith('--')) {
      if (isNoVerify(word)) return true
      if (!word.includes('=') && longWithValue.has(word)) i++
      continue
    }
    if (isCommit && /^-[A-Za-z]+$/.test(word)) {
      for (let j = 1; j < word.length; j++) {
        const ch = word[j]
        if (ch === 'n') return true
        if (COMMIT_SHORT_OPTIONAL_VALUE.has(ch)) break
        if (COMMIT_SHORT_WITH_VALUE.has(ch)) {
          if (j === word.length - 1) i++ // the value is the next word
          break
        }
      }
    }
  }
  return false
}

const GIT_CONFIG_READ_FLAGS = new Set(['--get', '--get-all', '--get-regexp', '--get-urlmatch', '--list', '-l', '--show-origin', '--show-scope', '--name-only'])
const GIT_CONFIG_WRITE_FLAGS = new Set(['--unset', '--unset-all', '--replace-all', '--add', '--edit', '-e', '--rename-section', '--remove-section'])
const HOOKS_PATH_KEY = /^core\.hookspath$/i

/**
 * Is a command taking the commit hooks out of play: a commit that skips them, or a change of
 * `core.hooksPath` (a `-c` / `--config-env` for one command, or `git config` for good)? Reading the
 * setting is fine. Returns the reason, or null. This is a speed bump for an agent, not a lock: a direct
 * edit of `.git/config` is not covered, and the push-time secret scan is still the backstop.
 * @param {string} cmd @returns {string | null}
 */
export function hookBypassReason(cmd) {
  for (const segment of splitSegments(cmd)) {
    const { program, args } = programAndArgs(tokenize(segment))
    if (baseName(program) !== 'git') continue
    let i = 0
    while (i < args.length && args[i].startsWith('-')) {
      const opt = args[i]
      let config = ''
      if (opt === '-c' || opt === '--config-env') config = args[i + 1] ?? ''
      else if (opt.startsWith('--config-env=')) config = opt.slice('--config-env='.length)
      if (HOOKS_PATH_KEY.test(config.split('=')[0])) return msg('block', HOOKS_PATH_KEY_MSG, { cmd: snippet(cmd, segment) })
      i += GIT_OPTS_WITH_VALUE.has(opt) || opt === '--config-env' ? 2 : 1
    }
    const sub = args[i] ?? ''
    const rest = args.slice(i + 1)
    if (sub === 'commit' || sub === 'merge') {
      if (skipsHooks(rest, sub === 'commit')) return msg('block', HOOK_SKIP_KEY, { cmd: snippet(cmd, segment) })
    } else if (sub === 'config') {
      if (rest.some((w) => GIT_CONFIG_READ_FLAGS.has(w))) continue
      const operands = rest.filter((w) => !w.startsWith('-'))
      const touchesHooksPath = operands.some((w) => HOOKS_PATH_KEY.test(w))
      // `git config core.hooksPath` with nothing after the key only reads it.
      if (touchesHooksPath && (operands.length >= 2 || rest.some((w) => GIT_CONFIG_WRITE_FLAGS.has(w)))) return msg('block', HOOKS_PATH_KEY_MSG, { cmd: snippet(cmd, segment) })
    }
  }
  return null
}

/**
 * What a push would send, as git arguments: every commit reachable from the pushed tips and not yet on any
 * remote. With no remote at all this is the whole history, so an unknown range can no longer fail open.
 * @param {NonNullable<ReturnType<typeof parsePush>>} push
 * @returns {string[]} the tips plus `--not --remotes`
 */
export function pushRevisionArgs(push) {
  const tips = []
  if (push.all) tips.push('--branches')
  if (push.tags) tips.push('--tags')
  for (const r of push.deleteFlag ? [] : push.refspecs) {
    const src = r.replace(/^\+/, '').split(':')[0]
    if (src) tips.push(src)
  }
  if (tips.length === 0) tips.push('HEAD')
  return [...tips, '--not', '--remotes']
}

/**
 * True when the push only deletes refs (`--delete b`, `:b`): no commit is sent, so there is nothing to scan for secrets.
 * `--all`, `--tags` and `--mirror` always send something, and so does any refspec that has a source.
 * (Genesis addition: the workspace copy scans `HEAD --not --remotes` for these.)
 * @param {NonNullable<ReturnType<typeof parsePush>>} push
 */
export function pushSendsNothing(push) {
  if (push.all || push.tags || push.mirror) return false
  if (push.deleteFlag) return push.refspecs.length > 0
  return push.refspecs.length > 0 && push.refspecs.every((r) => r.startsWith(':'))
}

// --- reading credential files -----------------------------------------------------------------

const SENSITIVE_NAMES = [
  '.env', '.env.local', '.env.development', '.env.production', '.env.staging', '.env.test',
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'credentials', 'credentials.json',
  '.npmrc', '.pypirc', '.netrc', '.git-credentials', 'signing-key.blob', 'seal.key',
]
const SENSITIVE_EXT = /\.(pem|p12|pfx|jks|keystore)$/i
const SAFE_SUFFIX = /\.(example|sample|template|dist)$/i

/** @param {string} token */
function isSensitiveToken(token) {
  const base = baseName(token)
  if (!base) return false
  if (SAFE_SUFFIX.test(base)) return false
  if (SENSITIVE_EXT.test(base)) return true
  if (/(^|\/)\.ssh\//.test(token) && !/\.pub$/.test(base) && !/^(known_hosts|config)$/.test(base)) return true
  if (SENSITIVE_NAMES.includes(base)) return true
  // A glob only counts when it starts with a literal character, as `.e*` or `id_*` do. A bare `*` never
  // matches dotfiles in a shell, and flagging it would block every `grep ... */references/*`.
  if (/[*?[]/.test(base) && /^[A-Za-z0-9._-]{2,}/.test(base)) {
    const re = new RegExp(`^${base.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`)
    return SENSITIVE_NAMES.some((n) => re.test(n))
  }
  return false
}

const READERS = new Set([
  'cat', 'head', 'tail', 'less', 'more', 'bat', 'nl', 'tac', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'awk', 'sed',
  'cut', 'sort', 'uniq', 'xxd', 'od', 'hexdump', 'strings', 'base64', 'openssl', 'cp', 'tar', 'zip', 'scp',
  'rsync', 'source', '.', 'diff', 'comm', 'paste', 'wc', 'file', 'jq', 'yq',
])

/** Programs whose first plain argument is a pattern or script, not a file. */
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'awk', 'sed'])

/**
 * True when a command would read a file that holds credentials (.env, private keys, ~/.ssh, the Keychain).
 * Globs and quoting tricks are expanded (`cat .e*`, `cat ".en""v"`); a path built any other way is not caught.
 * @param {string} cmd
 */
export function readsSecretFile(cmd) {
  for (const segment of splitSegments(cmd)) {
    const { program, args } = programAndArgs(tokenize(segment))
    const prog = baseName(program)
    if (prog === 'security' && /\b(find-generic-password|find-internet-password)\b/.test(segment) && args.some((a) => /^-[a-zA-Z]*w/.test(a))) return true
    if (prog === 'security' && args.includes('dump-keychain')) return true
    let operands = args
    if (prog === 'git') {
      const { sub, rest } = gitSub(args)
      if (!['show', 'cat-file', 'blame', 'diff', 'grep', 'log'].includes(sub)) continue
      operands = rest.flatMap((a) => (a.includes(':') ? [a, a.split(':').pop() ?? a] : [a]))
    } else if (!READERS.has(prog)) {
      continue
    }
    let plain = operands.filter((a) => !a.startsWith('-'))
    if (PATTERN_FIRST.has(prog)) plain = plain.slice(1)
    if (plain.some(isSensitiveToken)) return true
  }
  return false
}

/**
 * Inline interpreter source (`python -c`, a heredoc into python/node) that names a credential file as a
 * quoted path. Prose that merely mentions ".env" is not flagged. @param {string} cmd
 */
export function inlineSourceTouchesSecret(cmd) {
  const text = String(cmd || '')
  if (!/\b(python3?|node|deno|ruby|perl|php)\b[^\n|&;]*(\s-[ce]\s|<<)/i.test(text)) return false
  return (
    /['"][^'"\s]*\.env(\.(local|development|production|staging|test))?['"]/.test(text) ||
    /['"][^'"\s]*\bid_(rsa|dsa|ecdsa|ed25519)['"]/.test(text) ||
    /signing-key\.blob|seal\.key|['"][^'"\s]*\/\.ssh\/(?!known_hosts|config)[^'"\s]+['"]/.test(text)
  )
}

// --- commands that hide what they run, or delete in bulk ---------------------------------------------

/**
 * The setup lines that tools tell you to put in a shell profile, and that agents run all the time:
 * `eval "$(brew shellenv)"`. Only these exact forms are skipped (the whole argument is one substitution of a known
 * tool with fixed arguments); `;`, `|`, `>`, another substitution or any other tool still asks.
 */
const KNOWN_TOOL_SETUP = new RegExp(
  // Bare name, or the standard Homebrew folders only: a script called `brew` in another folder is not Homebrew.
  '^"?\\$\\(\\s*(?:(?:/opt/homebrew/bin|/usr/local/bin|/home/linuxbrew/\\.linuxbrew/bin)/)?(?:' +
    [
      'brew shellenv',
      'pyenv init(?: --path| -)?',
      'rbenv init -',
      'nodenv init -',
      'ssh-agent -s',
      'direnv hook (?:bash|zsh)',
      'fnm env(?: --[a-z-]+)*',
    ].join('|') +
    ')\\s*\\)"?$',
)

/**
 * Reason to ask when the real command is hidden behind a variable or substitution
 * (`$CMD x`, `"$(which rm)" -rf`, `eval "$X"`, `bash -c "$X"`), or when `find` deletes in bulk.
 * @param {string} cmd
 * @returns {string|null}
 */
export function hiddenOrBulkReason(cmd) {
  for (const segment of splitSegments(cmd)) {
    const { program, args } = programAndArgs(tokenize(segment))
    if (!program) continue
    if (/^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/.test(program) || program.startsWith('$(') || program.startsWith('`')) {
      return msg('ask', 'var.command', { cmd: snippet(cmd, segment) })
    }
    const prog = baseName(program)
    if (prog === 'eval') {
      if (KNOWN_TOOL_SETUP.test(args.join(' '))) continue
      return msg('ask', 'hidden.eval', { cmd: snippet(cmd, segment) })
    }
    if (['bash', 'sh', 'zsh'].includes(prog)) {
      const c = args.indexOf('-c')
      if (c >= 0 && /^\$/.test(args[c + 1] ?? '')) return msg('ask', 'hidden.shellc', { cmd: snippet(cmd, segment) })
    }
    if (prog === 'find') {
      if (args.includes('-delete')) return msg('ask', 'find.delete', { cmd: snippet(cmd, segment) })
      const e = args.findIndex((a) => a === '-exec' || a === '-execdir' || a === '-ok')
      if (e >= 0 && ['rm', 'rmdir', 'unlink', 'shred'].includes(baseName(args[e + 1] ?? ''))) return msg('ask', 'hidden.findrm', { cmd: snippet(cmd, segment) })
    }
  }
  return null
}

// --- commands that used to pass without a question ------------------------------------------------------------------

/**
 * Programs that hand the rest of their line to another program, with the options they take before it: `npx -y vercel --prod`,
 * `pnpm dlx vercel`, `npm exec -- npm publish`. Peeled so the real program is judged, like the wrappers in WRAPPER_SPECS.
 * @param {string} program @param {string[]} args @returns {{ program: string, args: string[] }}
 */
function peelLaunchers(program, args) {
  let prog = baseName(program)
  let rest = args
  for (let depth = 0; depth < 4; depth++) {
    const runner = prog === 'npx' || prog === 'bunx' || prog === 'pnpx'
    const sub = rest[0] ?? ''
    const exec = ['npm', 'pnpm', 'yarn', 'bun'].includes(prog) && ['exec', 'dlx', 'x'].includes(sub)
    if (!runner && !exec) break
    let i = exec ? 1 : 0
    for (; i < rest.length; i++) {
      const a = rest[i]
      if (a === '--') {
        i++
        break
      }
      if (!a.startsWith('-')) break
      if (['-p', '--package', '-c', '--call', '--workspace', '-w', '--cache', '--userconfig', '--registry'].includes(a)) i++
    }
    if (rest[i] === undefined) return { program: '', args: [] }
    prog = baseName(rest[i])
    rest = rest.slice(i + 1)
  }
  return { program: prog, args: rest }
}

/** npm-family options that take a value in the next word, so the value is not mistaken for a subcommand. */
const PACKAGE_MANAGER_VALUE_OPTIONS = new Set(['--registry', '--prefix', '--workspace', '-w', '--userconfig', '--globalconfig', '--cache', '--loglevel', '--otp', '--tag', '--access', '-C', '--dir', '--filter', '-F', '--cwd', '--config'])
/** npm-family subcommands that are not `publish`: a word `publish` after one of them is an argument, not the command. */
const PACKAGE_MANAGER_OTHER_SUBCOMMANDS = new Set([
  'run', 'run-script', 'install', 'i', 'add', 'ci', 'test', 't', 'start', 'view', 'info', 'search', 'config', 'help', 'ls', 'list', 'pack', 'init', 'update', 'up', 'outdated', 'audit',
  'link', 'uninstall', 'remove', 'rm', 'cache', 'prune', 'dedupe', 'rebuild', 'version', 'whoami', 'login', 'logout', 'doctor', 'explain', 'why', 'create', 'store', 'workspaces', 'bin', 'root',
])

/**
 * `npm publish` and its relatives (`pnpm publish`, `yarn publish`, `yarn npm publish`, `bun publish`). Returns the tool as typed, or null.
 * A rehearsal (`--dry-run`, and nothing that turns it off) publishes nothing and passes; every other publish asks.
 * @param {string} prog @param {string[]} args
 * @returns {string | null}
 */
/**
 * `npm install <package>` and relatives (`npm i`, `npm add`, `pnpm add`, `yarn add`, `bun add`): adding a NEW package.
 * `npm ci` and a bare `npm install` only reproduce what package-lock.json already says, so they are not asked about.
 * Returns the tool and the first package named, or null.
 */
function newPackageInstall(prog, args) {
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(prog)) return null
  /** @type {string[]} */
  const positional = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') {
      positional.push(...args.slice(i + 1))
      break
    }
    if (a.startsWith('-')) {
      if (PACKAGE_MANAGER_VALUE_OPTIONS.has(a)) i++
      continue
    }
    positional.push(a)
  }
  const sub = positional[0]
  if (!['install', 'i', 'add'].includes(sub ?? '')) return null
  const named = positional.slice(1)
  if (named.length === 0) return null
  return { tool: prog, pkg: named[0] }
}

/**
 * `supabase db push` and `supabase db reset --linked` act on the REMOTE (linked) project unless told otherwise.
 * `--local` and `--dry-run` are safe and are not asked about. Returns the subcommand as typed, or null.
 */
function supabaseRemoteWrite(prog, args) {
  if (prog !== 'supabase') return null
  const positional = args.filter((a) => !a.startsWith('-'))
  if (positional[0] !== 'db') return null
  const sub = positional[1]
  if (sub !== 'push' && sub !== 'reset') return null
  if (args.some((a) => a === '--local' || a === '--dry-run' || /^--dry-run=true$/.test(a))) return null
  if (sub === 'reset' && !args.includes('--linked') && !args.some((a) => a === '--db-url' || a.startsWith('--db-url='))) return null
  return `db ${sub}`
}

function publishTool(prog, args) {
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(prog)) return null
  /** @type {string[]} */
  const positional = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') {
      positional.push(...args.slice(i + 1))
      break
    }
    if (a.startsWith('-')) {
      if (PACKAGE_MANAGER_VALUE_OPTIONS.has(a)) i++
      continue
    }
    positional.push(a)
  }
  // `yarn npm publish`: yarn's own `npm` namespace.
  const viaYarnNpm = prog === 'yarn' && positional[0] === 'npm'
  const sub = viaYarnNpm ? positional[1] : positional[0]
  const publishes = sub === 'publish' || (sub !== undefined && !PACKAGE_MANAGER_OTHER_SUBCOMMANDS.has(sub) && !(viaYarnNpm && sub !== 'publish') && positional.includes('publish'))
  if (!publishes) return null
  const dryRuns = args.filter((a) => /^--(?:no-)?dry-run(?:=|$)/.test(a))
  if (dryRuns.length > 0 && dryRuns.every((a) => a === '--dry-run' || a === '--dry-run=true')) return null
  return viaYarnNpm ? 'yarn npm' : prog
}

/** Options of the Vercel CLI that take a value in the next word. */
const VERCEL_VALUE_OPTIONS = new Set(['--scope', '-S', '--token', '-t', '--cwd', '-A', '--local-config', '--target', '-e', '--env', '-b', '--build-env', '-m', '--meta', '--regions', '--name', '-n', '--org', '--project'])

/**
 * A Vercel deploy to production: `vercel --prod`, `vercel deploy --prod`, `vercel ./dir --prod`, `--target production`.
 * Other subcommands (`env`, `logs`, `ls`, `build --prod`...) are not a deploy and pass.
 * @param {string[]} args
 */
function vercelProdDeploy(args) {
  let prod = false
  /** @type {string[]} */
  const positional = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--prod' || a === '--prod=true' || a === '--production') prod = true
    else if (a === '--target' && /^production$/i.test(args[i + 1] ?? '')) prod = true
    else if (/^--target=production$/i.test(a)) prod = true
    if (a.startsWith('-')) {
      if (VERCEL_VALUE_OPTIONS.has(a)) i++
      continue
    }
    positional.push(a)
  }
  if (!prod) return false
  const first = positional[0]
  return first === undefined || first === 'deploy' || first === 'dev' || /[/\\]|^[.~]/.test(first)
}

/**
 * Is `chmod` opening permissions to everybody, recursively? `-R` with a mode that lets the world write (777, 666, o+w, a+w,
 * a=rwx, ugo+rwx, o=u...) asks, whatever the folder; `-R` with ANY mode over the filesystem root, the home folder or `..` asks too.
 * `+w` with no "who" is left alone: it is limited by the umask, so it opens nothing to others by default.
 * @param {string[]} args @returns {{ kind: 'world' | 'root', mode: string, target: string } | null}
 */
function chmodRisk(args) {
  let recursive = false
  /** @type {string[]} */
  const positional = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') {
      positional.push(...args.slice(i + 1))
      break
    }
    if (a === '--recursive' || /^-[A-Za-z]*R[A-Za-z]*$/.test(a)) {
      recursive = true
      continue
    }
    if (/^-[A-Za-z]+$/.test(a) || a.startsWith('--')) continue
    positional.push(a)
  }
  if (!recursive || positional.length === 0) return null
  const mode = positional[0]
  const operands = positional.slice(1)
  let worldWritable = false
  if (/^[0-7]{3,4}$/.test(mode)) {
    worldWritable = (Number(mode[mode.length - 1]) & 2) !== 0
  } else {
    for (const clause of mode.split(',')) {
      const m = /^([ugoa]*)([-+=])([rwxXstugo]*)$/.exec(clause)
      if (!m || m[2] === '-') continue
      const reachesOthers = m[1].includes('o') || m[1].includes('a')
      if (reachesOthers && /[wugo]/.test(m[3])) worldWritable = true
    }
  }
  const ROOTISH = /^(?:\/|\/\*|~|~\/|~\/\*|\$HOME|\$\{HOME\}|\$HOME\/|\$HOME\/\*|\.\.|\.\.\/|\.\.\/\.\.)$/
  const rootish = operands.find((o) => ROOTISH.test(o))
  if (rootish !== undefined) return { kind: 'root', mode, target: rootish }
  if (worldWritable) return { kind: 'world', mode, target: operands.length === 1 ? operands[0] : operands.join(' ') }
  return null
}

/** Words in a variable name that mark it as a secret. */
const SECRET_VARIABLE = /(?:KEY|TOKEN|SECRET|PASS(?:WORD|WD)?|CREDENTIAL|AUTH|PRIVATE|COOKIE|SESSION)/i

/** A segment's words without its redirections (`> file`, `2>&1`, `< in`): `env > dump.txt` is still `env`. @param {string[]} tokens */
function withoutRedirects(tokens) {
  /** @type {string[]} */
  const out = []
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (/^(\d*>>?|&>>?|\d*<<?<?)$/.test(t)) {
      i++ // the operator and its target
      continue
    }
    if (/^(\d*[<>]|&>)/.test(t)) continue
    out.push(t)
  }
  return out
}

/**
 * Is a dump of the environment immediately filtered down to a few ordinary names (`env | grep PATH`, `env | grep -i proxy`)?
 * That shows those lines only, not the secrets around them, so it passes. Anything else does not: `grep -v`, a pattern that
 * could match everything (`.`, a regex), a name that says "secret" (`env | grep -i key`), or no filter at all.
 * @param {string} cmd the whole command @param {string} segment the dump, as it appears in `cmd`
 */
function dumpIsFilteredToPlainNames(cmd, segment) {
  const at = cmd.indexOf(segment.trim())
  if (at < 0) return false
  const after = cmd.slice(at + segment.trim().length)
  const m = /^\s*\|\s*(?:grep|egrep|rg)\s+((?:-[iEwF]+\s+)*)(["']?)([A-Za-z0-9_|-]{2,60})\2\s*(?:$|[;&)\n]|2>\s*\/dev\/null)/.exec(after)
  if (!m) return false
  const names = m[3].split('|')
  return names.every((n) => /[A-Za-z]/.test(n) && !SECRET_VARIABLE.test(n))
}

/** @param {string} cmd @param {string} segment */
const shownAt = (cmd, segment) => snippet(cmd, segment)

/**
 * Commands that used to pass with no question although they do something a person would want to decide, or show secrets:
 * publishing a package, deploying to production, opening permissions to everybody, killing process 1 (or every process), and
 * printing the whole environment (where secrets live) into the conversation. Read through the same unwrapping as every other
 * check (`sudo`, `env`, `nice`..., `npx`, `bash -c`): the caller runs this on the command and on every script it hands to a shell.
 * Returns the question for the person, or null.
 * @param {string} cmd
 * @returns {string | null}
 */
export function silentGapReason(cmd) {
  for (const segment of splitSegments(cmd)) {
    // `(npm publish)`, `{ npm publish; }`, `if x; then npm publish; fi`, `! npm publish`: the command is what follows the
    // grouping or keyword, and a closing `)` / `}` is not part of its last word.
    const tokens = withoutRedirects(tokenize(segment.replace(/^[\s({!]+/, '')))
    while (tokens.length > 0 && /^(?:then|do|else|elif|if|while|until|time|\{|\(|!)$/.test(tokens[0])) tokens.shift()
    if (tokens.length > 0) tokens[tokens.length - 1] = tokens[tokens.length - 1].replace(/[)}]+$/, '')
    const resolved = resolveSegment(tokens)
    const shown = shownAt(cmd, segment)

    // A bare `env` (also `sudo env`, `env -i`, `env -u X`) prints every variable.
    if (resolved.program === '' && resolved.lastWrapper === 'env' && resolved.scripts.length === 0 && !tokens.some((t) => t === '--help' || t === '--version')) {
      if (dumpIsFilteredToPlainNames(cmd, segment)) continue
      return msg('ask', 'env.dump', { cmd: shown })
    }
    const launched = peelLaunchers(resolved.program, resolved.args)
    const prog = launched.program
    const args = launched.args

    const tool = publishTool(prog, args)
    if (tool) return msg('ask', 'publish', { tool, cmd: shown })

    const sb = supabaseRemoteWrite(prog, args)
    if (sb) return msg('ask', 'supabase.remote', { sub: sb, cmd: shown })

    const added = newPackageInstall(prog, args)
    if (added) return msg('ask', 'pkg.new', { tool: added.tool, pkg: added.pkg, cmd: shown })

    if ((prog === 'vercel' || prog === 'vc') && vercelProdDeploy(args)) return msg('ask', 'vercel.prod', { cmd: shown })

    if (prog === 'chmod') {
      const risk = chmodRisk(args)
      if (risk?.kind === 'world') return msg('ask', 'chmod.world', { target: risk.target === '.' || risk.target === './' ? frag('chmod.cwd') : `\`${risk.target}\``, mode: risk.mode, cmd: shown })
      if (risk?.kind === 'root') return msg('ask', 'chmod.root', { target: `\`${risk.target}\``, cmd: shown })
    }

    if (prog === 'kill') {
      let i = 0
      if (args[0] === '-l' || args[0] === '-L') continue
      if ((args[0] === '-s' || args[0] === '-n') && args.length > 1) i = 2
      else if (/^-(?:\d+|[A-Za-z][A-Za-z0-9]*)$/.test(args[0] ?? '')) i = 1
      if (args[i] === '--') i++
      const hit = args.slice(i).find((o) => /^-?[01]$/.test(o))
      if (hit !== undefined) {
        const target = hit === '1' ? frag('kill.one') : hit === '0' || hit === '-0' ? frag('kill.zero') : frag('kill.group')
        return msg('ask', 'kill.all', { target, cmd: shown })
      }
    }

    // `printenv` with no names prints everything; with names, only a name that says "secret" is asked about.
    if (prog === 'printenv') {
      const names = args.filter((a) => !a.startsWith('-'))
      if (names.length === 0) {
        if (dumpIsFilteredToPlainNames(cmd, segment)) continue
        return msg('ask', 'env.dump', { cmd: shown })
      }
      const secret = names.filter((n) => SECRET_VARIABLE.test(n))
      if (secret.length > 0) return msg('ask', 'env.secret', { names: secret.map((n) => `\`${n}\``).join(', '), cmd: shown })
    }
    // The same dump by other names: bare `export` / `export -p`, `declare -x` / `declare -p`, `typeset -x`, a bare `set`.
    if ((prog === 'export' && args.every((a) => a === '-p')) || ((prog === 'declare' || prog === 'typeset') && args.length > 0 && args.every((a) => /^-[xp]+$/.test(a))) || (prog === 'set' && args.length === 0)) {
      return msg('ask', 'env.dump', { cmd: shown })
    }
  }
  return null
}

// --- the guard's own files ------------------------------------------------------------------------

/**
 * What enforces the rules: the guard folder, the loop-contract gate and its test, the settings that wire the hooks
 * (project and global, `settings.json` and `settings.local.json`) and the MCP wiring. Other files in
 * `.claude/hooks/` (for example a session greeting) stay editable on purpose: they report, they do not enforce.
 * Both layouts are listed: the workspace's (`.claude/hooks/...`) and this base's own (`.lunigma/...`). There is no separate
 * gate hook in lunigma-base: this prefix list is the only layer.
 */
export const GUARD_PREFIXES = [
  '.claude/hooks/guard',
  '.claude/hooks/check-loop-contract',
  '.claude/hooks/test-loop-contract',
  '.claude/settings',
  '.mcp.json',
  '.lunigma/guard',
  '.lunigma/hooks',
  '.lunigma/seals',
]

/** @param {string} text */
export function mentionsGuardPath(text) {
  // Up then down so look-alike letters that a Mac disk treats as the same name (the long s) are folded too.
  const t = String(text || '').replace(/\\/g, '/').toUpperCase().toLowerCase()
  if (GUARD_PREFIXES.some((p) => t.includes(p))) return true
  // The hooks folder itself (`rm -rf .claude/hooks`, `mv .claude/hooks/ x`)
  // The guard's own folder as a whole (`rm -rf .lunigma`, `mv .lunigma /tmp`): without it the hooks inside would vanish too.
  return /\.claude\/hooks\/?(?=[\s"')]|$)/.test(t) || /\.lunigma\/?(?=[\s"')]|$)/.test(t)
}

/** Commands that change what is on disk, beyond plain redirects: permissions, links, VCS rewrites, patches. */
export const EXTRA_MUTATION_SIGNAL = /\b(chmod|chown|chflags|ln|dd|install|rsync|patch|ed|ex|truncate|shred)\b|\bgit\s+(checkout|restore|reset|stash|clean|apply|am|cherry-pick|revert|rebase|merge|pull)\b|\b(perl|ruby)\b[^|&;\n]*\s-[a-z]*i\b/i

/**
 * Inline interpreter source (`-c`, `-e`, heredoc) can write anywhere, so when the command names a guard
 * path or runs from inside one, it is treated as a tamper attempt. Running a script FILE
 * (`node .claude/hooks/guard/test-policy.mjs`) is fine.
 * @param {string} rawCommand @param {string} cwd
 */
export function inlineInterpreterTouchesGuard(rawCommand, cwd) {
  const text = String(rawCommand || '')
  const inline = /\b(python3?|node|deno|ruby|perl|php)\b[^\n|&;]*(\s-[ce]\s|<<)/i.test(text) || (/\bawk\b/i.test(text) && /(>|system\()/.test(text))
  if (!inline) return false
  return mentionsGuardPath(text) || mentionsGuardPath(cwd)
}

// ── MCP tools ────────────────────────────────────────────────────────────────────────────────────────────────────────
//
// The guard used to judge Bash only, so an MCP tool (Supabase, Vercel, GitHub, Stripe...) reached production without the
// guard seeing the call. Verified against Claude Code 2.1.335: a PreToolUse hook matched on `^mcp__.*` fires for
// `mcp__<server>__<tool>`, `tool_input` is the tool's own arguments, and an exit 2 blocks the call even with
// --dangerously-skip-permissions. (An `ask` in a non-interactive `-p` run is refused, since nobody can answer it.)
//
// All there is to go on is the tool's NAME (and, for SQL, the query), so the rule is lopsided on purpose:
//   - an irreversible verb (delete, drop, destroy...) or irreversible SQL is BLOCKED;
//   - a name made only of read verbs passes, unless it reads secrets (env, keys, tokens), which asks;
//   - everything else, including a verb nobody has heard of, ASKS. A heuristic that guesses "safe" for the unknown is the
//     one that fails quietly.
// Best effort, like the rest of this guard: it is friction against an agent's accident, not a boundary.

const MCP_IRREVERSIBLE = new Set(['delete', 'destroy', 'drop', 'purge', 'wipe', 'truncate', 'terminate'])
const MCP_READS = new Set(['get', 'list', 'search', 'read', 'find', 'fetch', 'describe', 'show', 'view', 'check', 'count', 'aggregate', 'lookup', 'filter', 'download', 'whoami', 'status', 'explain', 'query'])
const MCP_WRITES = new Set([
  'create', 'update', 'edit', 'set', 'add', 'write', 'put', 'patch', 'post', 'push', 'merge', 'deploy', 'publish', 'send', 'buy', 'purchase',
  'upload', 'move', 'rename', 'restore', 'rollback', 'promote', 'approve', 'sign', 'share', 'invite', 'grant', 'revoke', 'remove', 'trash',
  'cancel', 'stop', 'kill', 'start', 'run', 'invoke', 'execute', 'enable', 'disable', 'pause', 'resume', 'rotate', 'import', 'fork', 'request',
  'apply', 'activate', 'reply', 'forward', 'label', 'unlabel', 'mark', 'respond', 'transition', 'close', 'reopen', 'accept', 'reject', 'assign',
  'upsert', 'transfer', 'reset', 'retry', 'replace', 'register', 'link', 'unlink', 'attach', 'detach', 'issue', 'invalidate', 'stage', 'submit',
  'record', 'test', 'generate', 'authenticate', 'complete',
])
/** Words that make a READ tool one that returns secrets: asked about rather than waved through. */
const MCP_SECRETISH = new Set(['env', 'envs', 'secret', 'secrets', 'token', 'tokens', 'key', 'keys', 'credential', 'credentials', 'password', 'passwords'])
/** @param {string} reason @param {string} context @param {string} [code] @returns {{ action: 'ask', reason: string, context: string, code?: string }} */
const askWith = (reason, context, code) => ({ action: 'ask', reason, context, ...(code ? { code } : {}) })
/** An MCP question: the context tells the agent to explain the call to the person. @param {string} reason */
const ask = (reason) => askWith(reason, frag('mcp.context'))
/** The argument names a SQL-carrying tool receives its statement in. */
const MCP_SQL_KEYS = ['query', 'sql', 'statement']
/** The design server of the tool this guard came from (`.mcp.json`); kept as-is, harmless when absent. */
const LUNIGMA_DESIGN_SERVER = 'claude-design'
/** The Chrome extension's server. Only its look-only tools, and navigation to a local dev host, are waved through. */
const BROWSER_SERVER = 'claude-in-chrome'
/** Browser tools that only look at, or open and close, tabs: they run no page code, type nothing and click nothing. */
const BROWSER_LOOK_ONLY = new Set([
  'tabs_context_mcp', 'tabs_create_mcp', 'tabs_close_mcp',
  'read_page', 'get_page_text', 'find', 'resize_window', 'list_connected_browsers',
])
/** localhost, 127.0.0.1 or [::1], optional port, then "/" or the end: `localhost.evil.com` and `localhost@evil.com` do not match. */
const LOCAL_URL = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i

/** @param {string} toolName @returns {{ server: string, tool: string } | null} */
function parseMcpName(toolName) {
  if (!toolName.startsWith('mcp__')) return null
  const rest = toolName.slice(5)
  const i = rest.indexOf('__')
  if (i <= 0 || i + 2 >= rest.length) return null
  return { server: rest.slice(0, i), tool: rest.slice(i + 2) }
}

/** The words of a tool name: `notion-delete-pages`, `delete_thing` and `deleteThing` all give `delete`. @param {string} tool */
function toolWords(tool) {
  return tool
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

/** SQL with comments and quoted text blanked, so a keyword in a string or hidden by `/**\/` is judged as the database will. @param {string} sql */
function sqlForJudging(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
}

const DESTRUCTIVE_SQL = /\b(drop\s+(table|database|schema|column|policy|view|role|user)|truncate|disable\s+row\s+level\s+security)\b/i
const WRITE_SQL_STATEMENT =
  /\b(insert\s+into|update\s+[\w."`]+\s+set|delete\s+from|alter\s+(table|policy|role|database|schema)|create\s+(table|database|schema|index|policy|role|function|trigger|extension|view)|merge\s+into|upsert|grant\b|revoke\b|comment\s+on|vacuum|reindex)/i

/**
 * @param {string} sql
 * @returns {'block' | 'ask' | 'allow'}
 */
function sqlVerdict(sql) {
  const clean = sqlForJudging(sql)
  if (DESTRUCTIVE_SQL.test(clean)) return 'block'
  // A DELETE with no WHERE empties the table: irreversible the same way a TRUNCATE is.
  if (clean.split(';').some((stmt) => /\bdelete\s+from\b/i.test(stmt) && !/\bwhere\b/i.test(stmt))) return 'block'
  return WRITE_SQL_STATEMENT.test(clean) ? 'ask' : 'allow'
}

/** @param {unknown} input @returns {string | null} the statement, when the call carries one as text */
function sqlOf(input) {
  if (!input || typeof input !== 'object') return null
  for (const [k, v] of Object.entries(input)) {
    if (MCP_SQL_KEYS.includes(k.toLowerCase()) && typeof v === 'string') return v
  }
  return null
}

/**
 * The guard's verdict on an MCP tool call.
 * @param {string} toolName `mcp__<server>__<tool>`
 * @param {unknown} toolInput the tool's arguments, as the hook receives them
 * @returns {{ action: 'allow', reason: string } | { action: 'ask', reason: string, context: string } | { action: 'block', reason: string }}
 */
export function mcpVerdict(toolName, toolInput) {
  const parsed = parseMcpName(toolName)
  if (!parsed) {
    return ask(msg('ask', 'mcp.unreadable', { tool: toolName }))
  }
  const words = toolWords(parsed.tool)
  const irreversible = words.find((w) => MCP_IRREVERSIBLE.has(w))
  if (irreversible) {
    return { action: 'block', reason: msg('block', 'mcp.irreversible', { tool: toolName, verb: irreversible }) }
  }

  // SQL is judged by what it does, whichever tool carries it.
  const carriesSql = words.includes('sql') || (words.includes('query') && (words.includes('database') || words.includes('db')))
  if (carriesSql) {
    const sql = sqlOf(toolInput)
    if (sql === null) return ask(msg('ask', 'mcp.sql.unreadable', { tool: toolName }))
    const verdict = sqlVerdict(sql)
    if (verdict === 'block') {
      return { action: 'block', reason: msg('block', 'mcp.sql.irreversible', { tool: toolName }) }
    }
    if (verdict === 'ask') return ask(msg('ask', 'mcp.sql.write', { tool: toolName }))
    return { action: 'allow', reason: 'a read-only SQL statement' }
  }

  // The original tool's design server (legacy, kept).
  if (parsed.server === LUNIGMA_DESIGN_SERVER) return { action: 'allow', reason: "legacy design server" }

  // The Chrome extension: look-only tools and navigation to a local dev host pass. Everything else of this server
  // (javascript_tool, computer, form_input, file_upload, upload_image, read_network_requests, a remote URL) falls
  // through to the verbs below and asks. The guard sees the tool's name, not the active tab, so it cannot allow
  // javascript_tool "only on localhost".
  if (parsed.server === BROWSER_SERVER) {
    // Reads, by name, but shows request headers: cookies and bearer tokens. Asks, as a secret-reading tool does.
    if (parsed.tool === 'read_network_requests') return ask(msg('ask', 'mcp.browser.network', { tool: toolName }))
    if (BROWSER_LOOK_ONLY.has(parsed.tool)) return { action: 'allow', reason: 'a browser tool that only looks at tabs' }
    if (parsed.tool === 'navigate') {
      const url = toolInput && typeof toolInput === 'object' ? /** @type {{ url?: unknown }} */ (toolInput).url : undefined
      if (typeof url === 'string' && (url === 'back' || url === 'forward' || LOCAL_URL.test(url.trim()))) {
        return { action: 'allow', reason: 'navigating to a local development host' }
      }
    }
  }

  const writes = words.some((w) => MCP_WRITES.has(w))
  const reads = words.some((w) => MCP_READS.has(w))
  if (reads && !writes) {
    if (words.some((w) => MCP_SECRETISH.has(w))) {
      return ask(msg('ask', 'mcp.secrets', { tool: toolName }))
    }
    return { action: 'allow', reason: 'a read-only MCP tool' }
  }
  return ask(msg('ask', 'mcp.generic', { tool: toolName }))
}
