import type { PnpmWorkspaceYaml, PnpmWorkspaceYamlCatalog, PnpmWorkspaceYamlNamedCatalog, PnpmWorkspaceYamlSchema } from 'pnpm-workspace-yaml'
import type { Document } from 'yaml'
import fs from 'node:fs'
import { up } from 'empathic/find'
import { dirname, normalize, relative, resolve } from 'pathe'
import { getCatalogEntries, isGroupedCatalog, parsePnpmWorkspaceYaml } from 'pnpm-workspace-yaml'

const YAML_EXT_RE = /\.ya?ml$/i
const VALID_PKG_NAME_RE = /^(?:@[a-z0-9~-][\w.~-]*\/)?[a-z0-9~-][\w.~-]*$/i
const CONFIG_DEP_FORBIDDEN_SETTINGS = new Set([
  'include',
  'packages',
  'configDependencies',
  'pnpmfile',
  'globalPnpmfile',
  'bootConfig',
  'scriptShell',
  'storeDir',
  'lockfileDir',
])
const CATALOG_OPTION_KEYS = new Set([
  'mode',
  'unused',
  'defaultSaveTarget',
])

export interface WorkspaceFileInfo {
  filepath: string
  displayName: string
  isRoot: boolean
  readonly: boolean
  getDocument: () => Document.Parsed
  toJSON: () => PnpmWorkspaceYamlSchema
  setContent: (content: string) => void
}

export interface WorkspaceOwnedCatalog {
  name: string
  entries: Record<string, string> | undefined
  pathPrefix: string[]
  owner: WorkspaceFileInfo
}

export interface PnpmWorkspaceYamlExtended extends PnpmWorkspaceYaml {
  filepath: string
  lastRead: number
  hasQueue: () => boolean
  queueChange: (fn: (doc: PnpmWorkspaceYaml) => void, order?: 'pre' | 'post') => void
  getFile?: (filepath: string) => WorkspaceFileInfo | undefined
  getCatalogOwner?: (catalogName: string) => WorkspaceFileInfo
  getSettingOwner?: (path: string[]) => WorkspaceFileInfo
  getOwnedCatalogs?: () => WorkspaceOwnedCatalog[]
}

