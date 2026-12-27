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

type Job = { id: string; peer: string; label: string; input: Input; expires: number }
type Preferences = { id: string; enabled: boolean; peers: RemoteDevice[] }

export class RemoteHost {
  private account?: DesktopAccount
  private owner?: string
  private prefs?: Preferences
  private online = false
  private controller?: AbortController
  private pending: RemoteDevice[] = []
  private denied = new Map<string, number>()
  private readonly label = hostname().slice(0, 80)

  constructor(
    private readonly workbench: Pick<RemoteWorkbench, 'files' | 'handle'>,
    private readonly notify: () => void
  ) {}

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
      this.controller?.abort()
      this.online = false
      this.persist()
      this.start()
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
    const request = async (payload: object) => {
      const body = JSON.stringify({ id: prefs.id, ...payload })
      if (Buffer.byteLength(body) > 960 * 1024) throw new Error('size')
      const send = async (token: string) =>
        fetch(url, {
          method: 'POST',
          redirect: 'error',
          cache: 'no-store',
          body,
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
          headers: {
            ...buildDesktopAppGatewayHeaders({ url, method: 'POST', body }),
            'content-type': 'application/json',
            authorization: 'Bearer ' + token
          }
        })
      const token = await scope.accessToken()
      let response = await send(token)
      if (response.status === 401) {
        await response.body?.cancel()
        response = await send(await scope.accessToken(token))
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error('offline')
      }
      return response.json() as Promise<{ jobs?: Job[] }>
    }

    const handle = async (job: Job) => {
      const valid = () => !signal.aborted && prefs.peers.some((p) => p.peer === job.peer)
      let result: object = { error: 'unpaired' }
      try {
        if (Date.now() > job.expires || signal.aborted) return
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
          result = await this.workbench.handle(account, job.peer, job.input, valid)
          if (!valid()) result = { error: 'unpaired' }
        }
        if (Buffer.byteLength(JSON.stringify(result)) > 950 * 1024)
          result = { error: '消息过长，请在电脑上查看' }
      } catch {
        result = { error: '操作未完成，请刷新后重试' }
      }
      if (!signal.aborted) await request({ answer: job.id, result })
    }
    if (!prefs.enabled) {
      void request({ disable: true }).catch(() => {})
      return
    }
    const poll = async () => {
      let failures = 0
      while (!signal.aborted) {
        try {
          this.workbench.files.expire()
          for (const [peer, until] of this.denied) if (until <= Date.now()) this.denied.delete(peer)
          const { jobs } = await request({
            label: this.label,
            announce: !this.online,
            peers: prefs.peers.map((p) => p.peer),
            denied: [...this.denied.keys()].slice(-64)
          })
          if (signal.aborted) break
          this.online = true
          failures = 0
          for (const job of jobs ?? []) void handle(job).catch(() => {})
        } catch {
          if (signal.aborted) break
          this.online = false
          await delay(Math.min(15_000, 800 * 2 ** failures++), undefined, { signal }).catch(
            () => {}
          )
        }
      }
    }
    void poll()
  }
}
