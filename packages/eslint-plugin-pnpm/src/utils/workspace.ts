import type { RuleContext } from '@typescript-eslint/utils/ts-eslint'
import type { PnpmWorkspaceYamlExtended, WorkspaceFileInfo, WorkspaceOwnedCatalog } from './_read'
import { posix } from 'node:path'
import { basename, dirname, isAbsolute, normalize, relative, resolve } from 'pathe'
import picomatch from 'picomatch'
import { getCatalogEntries, isGroupedCatalog } from 'pnpm-workspace-yaml'
import { escapePath, globSync } from 'tinyglobby'
import { createPnpmWorkspace, findPnpmWorkspace, readPnpmWorkspace } from './_read'

const WORKSPACE_CACHE_TIME = 10_000
const ESCAPING_BACKSLASHES = /\\(?=[()[\]{}!*+?@|])/g
const SEPARATOR_BACKSLASHES = /\\(?![()[\]{}!*+?@|])/g
const YAML_EXT_RE = /\.ya?ml$/i
const PACKAGE_JSON_GLOB_IGNORE = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
]

const workspaces: Record<string, PnpmWorkspaceYamlExtended | undefined> = {}
const packageJsonPathCache = new Map<string, Set<string>>()

export interface WorkspaceYamlTarget {
  workspace: PnpmWorkspaceYamlExtended
  file: WorkspaceFileInfo
}

function getCachedPnpmWorkspace(workspacePath: string): PnpmWorkspaceYamlExtended | undefined {
  let workspace = workspaces[workspacePath]
  if (workspace && !workspace.hasQueue() && Date.now() - workspace.lastRead > WORKSPACE_CACHE_TIME) {
    workspaces[workspacePath] = undefined
    workspace = undefined
  }
  if (!workspace) {
    workspace = readPnpmWorkspace(workspacePath)
    workspaces[workspacePath] = workspace
  }
  return workspace
}

export function getPnpmWorkspace(
  context: RuleContext<any, any>,
): PnpmWorkspaceYamlExtended | undefined {
  const sourcePath = context.filename
  const ensureWorkspaceFile = context.settings.pnpm?.ensureWorkspaceFile

  let workspacePath = findPnpmWorkspace(sourcePath)
  if (!workspacePath) {
    if (ensureWorkspaceFile)
      workspacePath = createPnpmWorkspace(sourcePath)
    else
      throw new Error('pnpm-workspace.yaml not found')
  }
  return getCachedPnpmWorkspace(workspacePath)
}

function createFallbackRootFileInfo(workspace: PnpmWorkspaceYamlExtended): WorkspaceFileInfo {
  return {
    filepath: normalize(workspace.filepath),
    displayName: 'pnpm-workspace.yaml',
    isRoot: true,
    readonly: false,
    getDocument: () => workspace.getDocument(),
    toJSON: () => workspace.toJSON(),
    setContent: content => workspace.setContent(content),
  }
}

export function getWorkspaceYamlTarget(
  context: RuleContext<any, any>,
): WorkspaceYamlTarget | undefined {
  const filename = context.filename
  if (!filename)
    return undefined

  if (basename(filename) === 'pnpm-workspace.yaml') {
    const workspace = getPnpmWorkspace(context)
    if (!workspace || normalize(workspace.filepath) !== normalize(filename))
      return undefined
    const file = workspace.getFile?.(filename) ?? createFallbackRootFileInfo(workspace)
    return { workspace, file }
  }

  if (!YAML_EXT_RE.test(filename))
    return undefined

  const resolvedFilename = isAbsolute(filename)
    ? filename
    : resolve(context.cwd || '.', filename)

  const candidates = new Set<string>()
  const fromFile = findPnpmWorkspace(resolvedFilename)
  if (fromFile)
    candidates.add(fromFile)
  if (context.cwd) {
    const fromCwd = findPnpmWorkspace(resolve(context.cwd, 'pnpm-workspace.yaml'))
    if (fromCwd)
      candidates.add(fromCwd)
  }

  for (const workspacePath of candidates) {
    const workspace = getCachedPnpmWorkspace(workspacePath)
    const file = workspace?.getFile?.(resolvedFilename)
    if (workspace && file && !file.readonly) {
      return { workspace, file }
    }
  }

  return undefined
}

export function getWorkspaceOwnedCatalogs(
  workspace: PnpmWorkspaceYamlExtended,
  fallbackFile: WorkspaceFileInfo,
): WorkspaceOwnedCatalog[] {
  if (workspace.getOwnedCatalogs)
    return workspace.getOwnedCatalogs()

  const json = fallbackFile.toJSON() || {}
  const catalogs: WorkspaceOwnedCatalog[] = []
  if (json.catalogs) {
    for (const [name, catalog] of Object.entries(json.catalogs)) {
      if (name === 'default' && json.catalog !== undefined)
        continue
      catalogs.push({
        name,
        entries: getCatalogEntries(catalog),
        pathPrefix: isGroupedCatalog(catalog)
          ? ['catalogs', name, 'entries']
          : ['catalogs', name],
        owner: fallbackFile,
      })
    }
  }
  if (json.catalog !== undefined) {
    catalogs.push({
      name: 'default',
      entries: getCatalogEntries(json.catalog),
      pathPrefix: isGroupedCatalog(json.catalog)
        ? ['catalog', 'entries']
        : ['catalog'],
      owner: fallbackFile,
    })
  }
  return catalogs
}

