import { afterEach, describe, expect, it, vi } from 'vitest'
import path from 'node:path'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { ComputerUseConnection } from '../../../../src/main/services/computerUse/connection'
import type { ComputerUseCall } from '../../../../src/main/services/computerUse/consent'

// Exercise the SDK and subprocess boundary without accessing real apps, credentials or screen pixels.
const fixture = `
const input=require('node:readline').createInterface({input:process.stdin})
const send=message=>console.log(JSON.stringify({jsonrpc:'2.0',...message}))
let tool
input.on('line', line=>{
  const req=JSON.parse(line)
  const reply=result=>send({id:req.id,result})
  if(req.method==='initialize') reply({protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'test',version:'1'}})
  if(req.method==='tools/list')reply({tools:['cua_get_api_reference','cua_run_code'].map(name=>({name,inputSchema:{type:'object'}}))})
  if(req.method==='tools/call'){
    tool=req.id
    if(req.params.name==='cua_get_api_reference')return reply({content:[{type:'text',text:'reference'}]})
    if(req.params.arguments.description==='missing')return reply({isError:true,content:[{type:'text',
      text:'code run failed (exception): ToolCallError: WINDOW_GONE: Window closed\\n    at call (file:///private/node_modules/engine.js:1:2)'}]})
    const keyboard=req.params.arguments.description==='keyboard'
    send({method:'elicitation/create',id:500,params:{mode:'form',
      message:keyboard?'Allow the agent to directly control your keyboard and mouse?':'Allow computer use to launch if needed, read, capture, and control TextEdit?',
      requestedSchema:{type:'object',required:['decision'],properties:{decision:{type:'string',title:'Decision',
        enum:keyboard?['Allow for this session','Deny']:['Allow for this session','Deny','Always allow','Always deny']}}}}})
  }
  if(req.id===500)send({id:tool,result:{content:[{type:'text',text:req.result?.content?.decision||'missing'},
    {type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}]}})
})
`

describe('computer use stdio', () => {
  afterEach(() => vi.unstubAllEnvs())
  it('maps real protocol callbacks to one approval per request and stores original image coordinates', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'computer-use-test-'))
    vi.stubEnv('NCURATOR_USER_DATA_PATH', root)
    const dir = path.join(root, 'node_modules/@deepseek-ai/dsh/lib')
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'bin.js'), fixture)
    const connection = new ComputerUseConnection(
      { command: process.execPath, dir: root, home: root, helper: 'unused' },
      path.join(root, 'work')
    )
    const prompts: string[] = []
    const call: ComputerUseCall = {
      runId: 'root',
      taskId: 'test',
      partnerId: 'p',
      requestApproval: async (req) => {
        const item = req.items[0]
        const kind = item.computerUse?.kind
        prompts.push(kind || '')
        return {
          accepted: true,
          decisions: [
            {
              itemId: item.itemId,
              action: kind === 'systemInput' ? 'reject' : 'approve',
              ...(kind === 'application' ? { remember: true as const } : {})
            }
          ]
        }
      }
    }
    const signal = AbortSignal.timeout(15000)
    try {
      await connection.connect(signal)
      expect(await connection.invoke(call, signal)).toEqual({ text: 'reference' })
      expect(prompts).toEqual([])
      const result = await connection.invoke(
        { ...call, program: { code: 'test', description: 'app' } },
        signal
      )
      expect(result).toMatchObject({
        text: 'Always allow',
        images: [{ width: 1, height: 1, mimeType: 'image/png' }]
      })
      expect(await readFile(result.images![0].path)).toHaveLength(result.images![0].sizeBytes)
      const second = await connection.invoke(
        { ...call, program: { code: 'test', description: 'keyboard' } },
        signal
      )
      expect(second.text).toBe('Deny')
      expect(
        await connection.invoke(
          { ...call, program: { code: 'test', description: 'missing' } },
          signal
        )
      ).toEqual({ error: 'WINDOW_GONE: Window closed' })
      expect(prompts).toEqual(['application', 'systemInput'])
    } finally {
      await connection.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
