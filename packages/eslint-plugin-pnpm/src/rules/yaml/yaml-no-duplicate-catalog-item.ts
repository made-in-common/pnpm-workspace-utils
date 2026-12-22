import type { Scalar as YAMLScalar } from 'yaml'
import { createEslintRule } from '../../utils/create'
import { getWorkspaceOwnedCatalogs, getWorkspaceYamlTarget } from '../../utils/workspace'

export const RULE_NAME = 'yaml-no-duplicate-catalog-item'
export type MessageIds = 'duplicateCatalogItem'
export type Options = [
  {
    allow?: string[]
    checkDuplicates?: 'name-only' | 'exact-version'
  },
]

export default createEslintRule<Options, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow duplicate catalog items in `pnpm-workspace.yaml`',
    },
    fixable: 'code',
    schema: [
      {
        type: 'object',
        properties: {
          allow: {
            type: 'array',
            items: { type: 'string' },
          },
          checkDuplicates: {
            type: 'string',
            enum: ['name-only', 'exact-version'],
            description: 'Determines what constitutes a duplicate: "name-only" errors on any duplicate package name, "exact-version" only errors on identical version strings',
            default: 'name-only',
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      duplicateCatalogItem: 'Catalog item "{{name}}" with version "{{version}}" is already defined in the "{{existingCatalog}}" catalog. You may want to remove one of them.',
    },
  },
  defaultOptions: [{}],
  create(context, [options = {}]) {
    const target = getWorkspaceYamlTarget(context)
    if (!target)
      return {}

    const { workspace, file } = target
    if (workspace.hasChanged() || workspace.hasQueue())
      return {}

    const { allow = [], checkDuplicates = 'name-only' } = options

    file.setContent(context.sourceCode.text)
    const exists = new Map<string, { catalog: string, version: string }>()
    const catalogs = getWorkspaceOwnedCatalogs(workspace, file)
    const doc = file.getDocument()

    for (const { name: catalog, entries, pathPrefix, owner } of catalogs) {
      if (!entries)
        continue

      for (const [key, version] of Object.entries(entries)) {
        if (allow.includes(key))
          continue

        const existing = exists.get(key)
        if (existing) {
          // Determine if this is a duplicate based on the check mode
          const isDuplicate = checkDuplicates === 'name-only'
            ? true // Any duplicate package name is an error
            : existing.version === version // Only identical versions are errors

          if (isDuplicate && owner.filepath === file.filepath) {
            const node = doc.getIn([...pathPrefix, key], true)! as YAMLScalar
            const start = context.sourceCode.getLocFromIndex(node.range![0])
            const end = context.sourceCode.getLocFromIndex(node.range![1])
            context.report({
              loc: {
                start,
                end,
              },
              messageId: 'duplicateCatalogItem',
              data: {
                name: key,
                version: String(version),
                currentCatalog: catalog,
                existingCatalog: existing.catalog,
              },
            })
          }
        }
        else {
          exists.set(key, {
            catalog,
            version: String(version),
          })
        }
      }
    }

    return {}
  },
})