interface InternalWorkspaceFile {
  doc: PnpmWorkspaceYaml
  baseContent: string
  delegation?: '*' | string[]
  info: WorkspaceFileInfo
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPathInsideDir(targetPath: string, dirPath: string): boolean {
  return normalize(targetPath).startsWith(`${normalize(dirPath)}/`)
}

function readFileIfRegular(filepath: string): string | undefined {
  try {
    if (fs.existsSync(filepath) && fs.statSync(filepath).isFile())
      return fs.readFileSync(filepath, 'utf-8')
  }
  catch {
    return undefined
  }
  return undefined
}

function resolveConfigDepYaml(rootDir: string, pkgName: string): { filepath: string, content: string } | undefined {
  const configDepsDir = normalize(resolve(rootDir, 'node_modules', '.pnpm-config'))
  const pkgDir = normalize(resolve(configDepsDir, pkgName))
  if (!isPathInsideDir(pkgDir, configDepsDir))
    return undefined

  const pkgJsonRaw = readFileIfRegular(resolve(pkgDir, 'package.json'))
  if (pkgJsonRaw !== undefined) {
    try {
      const pkg = JSON.parse(pkgJsonRaw)
      if (isPlainRecord(pkg?.pnpm) && Object.hasOwn(pkg.pnpm, 'config')) {
        const configRel = pkg.pnpm.config
        if (typeof configRel !== 'string' || !configRel || !YAML_EXT_RE.test(configRel))
          return undefined
        const configPath = normalize(resolve(pkgDir, configRel))
        if (!isPathInsideDir(configPath, pkgDir))
          return undefined
        const content = readFileIfRegular(configPath)
        return content !== undefined
          ? { filepath: configPath, content }
          : undefined
      }
    }
    catch {
      return undefined
    }
  }

  // Fallback for config dependencies providing pnpm-workspace.yaml directly
  const fallbackPath = normalize(resolve(pkgDir, 'pnpm-workspace.yaml'))
  const fallbackContent = readFileIfRegular(fallbackPath)
  return fallbackContent !== undefined
    ? { filepath: fallbackPath, content: fallbackContent }
    : undefined
}

function parseDelegation(raw: unknown, isConfigDep: boolean): '*' | string[] | undefined {
  if (raw === '*')
    return isConfigDep ? undefined : '*'
  if (!Array.isArray(raw))
    return undefined
  return raw.filter((item): item is string =>
    typeof item === 'string'
    && item.length > 0
    && item !== 'include'
    && (!isConfigDep || !CONFIG_DEP_FORBIDDEN_SETTINGS.has(item)),
  )
}

function getCatalogInfoFromData(
  data: PnpmWorkspaceYamlSchema,
  catalogName: string,
): { catalog: PnpmWorkspaceYamlCatalog | PnpmWorkspaceYamlNamedCatalog, pathPrefix: string[] } | undefined {
  if (catalogName === 'default') {
    if (data.catalog !== undefined) {
      return {
        catalog: data.catalog,
        pathPrefix: isGroupedCatalog(data.catalog)
          ? ['catalog', 'entries']
          : ['catalog'],
      }
    }
    if (data.catalogs?.default !== undefined) {
      return {
        catalog: data.catalogs.default,
        pathPrefix: isGroupedCatalog(data.catalogs.default)
          ? ['catalogs', 'default', 'entries']
          : ['catalogs', 'default'],
      }
    }
    return undefined
  }

  const named = data.catalogs?.[catalogName]
  if (named === undefined)
    return undefined
  return {
    catalog: named,
    pathPrefix: isGroupedCatalog(named)
      ? ['catalogs', catalogName, 'entries']
      : ['catalogs', catalogName],
  }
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
  const normalizedRootPath = normalize(resolve(filepath))
  const rootDir = dirname(normalizedRootPath)
  const initialRootContent = fs.readFileSync(filepath, 'utf-8')

  let queueTimer: ReturnType<typeof setTimeout> | undefined
  const queue: ((workspace: PnpmWorkspaceYaml) => void)[] = []

  function clearPendingQueue(): void {
    if (queueTimer != null) {
      clearTimeout(queueTimer)
      queueTimer = undefined
    }
    queue.length = 0
  }

  function createInternalFile(opts: {
    filepath: string
    displayName: string
    isRoot: boolean
    readonly: boolean
    delegation?: '*' | string[]
    content: string
  }): InternalWorkspaceFile {
    const doc = parsePnpmWorkspaceYaml(opts.content)
    const file: InternalWorkspaceFile = {
      doc,
      baseContent: opts.content,
      delegation: opts.delegation,
      info: {
        filepath: opts.filepath,
        displayName: opts.displayName,
        isRoot: opts.isRoot,
        readonly: opts.readonly,
        getDocument: () => doc.getDocument(),
        toJSON: () => doc.toJSON(),
        setContent: (newContent: string) => {
          if (opts.isRoot) {
            setRootContent(newContent)
            return
          }
          clearPendingQueue()
          file.baseContent = newContent
          doc.setContent(newContent)
        },
      },
    }
    return file
  }

  const rootFile = createInternalFile({
    filepath: normalizedRootPath,
    displayName: 'pnpm-workspace.yaml',
    isRoot: true,
    readonly: false,
    content: initialRootContent,
  })

  let includedFiles: InternalWorkspaceFile[] = []
  let lastIncludeSignature = ''

  function loadIncludes(): void {
    const rootJson = rootFile.doc.toJSON() || {}
    const rawInclude = isPlainRecord(rootJson.include)
      ? rootJson.include
      : undefined
    const nextSignature = rawInclude
      ? JSON.stringify(rawInclude)
      : ''
    if (nextSignature === lastIncludeSignature)
      return
    lastIncludeSignature = nextSignature

    const nextIncluded: InternalWorkspaceFile[] = []
    if (!rawInclude) {
      includedFiles = nextIncluded
      return
    }

    const seenPaths = new Set<string>([normalizedRootPath])
    for (const [source, rawDelegation] of Object.entries(rawInclude)) {
      if (!source)
        continue

      if (source.startsWith('./') || source.startsWith('../')) {
        if (!YAML_EXT_RE.test(source))
          continue
        const delegation = parseDelegation(rawDelegation, false)
        if (!delegation)
          continue
        const resolvedPath = normalize(resolve(rootDir, source))
        if (seenPaths.has(resolvedPath))
          continue
        const content = readFileIfRegular(resolvedPath)
        seenPaths.add(resolvedPath)
        nextIncluded.push(createInternalFile({
          filepath: resolvedPath,
          displayName: relative(rootDir, resolvedPath),
          isRoot: false,
          readonly: content === undefined,
          delegation,
          content: content ?? '',
        }))
        continue
      }

      // Config dependency (read-only)
      if (!VALID_PKG_NAME_RE.test(source))
        continue
      const delegation = parseDelegation(rawDelegation, true)
      if (!delegation || delegation === '*')
        continue

      const resolvedConfigDep = resolveConfigDepYaml(rootDir, source)
      const configPath = resolvedConfigDep?.filepath
        ?? normalize(resolve(rootDir, 'node_modules', '.pnpm-config', source, 'pnpm-workspace.yaml'))
      if (seenPaths.has(configPath))
        continue
      seenPaths.add(configPath)
      nextIncluded.push(createInternalFile({
        filepath: configPath,
        displayName: source,
        isRoot: false,
        readonly: true,
        delegation,
        content: resolvedConfigDep?.content ?? '',
      }))
    }

    includedFiles = nextIncluded
  }

  function setRootContent(newContent: string): void {
    clearPendingQueue()
    rootFile.baseContent = newContent
    rootFile.doc.setContent(newContent)
    loadIncludes()
  }

  loadIncludes()

  function getAllFiles(): InternalWorkspaceFile[] {
    return [rootFile, ...includedFiles]
  }

  function findBySelector(...selectors: string[]): InternalWorkspaceFile | undefined {
    return includedFiles.find(file =>
      Array.isArray(file.delegation)
      && selectors.some(selector => file.delegation!.includes(selector)),
    )
  }

  function resolveCatalogOwner(catalogName: string): InternalWorkspaceFile {
    const specific = catalogName === 'default'
      ? findBySelector('catalog', 'catalogs.default')
      : findBySelector(`catalogs.${catalogName}`)
    if (specific)
      return specific

    const allCatalogs = findBySelector('catalogs')
    if (allCatalogs)
      return allCatalogs

    if (getCatalogInfoFromData(rootFile.doc.toJSON() || {}, catalogName))
      return rootFile

    const wildcard = includedFiles.find(file =>
      file.delegation === '*'
      && getCatalogInfoFromData(file.doc.toJSON() || {}, catalogName),
    )
    return wildcard ?? rootFile
  }

  function resolveSettingOwner(path: string[]): InternalWorkspaceFile {
    if (path.length === 0)
      return rootFile

    const [topKey, secondKey] = path

    if (topKey === 'catalog') {
      if (secondKey && CATALOG_OPTION_KEYS.has(secondKey)) {
        const nested = findBySelector(`catalog.${secondKey}`)
        if (nested)
          return nested
      }
      return resolveCatalogOwner('default')
    }

    if (topKey === 'catalogs' && secondKey)
      return resolveCatalogOwner(secondKey)

    if (secondKey) {
      const nested = findBySelector(`${topKey}.${secondKey}`)
      if (nested)
        return nested
    }

    const explicit = findBySelector(topKey)
    if (explicit)
      return explicit

    if (Object.hasOwn(rootFile.doc.toJSON() || {}, topKey))
      return rootFile

    const wildcard = includedFiles.find(file =>
      file.delegation === '*'
      && Object.hasOwn(file.doc.toJSON() || {}, topKey),
    )
    return wildcard ?? rootFile
  }

  function toJSON(): PnpmWorkspaceYamlSchema {
    if (includedFiles.length === 0)
      return rootFile.doc.toJSON()

    const rootJson = (rootFile.doc.toJSON() || {}) as Record<string, any>
    const merged: Record<string, any> = {}

    const topKeys = new Set<string>(Object.keys(rootJson))
    for (const file of includedFiles) {
      const json = file.doc.toJSON()
      if (isPlainRecord(json)) {
        for (const key of Object.keys(json))
          topKeys.add(key)
      }
    }
    topKeys.delete('catalog')
    topKeys.delete('catalogs')
    topKeys.delete('include')

    if (Object.hasOwn(rootJson, 'include'))
      merged.include = rootJson.include

    for (const key of topKeys) {
      const ownerJson = (resolveSettingOwner([key]).doc.toJSON() || {}) as Record<string, any>
      if (Object.hasOwn(ownerJson, key))
        merged[key] = ownerJson[key]
    }

    const mergedCatalogs: Record<string, PnpmWorkspaceYamlNamedCatalog> = {}
    const defaultOwnerJson = resolveCatalogOwner('default').doc.toJSON() || {}
    if (defaultOwnerJson.catalogs?.default !== undefined)
      mergedCatalogs.default = defaultOwnerJson.catalogs.default
    if (defaultOwnerJson.catalog !== undefined)
      merged.catalog = defaultOwnerJson.catalog

    const namedCatalogNames = new Set<string>()
    for (const file of getAllFiles()) {
      const json = file.doc.toJSON()
      if (isPlainRecord(json?.catalogs)) {
        for (const name of Object.keys(json.catalogs)) {
          if (name !== 'default')
            namedCatalogNames.add(name)
        }
      }
    }
    for (const name of namedCatalogNames) {
      const ownerJson = resolveCatalogOwner(name).doc.toJSON() || {}
      if (ownerJson.catalogs && Object.hasOwn(ownerJson.catalogs, name))
        mergedCatalogs[name] = ownerJson.catalogs[name]
    }

    if (Object.keys(mergedCatalogs).length > 0)
      merged.catalogs = mergedCatalogs

    return merged as PnpmWorkspaceYamlSchema
  }

  function getOwnedCatalogs(): WorkspaceOwnedCatalog[] {
    const configDepNamed: WorkspaceOwnedCatalog[] = []
    const localNamed: WorkspaceOwnedCatalog[] = []
    const seenNamed = new Set<string>()

    const orderedFiles = [
      ...includedFiles.filter(f => f.info.readonly),
      rootFile,
      ...includedFiles.filter(f => !f.info.readonly),
    ]

    for (const file of orderedFiles) {
      const json = file.doc.toJSON() || {}
      if (!isPlainRecord(json.catalogs))
        continue
      for (const name of Object.keys(json.catalogs)) {
        if (name === 'default' || seenNamed.has(name) || resolveCatalogOwner(name) !== file)
          continue
        seenNamed.add(name)
        const info = getCatalogInfoFromData(json, name)
        if (!info)
          continue
        const entry: WorkspaceOwnedCatalog = {
          name,
          entries: getCatalogEntries(info.catalog),
          pathPrefix: info.pathPrefix,
          owner: file.info,
        }
        if (file.info.readonly)
          configDepNamed.push(entry)
        else
          localNamed.push(entry)
      }
    }

    const defaultOwner = resolveCatalogOwner('default')
    const defaultInfo = getCatalogInfoFromData(defaultOwner.doc.toJSON() || {}, 'default')
    const defaultEntry: WorkspaceOwnedCatalog | undefined = defaultInfo
      ? {
          name: 'default',
          entries: getCatalogEntries(defaultInfo.catalog),
          pathPrefix: defaultInfo.pathPrefix,
          owner: defaultOwner.info,
        }
      : undefined

    // Read-only config dep catalogs come first so cross-file duplicates report on local files
    const result = [...configDepNamed]
    if (defaultEntry?.owner.readonly)
      result.push(defaultEntry)
    result.push(...localNamed)
    if (defaultEntry && !defaultEntry.owner.readonly)
      result.push(defaultEntry)
    return result
  }

  function hasSpecifierConflicts(catalogName: string, packageName: string, specifier: string): {
    conflicts: boolean
    newCatalogName: string
    existingSpecifier?: string
  } {
    return resolveCatalogOwner(catalogName).doc.hasSpecifierConflicts(catalogName, packageName, specifier)
  }

  function setPackage(catalogName: string, packageName: string, specifier: string): void {
    const owner = resolveCatalogOwner(catalogName)
    if (!owner.info.readonly)
      owner.doc.setPackage(catalogName, packageName, specifier)
  }

  function setPackageNoConflicts(catalogName: string, packageName: string, specifier: string): void {
    const { newCatalogName } = hasSpecifierConflicts(catalogName, packageName, specifier)
    setPackage(newCatalogName, packageName, specifier)
  }

  function setPath(path: string[], value: any): void {
    const owner = resolveSettingOwner(path)
    if (!owner.info.readonly)
      owner.doc.setPath(path, value)
  }

  function getPackageCatalogs(packageName: string): string[] {
    return getOwnedCatalogs()
      .filter(catalog => catalog.entries && Object.hasOwn(catalog.entries, packageName) && catalog.entries[packageName])
      .map(catalog => catalog.name)
  }

  const writeAll = (): void => {
    for (const file of getAllFiles()) {
      if (file.info.readonly || !file.doc.hasChanged())
        continue
      const output = file.doc.toString()
      if (output !== file.baseContent) {
        fs.writeFileSync(file.info.filepath, output)
        file.baseContent = output
      }
    }
  }

  const facade: PnpmWorkspaceYaml = {
    getDocument: () => rootFile.doc.getDocument(),
    setContent: setRootContent,
    hasChanged: () => getAllFiles().some(f => !f.info.readonly && f.doc.hasChanged()),
    toJSON,
    toString: options => rootFile.doc.toString(options),
    setPath,
    setPackage,
    setPackageNoConflicts,
    getPackageCatalogs,
    hasSpecifierConflicts,
  }

  const queueChange = (fn: (doc: PnpmWorkspaceYaml) => void, order?: 'pre' | 'post'): void => {
    if (order === 'pre') {
      queue.unshift(fn)
      for (const file of getAllFiles()) {
        if (!file.info.readonly)
          file.doc.setContent(file.baseContent)
      }
      for (const item of queue)
        item(facade)
    }
    else {
      queue.push(fn)
      fn(facade)
    }

    if (queueTimer != null)
      clearTimeout(queueTimer)
    queueTimer = setTimeout(() => {
      queueTimer = undefined
      queue.length = 0
      writeAll()
    }, 1000)
  }

  return {
    filepath,
    lastRead: Date.now(),
    ...facade,
    hasQueue: () => queueTimer != null,
    queueChange,
    getFile: (targetPath: string) => {
      const normalizedTarget = normalize(resolve(targetPath))
      return getAllFiles().find(f => f.info.filepath === normalizedTarget)?.info
    },
    getCatalogOwner: (catalogName: string) => resolveCatalogOwner(catalogName).info,
    getSettingOwner: (path: string[]) => resolveSettingOwner(path).info,
    getOwnedCatalogs,
  }
}
