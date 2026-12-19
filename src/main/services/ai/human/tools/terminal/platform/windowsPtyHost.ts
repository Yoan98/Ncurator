import * as pty from 'node-pty'

// ConPTY can retain its console handle and worker after the shell exits.
// One short-lived owner per PTY also covers shells that exit before our close request.
process.once('disconnect', () => process.exit(1))
process.once('message', (input: { file: string; args: string[]; options: pty.IPtyForkOptions }) => {
  const terminal = pty.spawn(input.file, input.args, input.options)
  process.on('message', (data: string) => terminal.write(data))
  terminal.onData((data) => {
    if (!process.stdout.write(data)) {
      terminal.pause()
      process.stdout.once('drain', () => terminal.resume())
    }
  })
  terminal.onExit(({ exitCode }) => {
    process.stdout.end(() => process.exit(exitCode ?? 1))
  })
})
