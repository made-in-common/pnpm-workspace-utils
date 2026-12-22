import type { Alias, Document, Scalar, ToStringOptions, YAMLMap } from 'yaml'
import { isAlias, isMap, isNode, Pair, parseDocument, visit } from 'yaml'

export type PnpmWorkspaceYamlCatalogEntries = Record<string, string>

export interface PnpmWorkspaceYamlGroupedCatalog {
  mode?: 'manual' | 'strict' | 'prefer'
  unused?: 'ignore' | 'prune'
  defaultSaveTarget?: string
  entries?: PnpmWorkspaceYamlCatalogEntries | null
}

export type PnpmWorkspaceYamlCatalog = PnpmWorkspaceYamlCatalogEntries | PnpmWorkspaceYamlGroupedCatalog

export interface PnpmWorkspaceYamlGroupedNamedCatalog {
  unused?: 'ignore' | 'prune'
  entries?: PnpmWorkspaceYamlCatalogEntries | null
}

export type PnpmWorkspaceYamlNamedCatalog = PnpmWorkspaceYamlCatalogEntries | PnpmWorkspaceYamlGroupedNamedCatalog

export interface PnpmWorkspaceYamlGroupedOverrides {
  unused?: 'warn' | 'ignore'
  rules?: Record<string, string> | null
}

export type PnpmWorkspaceYamlOverrides = Record<string, string> | PnpmWorkspaceYamlGroupedOverrides

export type PnpmWorkspaceYamlInclude = Record<string, '*' | string[]>

export interface PnpmWorkspaceYamlSchema {
  packages?: string[]
  overrides?: PnpmWorkspaceYamlOverrides
  catalog?: PnpmWorkspaceYamlCatalog
  catalogs?: Record<string, PnpmWorkspaceYamlNamedCatalog>
  include?: PnpmWorkspaceYamlInclude
}

