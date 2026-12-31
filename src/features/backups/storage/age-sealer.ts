import { spawn } from 'node:child_process'

const AGE_RECIPIENT = /^age1[a-z0-9]{58}$/
const AGE_HEADER = Buffer.from('age-encryption.org/v1\n')
const MAX_INPUT = 64 * 1024 * 1024
const MAX_OVERHEAD = 1024 * 1024
const DEADLINE_MS = 60_000

/** Binary age X25519 sealing for app archives up to 64 MiB, never a private identity. */
export function createAgeSealer(recipient: string): (payload: Buffer) => Promise<Buffer> {
  if (typeof recipient !== 'string' || !AGE_RECIPIENT.test(recipient)) {
    throw new Error('Invalid age recipient')
  }
  return async payload => {
    if (!Buffer.isBuffer(payload) || payload.length === 0 || payload.length > MAX_INPUT) {
      throw new Error('Invalid age payload size')
    }
    return new Promise<Buffer>((resolve, reject) => {
      let child: ReturnType<typeof spawn>
      try {
        child = spawn('age', ['-r', recipient], {
          shell: false,
          stdio: ['pipe', 'pipe', 'ignore'],
          env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C', NODE_ENV: 'production' },
        })
      } catch {
        reject(new Error('Age sealing failed'))
        return
      }
      let finished = false
      let timedOut = false
      let bytes = 0
      const chunks: Buffer[] = []
      const fail = () => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        try { child.kill('SIGKILL') } catch { /* already exited */ }
        reject(new Error(timedOut ? 'Age sealing failed: timeout' : 'Age sealing failed'))
      }
      const timer = setTimeout(() => { timedOut = true; fail() }, DEADLINE_MS)
      timer.unref()
      child.once('error', fail)
      child.stdin?.on('error', fail)
      child.stdout?.on('error', fail)
      child.stdout?.on('data', (chunk: Buffer) => {
        if (finished) return
        bytes += chunk.length
        if (bytes > payload.length + MAX_OVERHEAD) fail()
        else chunks.push(chunk)
      })
      child.once('close', (code, signal) => {
        if (finished) return
        if (code !== 0 || signal || bytes <= AGE_HEADER.length) {
          fail()
          return
        }
        const sealed = Buffer.concat(chunks, bytes)
        if (!sealed.subarray(0, AGE_HEADER.length).equals(AGE_HEADER)) {
          fail()
          return
        }
        finished = true
        clearTimeout(timer)
        resolve(sealed)
      })
      if (!child.stdin || !child.stdout) fail()
      else {
        try { child.stdin.end(payload) } catch { fail() }
      }
    })
  }
}
