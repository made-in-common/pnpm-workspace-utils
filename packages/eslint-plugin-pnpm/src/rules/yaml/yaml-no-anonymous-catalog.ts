import { getCatalogEntries, isGroupedCatalog } from 'pnpm-workspace-yaml'
import { isMap, isScalar } from 'yaml'
import { createEslintRule } from '../../utils/create'
import { getWorkspaceYamlTarget } from '../../utils/workspace'

export const RULE_NAME = 'yaml-no-anonymous-catalog'
export type MessageIds = 'unexpectedAnonymousCatalog'
export type Options = []

export default createEslintRule<Options, MessageIds>({
  name: RULE_NAME,
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow the anonymous `catalog:` in `pnpm-workspace.yaml` in favor of named catalogs',
    },
    schema: [],
    messages: {
      unexpectedAnonymousCatalog: 'Avoid the anonymous `catalog:`. Use a named catalog (`catalogs: <name>:`) instead.',
    },
  },
  defaultOptions: [],
  create(context) {
    const target = getWorkspaceYamlTarget(context)
    if (!target)
      return {}

    const { workspace, file } = target
    if (workspace.hasChanged() || workspace.hasQueue())
      return {}

    file.setContent(context.sourceCode.text)

    const contents = file.getDocument().contents
    if (!isMap(contents))
      return {}

    // Report on the key node so the error points at `catalog:` rather than the
    // whole block. An empty `catalog:` is still flagged - it's the wrong syntax,
    // except for a settings-only grouped `catalog:` (`mode`, `unused`, etc.)
    // with no entries.
    const catalogPair = contents.items.find(item => isScalar(item.key) && item.key.value === 'catalog')
    if (!catalogPair || !isScalar(catalogPair.key) || !catalogPair.key.range)
      return {}

    const parsed = file.toJSON() || {}
    let reportKey = catalogPair.key

    if (isGroupedCatalog(parsed.catalog)) {
      const entries = getCatalogEntries(parsed.catalog)
      const hasEntries = !!entries && Object.keys(entries).length > 0
      const hasSettings = Object.keys(parsed.catalog).some(k => k !== 'entries')
      if (!hasEntries && hasSettings)
        return {}

      if (hasSettings && isMap(catalogPair.value)) {
        const entriesKey = catalogPair.value.items.find(item => isScalar(item.key) && item.key.value === 'entries')?.key
        if (isScalar(entriesKey) && entriesKey.range)
          reportKey = entriesKey
      }
    }

    context.report({
      loc: {
        start: context.sourceCode.getLocFromIndex(reportKey.range[0]),
        end: context.sourceCode.getLocFromIndex(reportKey.range[1]),
      },
      messageId: 'unexpectedAnonymousCatalog',
    })

    return {}
  },
})
