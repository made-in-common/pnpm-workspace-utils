import type { Linter } from 'eslint'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ESLint } from 'eslint'
import * as jsoncParser from 'jsonc-eslint-parser'
import { getCatalogEntries } from 'pnpm-workspace-yaml'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import plugin from '../../index'
import { readPnpmWorkspace } from '../../utils/_read'

// Regression tests for https://github.com/made-in-common/pnpm-workspace-utils/issues/27
//
// Uses the real `_read.ts` queueing implementation (not the mocked `_test.ts` queue)
// to verify multi-pass ESLint `--fix` behavior across `json-enforce-catalog` and
// `json-valid-catalog`.
describe('json catalog autofix with real workspace queue', () => {
  const tempDirs: string[] = []

  function createTempWorkspace(workspaceYaml: string, packageJson?: Record<string, any>): {
    dir: string
    workspacePath: string
    pkgPath: string
  } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm-workspace-utils-'))
    tempDirs.push(dir)
    const workspacePath = path.join(dir, 'pnpm-workspace.yaml')
    const pkgPath = path.join(dir, 'package.json')
    fs.writeFileSync(workspacePath, workspaceYaml)
    if (packageJson)
      fs.writeFileSync(pkgPath, JSON.stringify(packageJson, null, 2))
    return { dir, workspacePath, pkgPath }
  }

  function createEslint(cwd: string, rules: Linter.RulesRecord): ESLint {
    return new ESLint({
      cwd,
      overrideConfigFile: true,
      fix: true,
      overrideConfig: [
        {
          files: ['**/package.json'],
          languageOptions: {
            parser: jsoncParser,
          },
          plugins: {
            pnpm: plugin,
          },
          rules,
        },
      ],
    })
  }

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout'],
    })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.restoreAllMocks()
    while (tempDirs.length > 0)
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  })

  it('does not trigger circular fixes when running json-enforce-catalog and json-valid-catalog together', async () => {
    const initialYaml = 'onlyBuiltDependencies:\n  - esbuild\n'
    const { dir, workspacePath, pkgPath } = createTempWorkspace(initialYaml, {
      dependencies: {
        vue: '^3.5.25',
      },
      devDependencies: {
        vite: '^7.2.7',
      },
    })

    const emitWarningSpy = vi.spyOn(process, 'emitWarning')
    const eslint = createEslint(dir, {
      'pnpm/json-enforce-catalog': 'error',
      'pnpm/json-valid-catalog': 'error',
    })

    const [result] = await eslint.lintFiles([pkgPath])

    expect(emitWarningSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Circular fixes'),
      expect.anything(),
    )
    expect(result.messages).toEqual([])
    expect(result.output).toMatchInlineSnapshot(`
      "{
        "dependencies": {
          "vue": "catalog:"
        },
        "devDependencies": {
          "vite": "catalog:"
        }
      }"
    `)

    // Disk write stays debounced until the timer fires
    expect(fs.readFileSync(workspacePath, 'utf-8')).toBe(initialYaml)

    vi.advanceTimersByTime(1000)

    expect(fs.readFileSync(workspacePath, 'utf-8')).toMatchInlineSnapshot(`
      "onlyBuiltDependencies:
        - esbuild
      catalog:
        vite: ^7.2.7
        vue: ^3.5.25
      "
    `)
  })

  it('does not emit a no-op fix or circular warning in json-valid-catalog when auto-inserting', async () => {
    const { dir, workspacePath, pkgPath } = createTempWorkspace('', {
      dependencies: {
        vue: 'catalog:',
      },
    })

    const emitWarningSpy = vi.spyOn(process, 'emitWarning')
    const eslint = createEslint(dir, {
      'pnpm/json-valid-catalog': 'error',
    })

    const [firstResult] = await eslint.lintFiles([pkgPath])

    expect(emitWarningSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Circular fixes'),
      expect.anything(),
    )
    expect(firstResult.output).toBeUndefined()

    vi.advanceTimersByTime(1000)

    expect(fs.readFileSync(workspacePath, 'utf-8')).toMatchInlineSnapshot(`
      "catalog:
        vue: ^0.0.0
      "
    `)

    const [secondResult] = await eslint.lintFiles([pkgPath])
    expect(secondResult.messages).toEqual([])
  })

  it('still rewrites package.json in json-valid-catalog when package exists in another catalog', async () => {
    const { dir, pkgPath } = createTempWorkspace(
      'catalogs:\n  custom:\n    vue: ^3.5.25\n',
      {
        dependencies: {
          vue: 'catalog:',
        },
      },
    )

    const emitWarningSpy = vi.spyOn(process, 'emitWarning')
    const eslint = createEslint(dir, {
      'pnpm/json-valid-catalog': 'error',
    })

    const [result] = await eslint.lintFiles([pkgPath])

    expect(emitWarningSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Circular fixes'),
      expect.anything(),
    )
    expect(result.messages).toEqual([])
    expect(result.output).toMatchInlineSnapshot(`
      "{
        "dependencies": {
          "vue": "catalog:custom"
        }
      }"
    `)
  })

  it('preserves pre vs post queue priority while applying mutations synchronously', () => {
    const { workspacePath } = createTempWorkspace('')
    const workspace = readPnpmWorkspace(workspacePath)!

    workspace.queueChange((doc) => {
      doc.setPackage('default', 'vue', '^3.5.25')
    })

    expect(workspace.getPackageCatalogs('vue')).toEqual(['default'])
    expect(getCatalogEntries(workspace.toJSON().catalog)?.vue).toBe('^3.5.25')

    // A later `'pre'` change must not overwrite an existing `'post'` value,
    // while still applying non-conflicting `'pre'` entries synchronously.
    workspace.queueChange((doc) => {
      doc.setPackage('default', 'vue', '^0.0.0')
      doc.setPackage('default', 'react', '^0.0.0')
    }, 'pre')

    expect(workspace.toJSON().catalog).toEqual({
      react: '^0.0.0',
      vue: '^3.5.25',
    })
    expect(workspace.hasQueue()).toBe(true)
    expect(fs.readFileSync(workspacePath, 'utf-8')).toBe('')

    vi.advanceTimersByTime(1000)

    expect(workspace.hasQueue()).toBe(false)
    expect(fs.readFileSync(workspacePath, 'utf-8')).toMatchInlineSnapshot(`
      "catalog:
        react: ^0.0.0
        vue: ^3.5.25
      "
    `)
  })
})
