import WebSocket from 'ws'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { DesktopAccount } from '../officialApi/desktopAccount'
import { buildDesktopAppGatewayHeaders } from '../officialApi/appClient'
import { serviceApiUrl } from '../app/AppRuntime'
import { getUserDataPath } from '../../utils/userDataPath'
import type { RemoteCommand, RemoteDevice, RemoteStatus } from '../../../shared/remoteControl'
import type { RemoteWorkbench } from './RemoteWorkbench'
import type { Input } from './RemoteFiles'

type Job = { id: string; expires: number; peer: string; label: string; input: Input }
type Preferences = { id: string; enabled: boolean; peers: RemoteDevice[] }

export class RemoteHost {
  private account?: DesktopAccount
  private owner?: string
  private prefs?: Preferences
  private online = false
  private controller?: AbortController
  private socket?: WebSocket
  private watched = false
  private changeTimer?: NodeJS.Timeout
  private pending: RemoteDevice[] = []
  private denied = new Map<string, number>()
  private readonly label = hostname().slice(0, 80)

  constructor(
    private readonly workbench: Pick<RemoteWorkbench, 'files' | 'handle'>,
    private readonly notify: () => void
  ) {}

  changed() {
    if (!this.watched || this.changeTimer) return
    this.changeTimer = setTimeout(() => {
      this.changeTimer = undefined
      if (this.watched && this.socket?.readyState === WebSocket.OPEN)
        this.socket.send(JSON.stringify({ event: 'change' }))
    }, 150)
  }

  private announce() {
    if (!this.prefs || this.socket?.readyState !== WebSocket.OPEN) return
    const { id, peers } = this.prefs
    for (const [peer, until] of this.denied) if (until <= Date.now()) this.denied.delete(peer)
    this.socket.send(JSON.stringify({
      event: 'hello', id, disabled: !this.prefs.enabled, label: this.label, peers: peers.map(p => p.peer),
      denied: [...this.denied.keys()].slice(-64)
    }))
  }

  private path() {
    const dir = join(getUserDataPath(), 'domestic-account')
    mkdirSync(dir, { recursive: true })
    return join(dir, 'remote-' + this.owner + '.json')
  }

  private persist() {
    const path = this.path()
    const tmp = path + '.' + randomUUID()
    writeFileSync(tmp, JSON.stringify(this.prefs), { mode: 0o600 })
    renameSync(tmp, path)
  }

  bind(account: DesktopAccount) {
    const snapshot = account.getSnapshot()
    if (snapshot.status !== 'signed_in') {
      this.stop()
      return
    }
    if (this.owner === snapshot.userNo && this.account === account) return
    this.stop()
    this.owner = snapshot.userNo
    this.account = account
    try {
      const data = JSON.parse(readFileSync(this.path(), 'utf8')) as Preferences
      if (
        typeof data.enabled === 'boolean' &&
        Array.isArray(data.peers) &&
        /^[a-f\d-]{36}$/.test(data.id) &&
        data.peers.every((p) => /^[\w-]{43}$/.test(p.peer))
      )
        this.prefs = data
    } catch {
      /* A browser never has access without a readable local grant. */
    }
    this.prefs ??= { id: randomUUID(), enabled: false, peers: [] }
    account.getSessionSignal().addEventListener('abort', () => this.stop(), { once: true })
    if (this.prefs.enabled) this.start()
  }

  stop() {
    this.controller?.abort()
    this.controller = undefined
    this.online = false
    this.watched = false
    this.socket = undefined
    clearTimeout(this.changeTimer)
    this.changeTimer = undefined
    this.owner = undefined
    this.account = undefined
    this.prefs = undefined
    this.pending = []
    this.denied.clear()
    this.workbench.files.expire(true)
  }

  command(input: RemoteCommand): RemoteStatus {
    const prefs = this.prefs
    this.pending = this.pending.filter((p) => Date.now() - p.at < 120_000)
    if (prefs && input.action !== 'status') {
      if (input.action === 'enable') prefs.enabled = true
      else if (input.action === 'disable') {
        prefs.enabled = false
        prefs.peers = []
        this.pending = []
        this.workbench.files.expire(true)
      } else if ('peer' in input) {
        const request = this.pending.find((p) => p.peer === input.peer)
        if (input.action === 'allow' && request && prefs.peers.length < 32)
          prefs.peers.push(request)
        if (input.action === 'revoke')
          prefs.peers = prefs.peers.filter((p) => p.peer !== input.peer)
        if (input.action === 'deny' || input.action === 'revoke')
          this.denied.set(input.peer, Date.now() + 60_000)
        this.pending = this.pending.filter((p) => p.peer !== input.peer)
      }
      this.persist()
      this.announce()
      if (!prefs.enabled) {
        this.controller?.abort()
        this.controller = undefined
        this.online = false
        this.watched = false
      } else if (!this.controller) this.start()
    }
    return {
      label: this.label,
      enabled: !!prefs?.enabled,
      online: this.online,
      peers: prefs?.peers ?? [],
      pending: this.pending
    }
  }

