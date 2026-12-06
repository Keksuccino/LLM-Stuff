// A Node stand-in for the closures register.tsx builds over `$`: real processes, files and git.
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'

export function makeEngine({ pluginRoot, log = () => {} }) {
  const children = new Map()
  const store = new Map()
  let nextToken = 1
  return {
    run: (argv, init = {}) => new Promise((resolve, reject) => {
      const child = spawn(argv[0], argv.slice(1), { cwd: init.cwd, env: { ...process.env, ...init.env }, stdio: ['pipe', 'pipe', 'pipe'] })
      let out = ''
      let err = ''
      child.stdout.on('data', d => (out += d))
      child.stderr.on('data', d => (err += d))
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('timed out')) }, init.timeoutMs ?? 30000)
      child.on('error', e => { clearTimeout(timer); reject(e) })
      child.on('close', code => { clearTimeout(timer); resolve({ exitCode: code ?? 1, stdout: out, stderr: err, isStdoutTruncated: false, isStderrTruncated: false }) })
      child.stdin.end(init.stdin ?? '')
    }),
    open: async (argv, cwd, env) => {
      const child = spawn(argv[0], argv.slice(1), { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
      await new Promise((res, rej) => { child.once('spawn', res); child.once('error', rej) })
      const queue = []
      let waiter = null
      const push = piece => { if (waiter !== null) { const w = waiter; waiter = null; w(piece) } else queue.push(piece) }
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', text => push({ stream: 'stdout', text }))
      child.stderr.on('data', text => push({ stream: 'stderr', text }))
      child.on('close', (code, signal) => push({ exit: { code, signal } }))
      const token = nextToken++
      children.set(token, { child, next: () => (queue.length > 0 ? Promise.resolve(queue.shift()) : new Promise(r => (waiter = r))) })
      return { token, pid: child.pid }
    },
    read: token => children.get(token).next(),
    send: async (token, text) => { children.get(token).child.stdin.write(text) },
    signal: async (token, signal) => { log(`signal ${signal} -> group ${children.get(token).child.pid}`); process.kill(-children.get(token).child.pid, signal) },
    close: async token => { try { process.kill(-children.get(token).child.pid, 'SIGKILL') } catch {} },
    readFile: path => fs.readFile(path, 'utf8'),
    listDir: async path => Promise.all((await fs.readdir(path, { withFileTypes: true })).map(async d => {
      const stat = d.isFile() ? await fs.stat(`${path}/${d.name}`) : null
      return { name: d.name, kind: d.isDirectory() ? 'dir' : d.isFile() ? 'file' : 'other', size: stat?.size ?? 0, mtimeMs: stat?.mtimeMs ?? 0, isLink: d.isSymbolicLink() }
    })),
    exists: async path => fs.access(path).then(() => true, () => false),
    home: async () => process.env.HOME,
    root: async () => process.cwd(),
    sessionId: async () => 'harness',
    now: async () => Date.now(),
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    after: (ms, fn) => { const t = setTimeout(fn, ms); return { cancel: () => clearTimeout(t) } },
    every: (ms, fn) => { const t = setInterval(fn, ms); t.unref(); return { cancel: () => clearInterval(t) } },
    storeGet: async key => store.get(key),
    storeSet: async (key, value) => { store.set(key, value) },
    toast: text => log(`toast: ${text}`),
    copy: async () => ({ isCopied: true }),
    fillPrompt: async text => log(`prompt: ${text}`),
    openPane: async () => {},
    parkPane: async () => {},
    complete: async () => ({ isAnswered: false, reason: 'empty-reply', usage: {} }),
    pluginRoot,
  }
}
