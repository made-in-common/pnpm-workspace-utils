import type { Linter } from 'eslint'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ESLint } from 'eslint'
import * as jsoncParser from 'jsonc-eslint-parser'
import { resolve } from 'pathe'
import { getCatalogEntries, getOverridesRules } from 'pnpm-workspace-yaml'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as yamlParser from 'yaml-eslint-parser'
import plugin from '../index'
import { readPnpmWorkspace } from './_read'
import { getWorkspacePackageJsonPaths, isWorkspacePackageJson } from './workspace'

describe('pnpm 12.15 include support', () => {
  const tempDirs: string[] = []

  function createTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm-include-test-'))
    tempDirs.push(dir)
    return dir
  }

  function writeFiles(dir: string, files: Record<string, string>): void {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(dir, relPath)
      fs.mkdirSync(path.dirname(fullPath), { recursive: true })
      fs.writeFileSync(fullPath, content)
    }
  }

  function createJsonEslint(cwd: string, rules: Linter.RulesRecord, fix = true): ESLint {
    return new ESLint({
      cwd,
      overrideConfigFile: true,
      fix,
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

  function createYamlEslint(cwd: string, rules: Linter.RulesRecord, fix = false): ESLint {
    return new ESLint({
      cwd,
      overrideConfigFile: true,
      fix,
      overrideConfig: [
        {
          files: ['**/*.yaml', '**/*.yml'],
          languageOptions: {
            parser: yamlParser,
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

  describe('include resolution and ownership', () => {
    it('merges catalog, catalogs, catalogs.<name>, *, packages, and overrides with proper specificity', () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': [
          'include:',
          '  ./config/default-catalog.yaml: [catalog]',
          '  ./config/legacy.yaml: [catalogs.legacy]',
          '  ./config/catalogs.yaml: [catalogs]',
          '  ./config/wildcard.yaml: \'*\'',
          '  ./config/workspace.yaml: [packages]',
          '  ./config/overrides.yaml: [overrides]',
          '',
        ].join('\n'),
        'config/default-catalog.yaml': [
          'catalog:',
          '  mode: strict',
          '  unused: prune',
          '  entries:',
          '    vue: ^3.5.0',
          '# undelegated key must be ignored',
          'minimumReleaseAge: 999',
          '',
        ].join('\n'),
        'config/legacy.yaml': [
          'catalogs:',
          '  legacy:',
          '    unused: prune',
          '    entries:',
          '      react: ^18.2.0',
          '  undelegated:',
          '    foo: ^1.0.0',
          '',
        ].join('\n'),
        'config/catalogs.yaml': [
          'catalogs:',
          '  test:',
          '    vitest: 5.1.0',
          '',
        ].join('\n'),
        'config/wildcard.yaml': [
          'minimumReleaseAge: 1440',
          'onlyBuiltDependencies:',
          '  - esbuild',
          '',
        ].join('\n'),
        'config/workspace.yaml': [
          'packages:',
          '  - ../packages/*',
          '  - \'!../packages/excluded\'',
          '',
        ].join('\n'),
        'config/overrides.yaml': [
          'overrides:',
          '  unused: ignore',
          '  rules:',
          '    vitest: catalog:test',
          '',
        ].join('\n'),
        'package.json': JSON.stringify({ name: 'root' }),
        'packages/app/package.json': JSON.stringify({ name: 'app' }),
        'packages/excluded/package.json': JSON.stringify({ name: 'excluded' }),
        'other/pkg/package.json': JSON.stringify({ name: 'other' }),
      })

      const workspace = readPnpmWorkspace(path.join(dir, 'pnpm-workspace.yaml'))!
      const merged = workspace.toJSON()

      expect(getCatalogEntries(merged.catalog)).toEqual({ vue: '^3.5.0' })
      expect(getCatalogEntries(merged.catalogs?.legacy)).toEqual({ react: '^18.2.0' })
      expect(getCatalogEntries(merged.catalogs?.test)).toEqual({ vitest: '5.1.0' })
      // Undelegated catalog in legacy.yaml is NOT merged
      expect(merged.catalogs?.undelegated).toBeUndefined()
      // Wildcard provides settings no other source owns, while undelegated key in default-catalog.yaml is ignored
      expect((merged as any).minimumReleaseAge).toBe(1440)
      expect((merged as any).onlyBuiltDependencies).toEqual(['esbuild'])
      expect(getOverridesRules(merged.overrides)).toEqual({ vitest: 'catalog:test' })

      expect(workspace.getPackageCatalogs('vue')).toEqual(['default'])
      expect(workspace.getPackageCatalogs('react')).toEqual(['legacy'])
      expect(workspace.getPackageCatalogs('vitest')).toEqual(['test'])
      expect(workspace.getPackageCatalogs('foo')).toEqual([])

      // Specificity: catalog -> default-catalog.yaml, legacy -> legacy.yaml, new named -> catalogs.yaml
      expect(workspace.getCatalogOwner?.('default').displayName).toBe('config/default-catalog.yaml')
      expect(workspace.getCatalogOwner?.('legacy').displayName).toBe('config/legacy.yaml')
      expect(workspace.getCatalogOwner?.('test').displayName).toBe('config/catalogs.yaml')
      expect(workspace.getCatalogOwner?.('brand-new').displayName).toBe('config/catalogs.yaml')
      expect(workspace.getSettingOwner?.(['minimumReleaseAge']).displayName).toBe('config/wildcard.yaml')
      expect(workspace.getSettingOwner?.(['trustPolicy']).displayName).toBe('pnpm-workspace.yaml')

      // Relative `packages` patterns inside `config/workspace.yaml` are resolved relative to `config/`
      expect(isWorkspacePackageJson(path.join(dir, 'package.json'), workspace)).toBe(true)
      expect(isWorkspacePackageJson(path.join(dir, 'packages/app/package.json'), workspace)).toBe(true)
      expect(isWorkspacePackageJson(path.join(dir, 'packages/excluded/package.json'), workspace)).toBe(false)
      expect(isWorkspacePackageJson(path.join(dir, 'other/pkg/package.json'), workspace)).toBe(false)

      const pkgPaths = getWorkspacePackageJsonPaths(workspace)
      expect(pkgPaths.has(resolve(dir, 'package.json'))).toBe(true)
      expect(pkgPaths.has(resolve(dir, 'packages/app/package.json'))).toBe(true)
      expect(pkgPaths.has(resolve(dir, 'packages/excluded/package.json'))).toBe(false)
      expect(pkgPaths.has(resolve(dir, 'other/pkg/package.json'))).toBe(false)
    })

    it('supports wildcard * owning catalogs it defines while new catalogs go to root', () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': 'include:\n  ./shared.yaml: \'*\'\n',
        'shared.yaml': 'catalogs:\n  prod:\n    vue: ^3.5.0\n',
      })

      const workspace = readPnpmWorkspace(path.join(dir, 'pnpm-workspace.yaml'))!
      expect(workspace.getCatalogOwner?.('prod').displayName).toBe('shared.yaml')
      expect(workspace.getCatalogOwner?.('dev').displayName).toBe('pnpm-workspace.yaml')
      expect(workspace.getCatalogOwner?.('default').displayName).toBe('pnpm-workspace.yaml')
    })

    it('handles missing files, invalid paths, self-includes, and nested includes gracefully without crashing', () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': [
          'include:',
          '  ./missing.yaml: [catalogs.missing]',
          '  ./pnpm-workspace.yaml: [catalog]',
          '  /absolute/path.yaml: [catalog]',
          '  ./not-yaml.txt: [catalog]',
          '  ./nested.yaml: [catalogs.ok]',
          '  ./bad-delegation.yaml: 123',
          '  \'@acme/bad\': \'*\'',
          '  \'../../escape\': [catalog]',
          'catalog:',
          '  rootPkg: ^1.0.0',
          '',
        ].join('\n'),
        'nested.yaml': [
          '# Included files cannot define include; must not recurse or cycle',
          'include:',
          '  ./pnpm-workspace.yaml: \'*\'',
          '  ./nested.yaml: \'*\'',
          'catalogs:',
          '  ok:',
          '    vitest: 5.1.0',
          '',
        ].join('\n'),
        'not-yaml.txt': 'catalog:\n  nope: ^1.0.0\n',
      })

      const workspace = readPnpmWorkspace(path.join(dir, 'pnpm-workspace.yaml'))!
      expect(workspace.getPackageCatalogs('rootPkg')).toEqual(['default'])
      expect(workspace.getPackageCatalogs('vitest')).toEqual(['ok'])
      expect(workspace.getPackageCatalogs('nope')).toEqual([])

      // Missing local file is treated as read-only so writes do not pollute pnpm-workspace.yaml
      const missingOwner = workspace.getCatalogOwner?.('missing')
      expect(missingOwner?.displayName).toBe('missing.yaml')
      expect(missingOwner?.readonly).toBe(true)

      workspace.queueChange((doc) => {
        doc.setPackage('missing', 'foo', '^1.0.0')
      })
      vi.advanceTimersByTime(1000)
      expect(fs.existsSync(path.join(dir, 'missing.yaml'))).toBe(false)
      expect(fs.readFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'utf-8')).not.toContain('foo')
    })

    it('reads config dependencies from node_modules/.pnpm-config (pnpm.config and fallback) as read-only and blocks path traversal', () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': [
          'include:',
          '  \'@acme/pnpm-policy\': [catalogs.shared, minimumReleaseAge]',
          '  fallback-config: [catalogs.fallback]',
          '  escaping-config: [catalogs.escape]',
          '  uninstalled-config: [catalogs.uninstalled]',
          '',
        ].join('\n'),
        'node_modules/.pnpm-config/@acme/pnpm-policy/package.json': JSON.stringify({
          name: '@acme/pnpm-policy',
          version: '1.0.0',
          pnpm: {
            config: './policy.yaml',
          },
        }),
        'node_modules/.pnpm-config/@acme/pnpm-policy/policy.yaml': [
          'minimumReleaseAge: 1440',
          'catalogs:',
          '  shared:',
          '    react: ^19.0.0',
          '',
        ].join('\n'),
        'node_modules/.pnpm-config/fallback-config/pnpm-workspace.yaml': [
          'catalogs:',
          '  fallback:',
          '    lodash: ^4.17.21',
          '',
        ].join('\n'),
        'node_modules/.pnpm-config/escaping-config/package.json': JSON.stringify({
          name: 'escaping-config',
          pnpm: {
            config: '../../../secret.yaml',
          },
        }),
        'secret.yaml': 'catalogs:\n  escape:\n    leaked: ^1.0.0\n',
      })

      const workspace = readPnpmWorkspace(path.join(dir, 'pnpm-workspace.yaml'))!
      expect(workspace.getPackageCatalogs('react')).toEqual(['shared'])
      expect(workspace.getPackageCatalogs('lodash')).toEqual(['fallback'])
      expect(workspace.getPackageCatalogs('leaked')).toEqual([])
      expect((workspace.toJSON() as any).minimumReleaseAge).toBe(1440)

      expect(workspace.getCatalogOwner?.('shared').readonly).toBe(true)
      expect(workspace.getCatalogOwner?.('shared').displayName).toBe('@acme/pnpm-policy')
      expect(workspace.getCatalogOwner?.('fallback').readonly).toBe(true)
      expect(workspace.getCatalogOwner?.('uninstalled').readonly).toBe(true)

      // Writes to read-only config dependencies are no-ops
      const originalPolicy = fs.readFileSync(
        path.join(dir, 'node_modules/.pnpm-config/@acme/pnpm-policy/policy.yaml'),
        'utf-8',
      )
      workspace.queueChange((doc) => {
        doc.setPackage('shared', 'vue', '^3.5.0')
        doc.setPackage('uninstalled', 'vue', '^3.5.0')
      })
      vi.advanceTimersByTime(1000)
      expect(fs.readFileSync(
        path.join(dir, 'node_modules/.pnpm-config/@acme/pnpm-policy/policy.yaml'),
        'utf-8',
      )).toBe(originalPolicy)
      expect(fs.existsSync(path.join(dir, 'node_modules/.pnpm-config/uninstalled-config'))).toBe(false)
    })
  })

  describe('json rules with include (end-to-end ESLint autofix)', () => {
    it('validates and autofixes catalogs into the owning local included file without circular fixes', async () => {
      const dir = createTempDir()
      const initialRoot = [
        'include:',
        '  ./pnpm-catalogs.yaml: [catalogs]',
        '',
      ].join('\n')
      const initialCatalogs = [
        'catalogs:',
        '  test:',
        '    vitest: 5.1.0',
        '',
      ].join('\n')

      writeFiles(dir, {
        'pnpm-workspace.yaml': initialRoot,
        'pnpm-catalogs.yaml': initialCatalogs,
        'package.json': JSON.stringify({
          dependencies: {
            vue: '^3.5.25',
          },
          devDependencies: {
            vitest: 'catalog:test',
          },
        }, null, 2),
      })

      const emitWarningSpy = vi.spyOn(process, 'emitWarning')
      const eslint = createJsonEslint(dir, {
        'pnpm/json-enforce-catalog': 'error',
        'pnpm/json-valid-catalog': 'error',
      })

      const [result] = await eslint.lintFiles([
        path.join(dir, 'package.json'),
      ])

      expect(emitWarningSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('Circular fixes'),
        expect.anything(),
      )
      expect(result.messages).toEqual([])
      expect(JSON.parse(result.output!)).toEqual({
        dependencies: {
          vue: 'catalog:',
        },
        devDependencies: {
          vitest: 'catalog:test',
        },
      })

      // Disk writes remain debounced
      expect(fs.readFileSync(path.join(dir, 'pnpm-catalogs.yaml'), 'utf-8')).toBe(initialCatalogs)

      vi.advanceTimersByTime(1000)

      // Root pnpm-workspace.yaml stays untouched; entry written into pnpm-catalogs.yaml
      expect(fs.readFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'utf-8')).toBe(initialRoot)
      expect(fs.readFileSync(path.join(dir, 'pnpm-catalogs.yaml'), 'utf-8')).toMatchInlineSnapshot(`
        "catalogs:
          test:
            vitest: 5.1.0
        catalog:
          vue: ^3.5.25
        "
      `)
    })

    it('reports json-valid-catalog errors naming the owning included file and autofixes grouped catalog.entries', async () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': [
          'include:',
          '  ./config/catalog.yaml: [catalog]',
          '  ./config/test-catalog.yaml: [catalogs.test]',
          '',
        ].join('\n'),
        'config/catalog.yaml': [
          'catalog:',
          '  mode: strict',
          '  unused: prune',
          '  entries:',
          '    typescript: 6.0.3',
          '',
        ].join('\n'),
        'config/test-catalog.yaml': '',
        'package.json': JSON.stringify({
          dependencies: {
            vue: 'catalog:',
          },
          devDependencies: {
            vitest: 'catalog:test',
          },
        }, null, 2),
      })

      // First check diagnostic messages without autofix
      const checkEslint = createJsonEslint(dir, {
        'pnpm/json-valid-catalog': 'error',
      }, false)
      const [checkResult] = await checkEslint.lintFiles([
        path.join(dir, 'package.json'),
      ])
      expect(checkResult.messages.map(m => m.message)).toEqual([
        'Catalog "catalog:" for package "vue" is not defined in `config/catalog.yaml`.',
        'Catalog "catalog:test" for package "vitest" is not defined in `config/test-catalog.yaml`.',
      ])

      // Now run with autofix
      const fixEslint = createJsonEslint(dir, {
        'pnpm/json-valid-catalog': 'error',
      }, true)
      await fixEslint.lintFiles([
        path.join(dir, 'package.json'),
      ])
      vi.advanceTimersByTime(1000)

      expect(fs.readFileSync(path.join(dir, 'config/catalog.yaml'), 'utf-8')).toMatchInlineSnapshot(`
        "catalog:
          mode: strict
          unused: prune
          entries:
            typescript: 6.0.3
            vue: ^0.0.0
        "
      `)
      expect(fs.readFileSync(path.join(dir, 'config/test-catalog.yaml'), 'utf-8')).toMatchInlineSnapshot(`
        "catalogs:
          test:
            vitest: ^0.0.0
        "
      `)
    })

    it('reads from read-only .pnpm-config catalogs and skips autofix writes into node_modules', async () => {
      const dir = createTempDir()
      const policyPath = 'node_modules/.pnpm-config/@acme/policy/config.yaml'
      const policyContent = [
        'catalogs:',
        '  shared:',
        '    react: ^19.0.0',
        '',
      ].join('\n')

      writeFiles(dir, {
        'pnpm-workspace.yaml': [
          'include:',
          '  \'@acme/policy\': [catalogs.shared]',
          '',
        ].join('\n'),
        'node_modules/.pnpm-config/@acme/policy/package.json': JSON.stringify({
          name: '@acme/policy',
          pnpm: { config: './config.yaml' },
        }),
        [policyPath]: policyContent,
        'package.json': JSON.stringify({
          dependencies: {
            // Already in read-only catalog -> safe to rewrite package.json to catalog:shared
            react: '^19.0.0',
            // Not in read-only catalog -> cannot autofix when defaultCatalog is shared
            vue: '^3.5.0',
            // Missing catalog reference in read-only catalog -> cannot autoInsert
            missing: 'catalog:shared',
          },
        }, null, 2),
      })

      const eslint = createJsonEslint(dir, {
        'pnpm/json-enforce-catalog': [
          'error',
          { defaultCatalog: 'shared' },
        ],
        'pnpm/json-valid-catalog': 'error',
      }, true)

      const [result] = await eslint.lintFiles([
        path.join(dir, 'package.json'),
      ])
      vi.advanceTimersByTime(1000)

      // `react` was rewritten to catalog:shared; `vue` and `missing` remain unfixed with errors
      expect(JSON.parse(result.output!)).toEqual({
        dependencies: {
          react: 'catalog:shared',
          vue: '^3.5.0',
          missing: 'catalog:shared',
        },
      })
      expect(result.messages.map(m => ({ ruleId: m.ruleId, message: m.message }))).toEqual([
        {
          ruleId: 'pnpm/json-enforce-catalog',
          message: 'Expect to use catalog instead of plain specifier, got "^3.5.0" for package "vue".',
        },
        {
          ruleId: 'pnpm/json-valid-catalog',
          message: 'Catalog "catalog:shared" for package "missing" is not defined in `@acme/policy`.',
        },
      ])

      // Config dependency file in node_modules was never modified
      expect(fs.readFileSync(path.join(dir, policyPath), 'utf-8')).toBe(policyContent)
    })

    it('routes json-prefer-workspace-settings to owning included files and skips autofix for read-only settings', async () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': [
          'include:',
          '  ./config/overrides.yaml: [overrides]',
          '  \'@acme/policy\': [minimumReleaseAge]',
          '',
        ].join('\n'),
        'config/overrides.yaml': '',
        'package.json': JSON.stringify({
          pnpm: {
            overrides: {
              foo: '^1.0.0',
            },
            onlyBuiltDependencies: ['esbuild'],
          },
          name: 'writable-pkg',
        }, null, 2),
        'packages/ro/package.json': JSON.stringify({
          name: 'readonly-pkg',
          pnpm: {
            minimumReleaseAge: 720,
          },
        }, null, 2),
      })

      const eslint = createJsonEslint(dir, {
        'pnpm/json-prefer-workspace-settings': 'error',
      }, true)

      const [writableRes, roRes] = await eslint.lintFiles([
        path.join(dir, 'package.json'),
        path.join(dir, 'packages/ro/package.json'),
      ])
      vi.advanceTimersByTime(1000)

      expect(writableRes.messages).toEqual([])
      expect(JSON.parse(writableRes.output!)).toEqual({ name: 'writable-pkg' })
      expect(fs.readFileSync(path.join(dir, 'config/overrides.yaml'), 'utf-8')).toMatchInlineSnapshot(`
        "overrides:
          foo: ^1.0.0
        "
      `)
      expect(fs.readFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'utf-8')).toContain('onlyBuiltDependencies')

      // Read-only setting is reported without removing `pnpm` from package.json
      expect(roRes.messages).toHaveLength(1)
      expect(roRes.output).toBeUndefined()
    })
  })

  describe('yaml rules on root and included files', () => {
    it('yaml-no-unused-catalog-item lints included catalog files using merged overrides and packages', async () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': [
          'include:',
          '  ./config/workspace.yaml: [packages]',
          '  ./config/catalogs.yaml: [catalogs]',
          '  ./config/overrides.yaml: [overrides]',
          '',
        ].join('\n'),
        'config/workspace.yaml': [
          'packages:',
          '  - ../packages/*',
          '',
        ].join('\n'),
        'config/catalogs.yaml': [
          'catalog:',
          '  mode: strict',
          '  entries:',
          '    used-in-pkg: ^1.0.0',
          '    unused-default: ^1.0.0',
          'catalogs:',
          '  test:',
          '    used-in-override: ^2.0.0',
          '    unused-test: ^2.0.0',
          '',
        ].join('\n'),
        'config/overrides.yaml': [
          'overrides:',
          '  unused: ignore',
          '  rules:',
          '    used-in-override: catalog:test',
          '',
        ].join('\n'),
        'package.json': JSON.stringify({ name: 'root' }),
        'packages/a/package.json': JSON.stringify({
          dependencies: {
            'used-in-pkg': 'catalog:',
          },
        }),
        'unrelated.yaml': [
          'catalog:',
          '  not-a-workspace-file: ^1.0.0',
          '',
        ].join('\n'),
      })

      const eslint = createYamlEslint(dir, {
        'pnpm/yaml-no-unused-catalog-item': 'error',
      })

      const [rootRes, catalogsRes, unrelatedRes] = await eslint.lintFiles([
        path.join(dir, 'pnpm-workspace.yaml'),
        path.join(dir, 'config/catalogs.yaml'),
        path.join(dir, 'unrelated.yaml'),
      ])

      expect(rootRes.messages).toEqual([])
      expect(unrelatedRes.messages).toEqual([])
      expect(catalogsRes.messages.map(m => ({ message: m.message, line: m.line }))).toEqual([
        {
          message: 'Catalog item "unused-default:default" is not used in any package.json.',
          line: 5,
        },
        {
          message: 'Catalog item "unused-test:test" is not used in any package.json.',
          line: 9,
        },
      ])
    })

    it('yaml-no-duplicate-catalog-item detects duplicates across root, local includes, and config deps', async () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': [
          'include:',
          '  \'@acme/policy\': [catalogs.shared]',
          '  ./config/dev.yaml: [catalogs.dev]',
          'catalog:',
          '  lodash: ^4.17.21',
          'catalogs:',
          '  prod:',
          '    react: ^19.0.0',
          '    vue: ^3.5.0',
          '',
        ].join('\n'),
        'node_modules/.pnpm-config/@acme/policy/package.json': JSON.stringify({
          name: '@acme/policy',
          pnpm: { config: './policy.yaml' },
        }),
        'node_modules/.pnpm-config/@acme/policy/policy.yaml': [
          'catalogs:',
          '  shared:',
          '    react: ^19.0.0',
          '',
        ].join('\n'),
        'config/dev.yaml': [
          'catalogs:',
          '  dev:',
          '    vue: ^3.5.0',
          '    lodash: ^4.17.21',
          '',
        ].join('\n'),
      })

      const eslint = createYamlEslint(dir, {
        'pnpm/yaml-no-duplicate-catalog-item': 'error',
      })

      const [rootRes, devRes] = await eslint.lintFiles([
        path.join(dir, 'pnpm-workspace.yaml'),
        path.join(dir, 'config/dev.yaml'),
      ])

      // Root reports (sorted by line): default `lodash` duplicates named `dev`, and `react` duplicates config dep `shared`
      expect(rootRes.messages.map(m => m.message)).toEqual([
        'Catalog item "lodash" with version "^4.17.21" is already defined in the "dev" catalog. You may want to remove one of them.',
        'Catalog item "react" with version "^19.0.0" is already defined in the "shared" catalog. You may want to remove one of them.',
      ])
      // `config/dev.yaml` reports `vue` duplicating root `prod` (no double reporting on `lodash`!)
      expect(devRes.messages.map(m => m.message)).toEqual([
        'Catalog item "vue" with version "^3.5.0" is already defined in the "prod" catalog. You may want to remove one of them.',
      ])
    })

    it('yaml-no-anonymous-catalog flags catalog: inside included YAML files', async () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': [
          'include:',
          '  ./config/catalog.yaml: [catalog]',
          '  ./config/named.yaml: [catalogs.prod]',
          '',
        ].join('\n'),
        'config/catalog.yaml': [
          'catalog:',
          '  vue: ^3.5.0',
          '',
        ].join('\n'),
        'config/named.yaml': [
          'catalogs:',
          '  prod:',
          '    react: ^19.0.0',
          '',
        ].join('\n'),
        'other.yaml': [
          'catalog:',
          '  ignored: ^1.0.0',
          '',
        ].join('\n'),
      })

      const eslint = createYamlEslint(dir, {
        'pnpm/yaml-no-anonymous-catalog': 'error',
      })

      const [rootRes, anonRes, namedRes, otherRes] = await eslint.lintFiles([
        path.join(dir, 'pnpm-workspace.yaml'),
        path.join(dir, 'config/catalog.yaml'),
        path.join(dir, 'config/named.yaml'),
        path.join(dir, 'other.yaml'),
      ])

      expect(rootRes.messages).toEqual([])
      expect(anonRes.messages).toHaveLength(1)
      expect(anonRes.messages[0].line).toBe(1)
      expect(namedRes.messages).toEqual([])
      expect(otherRes.messages).toEqual([])
    })

    it('yaml-valid-packages validates packages in an included file relative to that file', async () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': [
          'include:',
          '  ./config/workspace.yaml: [packages]',
          '',
        ].join('\n'),
        'config/workspace.yaml': [
          'packages:',
          '  - ../packages/*',
          '  - ../missing/*',
          '',
        ].join('\n'),
        'packages/a/package.json': JSON.stringify({ name: 'a' }),
      })

      const eslint = createYamlEslint(dir, {
        'pnpm/yaml-valid-packages': 'error',
      })

      const [rootRes, wsRes] = await eslint.lintFiles([
        path.join(dir, 'pnpm-workspace.yaml'),
        path.join(dir, 'config/workspace.yaml'),
      ])

      expect(rootRes.messages).toEqual([])
      expect(wsRes.messages.map(m => ({ message: m.message, line: m.line }))).toEqual([
        {
          message: 'Package pattern "../missing/*" does not match any directories with a package.json file.',
          line: 3,
        },
      ])
    })

    it('yaml-enforce-settings enforces ownership-scoped settings across root, local includes, and config deps', async () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': [
          'include:',
          '  ./config/security.yaml: [minimumReleaseAge, trustPolicy, shamefullyHoist]',
          '  \'@acme/policy\': [blockExoticSubdeps]',
          'packages:',
          '  - packages/*',
          '',
        ].join('\n'),
        'config/security.yaml': [
          'trustPolicy: off',
          'shamefullyHoist: true',
          '',
        ].join('\n'),
        'node_modules/.pnpm-config/@acme/policy/package.json': JSON.stringify({
          name: '@acme/policy',
          pnpm: { config: './policy.yaml' },
        }),
        'node_modules/.pnpm-config/@acme/policy/policy.yaml': [
          'blockExoticSubdeps: false',
          '',
        ].join('\n'),
      })

      const eslint = createYamlEslint(dir, {
        'pnpm/yaml-enforce-settings': [
          'error',
          {
            requiredFields: {
              packages: ['packages/*'],
              minimumReleaseAge: 1440,
            },
            settings: {
              trustPolicy: 'no-downgrade',
              blockExoticSubdeps: true,
            },
            forbiddenFields: ['shamefullyHoist'],
          },
        ],
      }, true)

      const [rootRes, secRes] = await eslint.lintFiles([
        path.join(dir, 'pnpm-workspace.yaml'),
        path.join(dir, 'config/security.yaml'),
      ])

      // Root does NOT complain about minimumReleaseAge/trustPolicy/shamefullyHoist (owned by security.yaml),
      // DOES report read-only config dep mismatch without autofixing root!
      expect(rootRes.output).toBeUndefined()
      expect(rootRes.messages.map(m => m.message)).toEqual([
        'Setting "blockExoticSubdeps" has mismatch value. Expected: true, Actual: false.',
      ])

      // security.yaml autofixes minimumReleaseAge + trustPolicy and reports forbidden shamefullyHoist
      expect(secRes.output).toContain('minimumReleaseAge: 1440')
      expect(secRes.output).toContain('trustPolicy: no-downgrade')
      expect(secRes.messages.map(m => m.message)).toEqual([
        'Forbidden setting field "shamefullyHoist" is found in `pnpm-workspace.yaml`.',
      ])
    })

    it('yaml-blank-lines lints included YAML files and ignores unrelated YAML files', async () => {
      const dir = createTempDir()
      writeFiles(dir, {
        'pnpm-workspace.yaml': 'include:\n  ./config/catalogs.yaml: [catalogs]\n',
        'config/catalogs.yaml': [
          'catalog:',
          '  vue: ^3.5.0',
          'catalogs:',
          '  test:',
          '    vitest: 5.1.0',
          '',
        ].join('\n'),
        'unrelated.yaml': [
          'catalog:',
          '  vue: ^3.5.0',
          'catalogs:',
          '  test:',
          '    vitest: 5.1.0',
          '',
        ].join('\n'),
      })

      const eslint = createYamlEslint(dir, {
        'pnpm/yaml-blank-lines': 'error',
      }, true)

      const [catalogsRes, unrelatedRes] = await eslint.lintFiles([
        path.join(dir, 'config/catalogs.yaml'),
        path.join(dir, 'unrelated.yaml'),
      ])

      expect(catalogsRes.messages).toEqual([])
      expect(catalogsRes.output).toBe([
        'catalog:',
        '  vue: ^3.5.0',
        '',
        'catalogs:',
        '  test:',
        '    vitest: 5.1.0',
        '',
      ].join('\n'))
      expect(unrelatedRes.messages).toEqual([])
      expect(unrelatedRes.output).toBeUndefined()
    })
  })
})