export function getWorkspacePackageJsonPaths(workspace: PnpmWorkspaceYamlExtended): Set<string> {
  const root = resolve(dirname(workspace.filepath))
  const rootPackageJson = normalize(resolve(root, 'package.json'))
  const globs = getWorkspacePackageJsonGlobs(workspace)
  if (!globs)
    return new Set([rootPackageJson])

  return new Set([
    rootPackageJson,
    ...globPackageJsonPaths(root, globs.include, globs.exclude),
  ])
}

function getWorkspacePackageJsonGlobs(workspace: PnpmWorkspaceYamlExtended): { include: string[], exclude: string[] } | undefined {
  const packagesOwner = workspace.getSettingOwner?.(['packages'])
  const packages = packagesOwner
    ? packagesOwner.toJSON()?.packages
    : workspace.toJSON()?.packages
  if (packages === undefined) {
    return {
      include: ['**/package.json'],
      exclude: PACKAGE_JSON_GLOB_IGNORE,
    }
  }
  if (!Array.isArray(packages))
    return undefined

  const root = resolve(dirname(workspace.filepath))
  const packagesDir = packagesOwner
    ? resolve(dirname(packagesOwner.filepath))
    : root
  const relDir = relative(root, packagesDir)
  return getPackageJsonPatterns(packages, relDir)
}

function rebasePackagePattern(pattern: string, relDir: string): string {
  if (!relDir || relDir === '.')
    return pattern
  const normalized = pattern.replace(SEPARATOR_BACKSLASHES, '/')
  if (isAbsolute(normalized.replace(ESCAPING_BACKSLASHES, '')))
    return pattern
  return posix.normalize(posix.join(escapePath(relDir), normalized))
}

function getPackageJsonPatterns(
  packages: string[],
  relDir = '',
): { include: string[], exclude: string[] } | undefined {
  const include: string[] = []
  const exclude = [...PACKAGE_JSON_GLOB_IGNORE]

  for (const pattern of packages) {
    if (typeof pattern !== 'string')
      return undefined

    if (pattern.startsWith('!')) {
      const inner = pattern.slice(1)
      const rebased = inner[0] === '!' && inner[1] !== '('
        ? inner
        : rebasePackagePattern(inner, relDir)
      exclude.push(toPackageJsonGlob(rebased))
    }
    else {
      include.push(toPackageJsonGlob(rebasePackagePattern(pattern, relDir)))
    }
  }

  return { include, exclude }
}

function globPackageJsonPaths(
  root: string,
  includeGlobs: string[],
  excludeGlobs: string[],
): Set<string> {
  const cacheKey = JSON.stringify({ root, includeGlobs, excludeGlobs })
  const cached = packageJsonPathCache.get(cacheKey)
  if (cached)
    return cached

  const paths = new Set<string>()
  if (includeGlobs.length === 0) {
    packageJsonPathCache.set(cacheKey, paths)
    return paths
  }

  const packageJsonPaths = globSync(includeGlobs, {
    cwd: root,
    dot: false,
    ignore: excludeGlobs,
    absolute: true,
    expandDirectories: false,
    onlyFiles: true,
  })

  for (const path of packageJsonPaths)
    paths.add(normalize(path))

  packageJsonPathCache.set(cacheKey, paths)
  return paths
}

export function isWorkspacePackageJson(
  filename: string,
  workspace: PnpmWorkspaceYamlExtended,
): boolean {
  if (!filename.endsWith('package.json'))
    return false

  const root = resolve(dirname(workspace.filepath))
  const target = relative(root, resolve(root, filename))
  if (target === 'package.json')
    return true

  const globs = getWorkspacePackageJsonGlobs(workspace)
  if (!globs || globs.include.length === 0)
    return false

  const options = { dot: false, posix: true }
  const exclude = globs.exclude.filter(pattern => pattern[0] !== '!' || pattern[1] === '(')
  const isIncluded = picomatch(globs.include.map(pattern => normalizeGlob(root, pattern)), options)
  if (!isIncluded(target))
    return false

  const isExcluded = picomatch(exclude.map(pattern => normalizeGlob(root, pattern)), options)
  return !isExcludedPath(target, isExcluded)
}

function isExcludedPath(target: string, isExcluded: (path: string) => boolean): boolean {
  if (isExcluded(target))
    return true
  let slash = target.indexOf('/')
  while (slash !== -1) {
    if (isExcluded(target.slice(0, slash)))
      return true
    slash = target.indexOf('/', slash + 1)
  }
  return false
}

function normalizeGlob(root: string, pattern: string): string {
  return isAbsolute(pattern.replace(ESCAPING_BACKSLASHES, ''))
    ? posix.relative(escapePath(root), pattern)
    : posix.normalize(pattern)
}

function toPackageJsonGlob(pattern: string): string {
  const normalized = pattern.replace(SEPARATOR_BACKSLASHES, '/')
  return normalized.endsWith('package.json')
    ? normalized
    : posix.join(normalized, 'package.json')
}
