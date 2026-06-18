import regexEscape from 'escape-string-regexp'
import type { ParsedConfig } from '../../config/index.ts'
import type { findPullRequests } from '../find-pull-requests/index.ts'
import { renderTemplate } from './render-template/index.ts'
import { resolvePullRequestVersionIncrement } from './resolve-version-increment.ts'

type Pr = Awaited<ReturnType<typeof findPullRequests>>['pullRequests'][number]

const bumpSymbols = {
  major: '▲',
  minor: '▴',
  patch: '•',
} as const

export const pullRequestToString = (params: {
  pullRequests: Pr[]
  config: Pick<
    ParsedConfig,
    'categories' | 'change-template' | 'change-title-escapes'
  >
}) => {
  const shouldResolveBumpSymbol =
    params.config['change-template'].includes('$BUMP_SYMBOL')

  return params.pullRequests
    .map((pullRequest) => {
      let pullAuthor = 'ghost'
      if (pullRequest.author) {
        pullAuthor =
          pullRequest.author.__typename &&
          pullRequest.author.__typename === 'Bot'
            ? `[${pullRequest.author.login}[bot]](${pullRequest.author.url})`
            : pullRequest.author.login
      }

      const versionIncrement = shouldResolveBumpSymbol
        ? resolvePullRequestVersionIncrement({
            pullRequest,
            config: params.config,
          })
        : undefined

      return renderTemplate({
        template: params.config['change-template'],
        object: {
          $TITLE: escapeTitle({
            title: pullRequest.title,
            escapes: params.config['change-title-escapes'],
          }),
          $NUMBER: pullRequest.number.toString(),
          $AUTHOR: pullAuthor,
          $BODY: pullRequest.body,
          $URL: pullRequest.url,
          $BASE_REF_NAME: pullRequest.baseRefName,
          $HEAD_REF_NAME: pullRequest.headRefName,
          $BUMP_SYMBOL: versionIncrement ? bumpSymbols[versionIncrement] : '',
        },
      })
    })
    .join('\n')
}

const escapeTitle = (params: {
  title: Pr['title']
  escapes: ParsedConfig['change-title-escapes']
}) =>
  // If config['change-title-escapes'] contains backticks, then they will be escaped along with content contained inside backticks
  // If not, the entire backtick block is matched so that it will become a markdown code block without escaping any of its content
  params.title.replace(
    new RegExp(`[${regexEscape(params.escapes || '')}]|\`.*?\``, 'g'),
    (match: string) => {
      if (match.length > 1) return match
      if (match === '@' || match === '#') return `${match}<!---->`
      return `\\${match}`
    },
  )