const GROUPED_CATALOG_MODES = new Set(['manual', 'strict', 'prefer'])
const GROUPED_CATALOG_UNUSED = new Set(['ignore', 'prune'])
const GROUPED_OVERRIDES_UNUSED = new Set(['warn', 'ignore'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isGroupedCatalog(catalog: unknown): catalog is PnpmWorkspaceYamlGroupedCatalog {
  if (!isRecord(catalog))
    return false
  if ('entries' in catalog)
    return catalog.entries === null || isRecord(catalog.entries)
  const keys = Object.keys(catalog)
  if (keys.length === 0)
    return false
  return keys.every((key) => {
    if (key === 'mode')
      return typeof catalog.mode === 'string' && GROUPED_CATALOG_MODES.has(catalog.mode)
    if (key === 'unused')
      return typeof catalog.unused === 'string' && GROUPED_CATALOG_UNUSED.has(catalog.unused)
    if (key === 'defaultSaveTarget')
      return typeof catalog.defaultSaveTarget === 'string'
    return false
  })
}

export function getCatalogEntries(
  catalog: PnpmWorkspaceYamlCatalog | PnpmWorkspaceYamlNamedCatalog | null | undefined,
): PnpmWorkspaceYamlCatalogEntries | undefined {
  if (!isRecord(catalog))
    return undefined
  if (isGroupedCatalog(catalog)) {
    return isRecord(catalog.entries)
      ? catalog.entries as PnpmWorkspaceYamlCatalogEntries
      : undefined
  }
  return catalog as PnpmWorkspaceYamlCatalogEntries
}

export function isGroupedOverrides(overrides: unknown): overrides is PnpmWorkspaceYamlGroupedOverrides {
  if (!isRecord(overrides))
    return false
  if ('rules' in overrides)
    return overrides.rules === null || isRecord(overrides.rules)
  const keys = Object.keys(overrides)
  if (keys.length === 0)
    return false
  return keys.every(key =>
    key === 'unused'
    && typeof overrides.unused === 'string'
    && GROUPED_OVERRIDES_UNUSED.has(overrides.unused),
  )
}

export function getOverridesRules(
  overrides: PnpmWorkspaceYamlOverrides | null | undefined,
): Record<string, string> | undefined {
  if (!isRecord(overrides))
    return undefined
  if (isGroupedOverrides(overrides)) {
    return isRecord(overrides.rules)
      ? overrides.rules as Record<string, string>
      : undefined
  }
  return overrides as Record<string, string>
}

export interface PnpmWorkspaceYaml {
  getDocument: () => Document.Parsed
  setContent: (content: string) => void
  hasChanged: () => boolean
  toJSON: () => PnpmWorkspaceYamlSchema
  toString: (options?: ToStringOptions) => string
  setPath: (path: string[], value: any) => void
  /**
   * Set a package to catalog
   */
  setPackage: (catalog: 'default' | (string & {}), packageName: string, specifier: string) => void
  /**
   * Set a package to catalog only when the version matches, otherwise create a conflicts catalog
   */
  setPackageNoConflicts: (catalog: 'default' | (string & {}), packageName: string, specifier: string) => void
  /**
   * Get all catalogs for a package
   */
  getPackageCatalogs: (packageName: string) => string[]
  /**
   * Check if the specifier has conflicts with the existing specifier in the catalog
   */
  hasSpecifierConflicts: (catalog: 'default' | (string & {}), packageName: string, specifier: string) => {
    conflicts: boolean
    newCatalogName: string
    existingSpecifier?: string
  }
}

/**
 * Parse pnpm workspace yaml content, and return an object to modify the content
 * while preserving the comments, anchor, and alias.
 */
export function parsePnpmWorkspaceYaml(content: string): PnpmWorkspaceYaml {
  let document = parseDocument(content)
  let hasChanged = false

  function setContent(newContent: string): void {
    content = newContent
    document = parseDocument(content)
    hasChanged = false
  }

  function ensureMap(parentPath: string[]): YAMLMap<Scalar.Parsed | string, Scalar.Parsed | string> {
    if (!isMap(document.contents)) {
      const next = document.createNode({})
      copyNodeComments(document.contents, next)
      document.contents = next as any
    }
    let map = document.contents as unknown as YAMLMap<Scalar.Parsed | string, Scalar.Parsed | string>
    for (let i = 0; i < parentPath.length; i++) {
      const subPath = parentPath.slice(0, i + 1)
      const existing = document.getIn(subPath, true)
      if (isMap(existing)) {
        map = existing as unknown as YAMLMap<Scalar.Parsed | string, Scalar.Parsed | string>
        continue
      }
      const next = document.createNode({})
      copyNodeComments(existing, next)
      document.setIn(subPath, next)
      map = next as unknown as YAMLMap<Scalar.Parsed | string, Scalar.Parsed | string>
    }
    return map
  }

  function setPath(path: string[], value: any): void {
    const map = ensureMap(path.slice(0, -1))
    if (map.flow && map.items.length === 0)
      map.flow = false

    const key = path[path.length - 1]
    let pair = map.items.find(i => typeof i.key === 'string'
      ? i.key === key
      : i.key.value === key)
    const keys = map.items.map(i => typeof i.key === 'string'
      ? i.key
      : String(i.key.value))
    if (!pair) {
      let index = 0
      // Find the index to insert with sorted
      for (; index < keys.length; index++) {
        if (keys[index].localeCompare(key) > 0) {
          break
        }
      }
      pair = new Pair(key, value) as any
      map.items.splice(index, 0, pair!)
      hasChanged = true
    }
    else {
      if (isAlias(pair.value)) {
        const alias = findAnchor(document, pair.value)
        if (alias) {
          if (alias.value !== value) {
            alias.value = value
            hasChanged = true
          }
        }
      }
      else {
        if (!pair.value || typeof pair.value === 'string') {
          if (pair.value !== value) {
            pair.value = value
            hasChanged = true
          }
        }
        else {
          if (pair.value.value !== value) {
            pair.value.value = value
            hasChanged = true
          }
        }
      }
    }
  }

  function hasSpecifierConflicts(catalogName: string, packageName: string, specifier: string): {
    conflicts: boolean
    newCatalogName: string
    existingSpecifier?: string
  } {
    const data: PnpmWorkspaceYamlSchema = document.toJSON() || {}
    const useCatalogsDefault = data.catalogs?.default !== undefined
    const entries = catalogName === 'default' && !useCatalogsDefault
      ? getCatalogEntries(data.catalog)
      : getCatalogEntries(data.catalogs?.[catalogName])
    const existingSpecifier = entries && Object.hasOwn(entries, packageName)
      ? entries[packageName]
      : undefined
    if (existingSpecifier === specifier) {
      return {
        conflicts: false,
        newCatalogName: catalogName,
        existingSpecifier,
      }
    }
    if (existingSpecifier) {
      const versionSuffix = normalizeCatalogName(specifier)
      // For default catalog, we need to create a new named catalog
      const newCatalogName = catalogName === 'default'
        ? `conflicts_${packageName}_${versionSuffix}`
        : `conflicts_${catalogName}_${versionSuffix}`

      return {
        conflicts: true,
        existingSpecifier,
        newCatalogName,
      }
    }
    return {
      conflicts: false,
      newCatalogName: catalogName,
    }
  }

  function setPackageNoConflicts(catalogName: string, packageName: string, specifier: string): void {
    const { newCatalogName } = hasSpecifierConflicts(catalogName, packageName, specifier)
    setPackage(newCatalogName, packageName, specifier)
  }

  function setPackage(catalogName: string, packageName: string, specifier: string): void {
    const data: PnpmWorkspaceYamlSchema = document.toJSON() || {}
    const isDefault = catalogName === 'default' && data.catalogs?.default === undefined
    const catalog = isDefault
      ? data.catalog
      : data.catalogs?.[catalogName]
    const basePath = isDefault
      ? ['catalog']
      : ['catalogs', catalogName]
    // Simply set the package in the specified catalog, overriding any existing value
    setPath(
      isGroupedCatalog(catalog)
        ? [...basePath, 'entries', packageName]
        : [...basePath, packageName],
      specifier,
    )
  }

  function getPackageCatalogs(packageName: string): string[] {
    const catalogs: string[] = []
    const data: PnpmWorkspaceYamlSchema = document.toJSON() || {}
    if (data.catalogs) {
      for (const catalog of Object.keys(data.catalogs)) {
        const entries = getCatalogEntries(data.catalogs[catalog])
        if (entries && Object.hasOwn(entries, packageName) && entries[packageName]) {
          catalogs.push(catalog)
        }
      }
    }
    if (data.catalog) {
      const entries = getCatalogEntries(data.catalog)
      if (entries && Object.hasOwn(entries, packageName) && entries[packageName]) {
        catalogs.push('default')
      }
    }
    return catalogs
  }

  return {
    getDocument() {
      return document
    },
    setContent,
    hasChanged: () => hasChanged,
    toJSON: () => document.toJSON(),
    toString: (options?: ToStringOptions) => {
      // guess quote based on the content
      const singleQuote = content.split('\'').length >= content.split('"').length
      return document.toString({
        singleQuote,
        ...options,
      })
    },
    setPath,
    setPackage,
    setPackageNoConflicts,
    getPackageCatalogs,
    hasSpecifierConflicts,
  }
}

function copyNodeComments(from: unknown, to: YAMLMap): void {
  if (!isNode(from))
    return
  if (from.commentBefore)
    to.commentBefore = from.commentBefore
  if (from.comment) {
    to.commentBefore = to.commentBefore
      ? `${to.commentBefore}\n${from.comment}`
      : from.comment
  }
}

function findAnchor(doc: Document, alias: Alias): Scalar<string> | undefined {
  let anchor: Scalar<string> | undefined

  visit(doc, {
    Scalar: (_key, scalar, _path) => {
      if (
        scalar.anchor === alias.source
        && typeof scalar.value === 'string'
      ) {
        anchor = scalar as Scalar<string>
      }
    },
  })

  return anchor
}

function normalizeCatalogName(name: string): string {
  // Convert version specifier to a valid suffix for the catalog name
  // Replace special characters:
  // ^ -> h (hat)
  // ~ -> t (tilde)
  // . -> _ (underscore)
  // < -> l (less than)
  // > -> g (greater than)
  // = -> e (equals)
  // * -> s (star)
  // @ -> a (at)
  // | -> p (pipe)
  // & -> n (and)
  // - -> m (minus)
  // + -> u (plus)
  // space -> _ (underscore)
  return name
    .replace(/\^/g, 'h')
    .replace(/~/g, 't')
    .replace(/\./g, '_')
    .replace(/</g, 'l')
    .replace(/>/g, 'g')
    .replace(/=/g, 'e')
    .replace(/\*/g, 's')
    .replace(/@/g, 'a')
    .replace(/\|/g, 'p')
    .replace(/&/g, 'n')
    .replace(/-/g, 'm')
    .replace(/\+/g, 'u')
    .replace(/\s/g, '_')
}
