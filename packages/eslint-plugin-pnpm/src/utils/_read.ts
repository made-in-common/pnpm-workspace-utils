import type { PnpmWorkspaceYaml } from 'pnpm-workspace-yaml'
import fs from 'node:fs'
import { up } from 'empathic/find'
import { dirname, resolve } from 'pathe'
import { parsePnpmWorkspaceYaml } from 'pnpm-workspace-yaml'

export interface PnpmWorkspaceYamlExtended extends PnpmWorkspaceYaml {
  filepath: string
  lastRead: number
  hasQueue: () => boolean
  queueChange: (fn: (doc: PnpmWorkspaceYaml) => void, order?: 'pre' | 'post') => void
}

export function findPnpmWorkspace(sourceFile: string): string | undefined {
  return up('pnpm-workspace.yaml', {
    cwd: dirname(sourceFile),
  })
}

export function createPnpmWorkspace(sourceFile: string): string {
  const file = up('package.json', {
    cwd: dirname(sourceFile),
  })
  if (!file)
    throw new Error('Could not find package.json to create pnpm-workspace.yaml')
  const workspacePath = resolve(dirname(file), 'pnpm-workspace.yaml')
  fs.writeFileSync(workspacePath, '')
  return workspacePath
}

export function readPnpmWorkspace(
  filepath: string,
): PnpmWorkspaceYamlExtended | undefined {
  let baseContent = fs.readFileSync(filepath, 'utf-8')
  const workspace = parsePnpmWorkspaceYaml(baseContent)

  let queueTimer: ReturnType<typeof setTimeout> | undefined
  const queue: ((workspace: PnpmWorkspaceYaml) => void)[] = []

  const write = (): void => {
    const output = workspace.toString()
    if (output !== baseContent) {
      fs.writeFileSync(filepath, output)
      baseContent = output
    }
  }
  const hasQueue = (): boolean => queueTimer != null
  const setContent = (newContent: string): void => {
    if (queueTimer != null) {
      clearTimeout(queueTimer)
      queueTimer = undefined
    }
    baseContent = newContent
    queue.length = 0
    workspace.setContent(newContent)
  }
  const queueChange = (fn: (doc: PnpmWorkspaceYaml) => void, order?: 'pre' | 'post'): void => {
    if (order === 'pre') {
      queue.unshift(fn)
      workspace.setContent(baseContent)
      for (const item of queue)
        item(workspace)
    }
    else {
      queue.push(fn)
      fn(workspace)
    }

    if (queueTimer != null)
      clearTimeout(queueTimer)
    queueTimer = setTimeout(() => {
      queueTimer = undefined
      queue.length = 0
      if (workspace.hasChanged())
        write()
    }, 1000)
  }

  return {
    filepath,
    lastRead: Date.now(),
    ...workspace,
    setContent,
    hasQueue,
    queueChange,
  }
}
