export const documentEngines = ['word', 'excel', 'ppt', 'pdf'] as const
export type DocumentEngine = (typeof documentEngines)[number]

export const isDocumentEngine = (name: string): name is DocumentEngine =>
  documentEngines.some((engine) => engine === name)

const commands = new Set(documentEngines.map((engine) => 'ncurator-' + engine))
export const isDocumentCommand = (command: string): boolean =>
  commands.has(command.replace(/\.cmd$/i, ''))
