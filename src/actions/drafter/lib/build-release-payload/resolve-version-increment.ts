import * as core from '@actions/core'
import type { ReleaseType } from 'semver'
import {
  filterPullRequestsByPreCategories,
  getChangelogCategories,
  getVersionResolverCategories,
  matchesCategory,
} from '../../common/category-matching.ts'
import type { ParsedConfig } from '../../config/index.ts'
import type { findPullRequests } from '../find-pull-requests/index.ts'

const priorityMap = {
  patch: 1,
  minor: 2,
  major: 3,
} as const
type Priority = number
type VersionIncrement = keyof typeof priorityMap

type PullRequest = Awaited<
  ReturnType<typeof findPullRequests>
>['pullRequests'][number]
type IncrementCategory = Extract<
  ParsedConfig['categories'][number],
  { 'semver-increment': VersionIncrement }
>

const getVersionIncrement = (
  priority: Priority,
): VersionIncrement | undefined =>
  Object.entries(priorityMap).find(
    ([, configuredPriority]) => configuredPriority === priority,
  )?.[0] as VersionIncrement | undefined

const getPullRequestPriority = (params: {
  pullRequest: PullRequest
  categories: IncrementCategory[]
}) => {
  const { pullRequest, categories } = params
  let highestPriority: Priority | undefined

  for (const category of categories) {
    if (category.when.length === 0 || !matchesCategory(category, pullRequest)) {
      continue
    }

    highestPriority = Math.max(
      highestPriority ?? 0,
      priorityMap[category['semver-increment']],
    )

    if (category.exclusive) {
      break
    }
  }

  return highestPriority
}

/**
 * Returns the highest explicitly configured version increment contributed by a
 * pull request. Empty `when` fallback categories are intentionally ignored
 * because they do not identify a specific change as the reason for a bump.
 */
export const resolvePullRequestVersionIncrement = (params: {
  pullRequest: PullRequest
  config: Pick<ParsedConfig, 'categories'>
}): VersionIncrement | undefined => {
  const { pullRequest, config } = params

  if (
    filterPullRequestsByPreCategories([pullRequest], config.categories)
      .length === 0
  ) {
    return undefined
  }

  const priority = Math.max(
    getPullRequestPriority({
      pullRequest,
      categories: getChangelogCategories(config.categories),
    }) ?? 0,
    getPullRequestPriority({
      pullRequest,
      categories: getVersionResolverCategories(config.categories),
    }) ?? 0,
  )

  return getVersionIncrement(priority)
}

const getHighestPriority = (params: {
  pullRequests: PullRequest[]
  categories: IncrementCategory[]
  emptyWhenBehavior: 'fallback' | 'uncategorized'
}) => {
  const { pullRequests, categories, emptyWhenBehavior } = params
  const emptyWhenCategory = categories.find(
    (category) => category.when.length === 0,
  )
  const matchedPullRequests = new Set<PullRequest>()
  let highestPriority: Priority | undefined
  let remainingPullRequests = [...pullRequests]

  for (const category of categories) {
    if (category.when.length === 0) {
      continue
    }

    const matchingPullRequests = remainingPullRequests.filter((pullRequest) =>
      matchesCategory(category, pullRequest),
    )
    if (matchingPullRequests.length === 0) {
      continue
    }

    highestPriority = Math.max(
      highestPriority ?? 0,
      priorityMap[category['semver-increment']],
    )

    for (const pullRequest of matchingPullRequests) {
      matchedPullRequests.add(pullRequest)
    }

    if (category.exclusive) {
      const matchedPullRequestsSet = new Set(matchingPullRequests)
      remainingPullRequests = remainingPullRequests.filter(
        (pullRequest) => !matchedPullRequestsSet.has(pullRequest),
      )
    }
  }

  if (!emptyWhenCategory) {
    return highestPriority
  }

  // Version-resolver categories treat an empty `when` as the default fallback.
  if (emptyWhenBehavior === 'fallback') {
    return highestPriority ?? priorityMap[emptyWhenCategory['semver-increment']]
  }

  // Changelog categories only apply their empty `when` bucket to still-unmatched PRs.
  const hasUncategorizedPullRequests = pullRequests.some(
    (pullRequest) => !matchedPullRequests.has(pullRequest),
  )
  if (!hasUncategorizedPullRequests) {
    return highestPriority
  }

  return Math.max(
    highestPriority ?? 0,
    priorityMap[emptyWhenCategory['semver-increment']],
  )
}

export const resolveVersionKeyIncrement = (params: {
  pullRequests: Awaited<ReturnType<typeof findPullRequests>>['pullRequests']
  config: Pick<
    ParsedConfig,
    'categories' | 'prerelease' | 'prerelease-identifier'
  >
}): ReleaseType => {
  const { pullRequests, config } = params

  const filteredPullRequests = filterPullRequestsByPreCategories(
    pullRequests,
    config.categories,
  )
  // Changelog categories contribute only for PRs that end up assigned to them.
  const changelogPriority = getHighestPriority({
    pullRequests: filteredPullRequests,
    categories: getChangelogCategories(config.categories),
    emptyWhenBehavior: 'uncategorized',
  })
  // Version-resolver categories contribute from their own matches plus fallback.
  const versionResolverPriority =
    getHighestPriority({
      pullRequests: filteredPullRequests,
      categories: getVersionResolverCategories(config.categories),
      emptyWhenBehavior: 'fallback',
    }) ?? priorityMap.patch
  // The resolved version follows the most severe increment contributed by either category type.
  const resolvedPriority = Math.max(
    changelogPriority ?? 0,
    versionResolverPriority,
  )
  const versionKey = getVersionIncrement(resolvedPriority) as VersionIncrement

  core.debug(`versionKey: ${versionKey}`)

  let versionKeyIncrement: ReleaseType = versionKey

  const shouldIncrementAsPrerelease =
    config.prerelease && config['prerelease-identifier']

  if (shouldIncrementAsPrerelease) {
    versionKeyIncrement = `pre${versionKeyIncrement}`
  }

  core.info(
    `Version increment: ${versionKeyIncrement}${!versionKey ? ' (default)' : ''}`,
  )

  return versionKeyIncrement
}
