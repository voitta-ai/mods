import type { EngineInterface, Register } from 'claude-code'

// The most rows one read of the session answers.
const PAGE = 4096
// A PR or issue URL. Groups: the repo's address, the number.
const ISSUE_URL = /(https?:\/\/[\w.:-]+\/[\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)/g
// A Jira ticket's URL. Groups: the address before the key, the key's project.
const JIRA_URL = /(https?:\/\/[^\s"'\\<>()|]+\/browse\/)([A-Z][A-Z0-9]+)-\d+/g
// A quick look for either kind of ref, before anything is read.
const MAYBE_REF = /#\d|[A-Z]-\d/
// A reply's markdown: first what stays as written, then the two kinds of ref.
const TOKEN = new RegExp(
  [
    /(?<fence>`{3,}|~{3,})[\s\S]*?(?:\k<fence>|$)/, // a fenced block
    /(?<ticks>`+)[^\n]*?[^`\n]\k<ticks>(?!`)/, // inline code
    /\[(?:[^[\]\n]|\[[^\]\n]*\])*\]\([^)\n]*\)/, // a link
    /https?:\/\/\S+/, // a bare URL
    /(?<![\w&#])#\d+\b/, // #123, but not the engine's own acme/app#123
    /(?<![\w/-])(?<project>[A-Z][A-Z0-9]+)-\d+(?![\w-])/, // PROJ-123
  ]
    .map(part => part.source)
    .join('|'),
  'g',
)

// Where the session has shown each "#123" and each Jira project: the address
// to link to, by repo or by Jira site. A reload empties this and the next
// drawing reads the session again.
const shown = new Map<string, Map<string, string>>()

const note = (text: string) => {
  const add = (key: string, place: string, href: string) => {
    const places = shown.get(key) ?? new Map<string, string>()
    shown.set(key, places.set(place.toLowerCase(), href))
  }
  for (const [href, repo = '', n = ''] of text.matchAll(ISSUE_URL)) {
    add(`#${n}`, repo, href)
  }
  for (const [, site = '', project = ''] of text.matchAll(JIRA_URL)) {
    add(project, site, site)
  }
}

// The text with each ref made a markdown link, where the session has shown it
// in exactly one place. A number shown in two repos could mean either, and a
// wrong link looks just like a right one, so those stay plain.
const linked = (text: string) => {
  const retval = text.replace(TOKEN, (token: string, _fence, _ticks, project?: string) => {
    const [href, ...others] = shown.get(project ?? token)?.values() ?? []
    const isKnown = href !== undefined && others.length === 0
    const link = isKnown ? `[${token}](${href}${project === undefined ? '' : token})` : token
    return link
  })
  return retval
}

// The last row read, and the read under way.
let last: string | undefined
let reading: Promise<void> | undefined

// Notes the rows added since the last read: prompts, replies, tool calls and
// their results. Replies drawn together share one read.
const read = ($: EngineInterface) => {
  reading ??= (async () => {
    let rows = await $.session.messages(last === undefined ? { last: PAGE } : { after: last })
    if ('deny' in rows) {
      // The last row read is gone: a compaction, a rewind or a /clear.
      rows = await $.session.messages({ last: PAGE })
    }
    if (!('deny' in rows)) {
      note(JSON.stringify(rows))
      last = rows.at(-1)?.uuid ?? last
    }
  })().finally(() => {
    reading = undefined
  })
  const retval = reading
  return retval
}

export const register: Register = on => {
  // Only the drawing changes: the stored reply, and what /copy takes, stay as
  // Claude wrote them.
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    let text = e.props.text
    if (MAYBE_REF.test(text)) {
      await read($)
      note(text)
      text = linked(text)
    }
    const retval = await next({ ...e, props: { ...e.props, text } })
    return retval
  })
}