  private start() {
    const account = this.account,
      prefs = this.prefs
    if (!account || !prefs) return
    this.controller = new AbortController()
    const signal = AbortSignal.any([this.controller.signal, account.getSessionSignal()])
    const url = serviceApiUrl('domestic', '/api/auth/desktop/remote')
    const scope = account.managedCallScope()
    const previous = new Map<string, { revision: string; text: Map<string, string> }>()
    const handle = async (socket: WebSocket, job: Job) => {
      const connected = () => !signal.aborted && socket.readyState === WebSocket.OPEN && socket === this.socket
      const valid = () => connected() && prefs.peers.some(p => p.peer === job.peer)
      let result: object = { error: 'unpaired' }
      try {
        if (!connected() || !Number.isSafeInteger(job.expires) || Date.now() >= job.expires) return
        if (job.input.op === 'pair') {
          if ((this.denied.get(job.peer) ?? 0) > Date.now()) result = { error: '电脑已拒绝连接' }
          else {
            this.pending = this.pending.filter((p) => Date.now() - p.at < 120_000)
            if (
              !valid() &&
              !this.pending.some((p) => p.peer === job.peer) &&
              this.pending.length < 8
            ) {
              this.pending.push({ peer: job.peer, label: job.label, at: Date.now() })
              this.notify()
            }
            result = { ok: true }
          }
        } else if (valid()) {
          if (job.input.op === 'snapshot' && job.label) {
            const device = prefs.peers.find((p) => p.peer === job.peer)
            if (
              device &&
              (device.label !== job.label || Date.now() - (device.lastUsedAt ?? 0) >= 60_000)
            ) {
              device.lastUsedAt = Date.now()
              device.label = job.label
              this.persist()
            }
          }
          const value = await this.workbench.handle(account, job.peer, job.input, valid)
          result = value
          // Send only appended text when the browser still has the exact previous revision.
          if (valid() && job.input.op === 'snapshot' && !job.input.before && 'revision' in value &&
              value.revision && 'active' in value && value.active) {
            const base = previous.get(job.peer)
            const text = new Map<string, string>()
            const active = value.active.map(run => {
              if (typeof run.text !== 'string') return run
              text.set(run.id, run.text)
              const prefix = base?.text.get(run.id)
              if (!base || !prefix || base.revision !== job.input.revision || !run.text.startsWith(prefix)) return run
              return { ...run, text: run.text.slice(prefix.length), appendTo: base.revision }
            })
            if (previous.size >= 32) previous.clear()
            previous.set(job.peer, { revision: value.revision, text })
            result = { ...value, active }
          }
          if (!valid()) result = { error: 'unpaired' }
          else if (['configure', 'createPartner', 'send', 'answer', 'decide', 'stop'].includes(String(job.input.op))) this.changed()
        }
        if (!connected()) return
        if ('bytes' in result && Buffer.isBuffer(result.bytes)) {
          const meta = Buffer.from(JSON.stringify({ id: job.id, result: {} }))
          const size = Buffer.alloc(4)
          size.writeUInt32BE(meta.length)
          socket.send(Buffer.concat([size, meta, result.bytes]))
          return
        }
        if (Buffer.byteLength(JSON.stringify(result)) > 950 * 1024)
          result = { error: '消息过长，请在电脑上查看' }
      } catch {
        result = { error: '操作未完成，请刷新后重试' }
      }
      if (connected()) socket.send(JSON.stringify({ id: job.id, result }))
    }

    const connect = async () => {
      let failures = 0
      let rejected: string | undefined
      while (!signal.aborted) {
        try {
          const token = await scope.accessToken(rejected)
          rejected = undefined
          if (signal.aborted) break
          const socket = new WebSocket(url.replace(/^http/, 'ws'), {
            headers: { ...buildDesktopAppGatewayHeaders({ url, method: 'GET' }), authorization: 'Bearer ' + token },
            handshakeTimeout: 10000, maxPayload: 128 * 1024, perMessageDeflate: false
          })
          previous.clear()
          this.socket = socket
          const close = () => socket.close()
          signal.addEventListener('abort', close, { once: true })
          await new Promise<void>(resolve => {
            let lastPing = Date.now()
            const heartbeat = setInterval(() => {
              this.workbench.files.expire()
              if (Date.now() - lastPing > 45000) socket.terminate()
            }, 15000)
            socket.on('ping', () => { lastPing = Date.now() })
            socket.once('open', () => {
              if (signal.aborted) return close()
              this.online = true
              failures = 0
              this.announce()
            })
            socket.on('message', (data, binary) => {
              if (signal.aborted || !Buffer.isBuffer(data)) return
              try {
                const size = binary ? data.readUInt32BE() : data.length
                const offset = binary ? 4 : 0
                const frame = JSON.parse(data.toString('utf8', offset, offset + size))
                if (frame.event === 'watch') {
                  this.watched = frame.watched === true
                  if (this.watched) this.changed()
                  return
                }
                if (binary) frame.input.bytes = data.subarray(size + 4)
                if (socket.bufferedAmount > 2 * 1024 * 1024) return socket.terminate()
                void handle(socket, frame).catch(() => socket.terminate())
              } catch { socket.close(1007) }
            })
            socket.once('unexpected-response', (_req, response) => {
              if (response.statusCode === 401) rejected = token
              response.destroy()
              socket.terminate()
            })
            socket.on('error', () => socket.terminate())
            socket.once('close', code => {
              if (code === 4001) rejected = token
              clearInterval(heartbeat)
              signal.removeEventListener('abort', close)
              if (socket === this.socket) {
                this.online = false
                this.socket = undefined
                this.watched = false
              }
              resolve()
            })
          })
        } catch { /* A transient connection failure does not remove device grants. */ }
        if (!signal.aborted)
          await delay(Math.min(15000, 800 * 2 ** failures++) + Math.random() * 400, undefined, { signal }).catch(() => {})
      }
    }
    void connect()
  }
}
