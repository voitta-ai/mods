import type { EngineInterface, Register } from 'claude-code'

// The most rows one read of the session answers.
const PAGE = 4096
// A PR or issue URL. Groups: the repo's address, the number.
const ISSUE_URL = /(https?:\/\/[\w.:-]+\/[\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)/g
// A Jira ticket's URL. Groups: the address before the key, the key's project.
const JIRA_URL = /(https?:\/\/[^\s"'\\<>()|]+\/browse\/)([A-Z][A-Z0-9]+)-\d+/g
// A quick look for either kind of ref, before anything is read.
const MAYBE_REF = /#\d|[A-Z]-\d/
// Finds the given parts in a reply's markdown, past what comes first here.
const finder = (...parts: RegExp[]) => {
  const retval = new RegExp(
    [
      /(?<fence>`{3,}|~{3,})[\s\S]*?(?:\k<fence>|$)/, // a fenced block
      /(?<ticks>`+)(?<code>[^\n]*?[^`\n])\k<ticks>(?!`)/, // inline code
      /\[(?:[^[\]\n]|\[[^\]\n]*\])*\]\([^)\n]*\)/, // a link
      /https?:\/\/\S+/, // a bare URL
      ...parts,
    ]
      .map(part => part.source)
      .join('|'),
    'g',
  )
  return retval
}
const REF = finder(
  /(?<![\w&#\\])#\d+\b/, // #123, but not the engine's own acme/app#123
  /(?<![\w/-])(?<project>[A-Z][A-Z0-9]+)-\d+(?![\w-])/, // PROJ-123
)
// A whole word that could be a path, less the full stop of its sentence.
const WORD = finder(/(?<![\w.@+~/#-])(?<word>[\w.@+~/-]*[\w@+~/-])(?![\w@+~/#-])/)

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
  const retval = text.replace(REF, (token: string, _fence, _ticks, _code, project?: string) => {
    const [href, ...others] = shown.get(project ?? token)?.values() ?? []
    const isKnown = href !== undefined && others.length === 0
    const link = isKnown ? `[${token}](${href}${project === undefined ? '' : token})` : token
    return link
  })
  return retval
}

// The conversation being read, the last row read, and the read under way.
let session: string | undefined
let last: string | undefined
let reading: Promise<void> | undefined

// Notes the rows added since the last read: prompts, replies, tool calls and
// their results. Replies drawn together share one read.
const read = ($: EngineInterface) => {
  reading ??= (async () => {
    const id = await $.session.id()
    if (id !== session) {
      // A /clear or a /resume swaps the conversation and keeps this module.
      shown.clear()
      session = id
      last = undefined
    }
    let rows = await $.session.messages(last === undefined ? { last: PAGE } : { after: last })
    if ('deny' in rows) {
      // The last row read is gone: a compaction or a rewind.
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

// The text with a link on each folder it names, and on each file it names
// after a folder that holds it: "They are in ~/parts/: BOM.md, ...". The last
// such folder wins. A folder's address ends in a slash.
const withPaths = async ($: EngineInterface, text: string, cwd: string) => {
  const home = (await $.env.get('HOME')) ?? '~'
  const folders: string[] = []
  const links = new Set<string>()

  // A folder must be written with a slash. A file must be in a folder named
  // before it, and have a dot in its name.
  const find = async (word: string) => {
    const isPath = /\/.*\w|\w.*\//.test(word)
    const places = /^~?\//.test(word)
      ? [word.replace(/^~/, home)]
      : [...folders.map(folder => folder + word), `${cwd}/${word}`]
    const isWorthALook = isPath || (word.includes('.') && folders.length > 0)
    let retval: string | undefined
    for (const place of isWorthALook ? places : []) {
      const stat = await $.fs.stat(place).catch(() => undefined)
      if (stat?.kind === 'dir' && isPath) {
        retval = place.replace(/\/*$/, '/')
        folders.unshift(retval)
        break
      }
      if (stat?.kind === 'file' && folders.some(folder => place.startsWith(folder))) {
        retval = place
        break
      }
    }
    return retval
  }

  let drawn = ''
  let end = 0
  for (const { 0: token, index, groups } of text.matchAll(WORD)) {
    const path = await find(groups?.word ?? groups?.code ?? '')
    if (path !== undefined) {
      const escaped = encodeURI(path).replace(/[?#()]/g, c => `%${c.charCodeAt(0).toString(16)}`)
      links.add(`file://${escaped}`)
      drawn += `${text.slice(end, index)}[${token}](file://${escaped})`
      end = index + token.length
    }
  }
  const retval = { text: drawn + text.slice(end), links: [...links] }
  return retval
}

// What each reply was found to name, by working folder and text. A scroll draws a
// reply over and over, and each look at the disk is a round trip.
// shortcut: a file made after its reply was drawn stays plain until the mod
// reloads. Drop old entries if that is missed.
const found = new Map<string, Awaited<ReturnType<typeof withPaths>>>()

// The pane that lists a folder. Its title is the folder, so nothing else has to
// remember which one it shows.
const FOLDER_PANE = 'issue-links-folder'
// shortcut: the pane draws this many rows and says how many it left out. At 1,400
// rows, a held arrow key outruns the highlight, and keys read together skip the
// hook below and scroll. Draw only the rows in view if big folders matter.
const MOST_ROWS = 1000
// In a pane, the arrows scroll a list that does not fit. In this one they move
// the highlight, whatever fits.
const WALK: Record<string, string> = {
  'pane:scrollUp': 'abovePrompt:previous',
  'pane:scrollDown': 'abovePrompt:next',
}

// Shows a folder in the pane, with the highlight on the way up, or on the folder
// just left.
const browse = async ($: EngineInterface, folder: string, row = `${folder}..`) => {
  await $.ui.open({ id: FOLDER_PANE, title: folder, focus: true, closeOnEscape: true })
  await $.ui.focus({ requestId: FOLDER_PANE, key: row })
}

// The paths in a folder. One that is a folder, or a link to one, ends in a slash.
const list = async ($: EngineInterface, folder: string) => {
  const entries = await $.fs.list(folder)
  const retval = await Promise.all(
    entries.map(async ({ name, kind, isLink }) => {
      const path = folder + name
      const target = isLink ? await $.fs.stat(path).catch(() => undefined) : undefined
      const place = (target?.kind ?? kind) === 'dir' ? `${path}/` : path
      return place
    }),
  )
  return retval
}

// Opens a folder in the pane, and a file in a cmux tab, which draws Markdown
// formatted.
const open = async ($: EngineInterface, path: string) => {
  if (path.endsWith('/')) {
    await browse($, path)
    return
  }
  // A tab keeps the workspace id it started with when it moves to another.
  // Without one, cmux finds the tab by its own id.
  const { exitCode, stderr } = await $.process
    .run(['cmux', 'open', path, '--focus', 'true'], { env: { CMUX_WORKSPACE_ID: '' } })
    .catch((error: Error) => ({ exitCode: 1, stderr: error.message }))
  if (exitCode !== 0) {
    $.ui.toast(`Could not open ${path}: ${stderr.trim()}`)
  }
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
    const isInCmux = e.surface === 'terminal' && (await $.env.get('CMUX_SURFACE_ID')) !== undefined
    let paths: Awaited<ReturnType<typeof withPaths>> | undefined
    if (isInCmux && !e.props.isSummary) {
      const cwd = await $.session.cwd()
      const key = `${cwd}\n${text}`
      paths = found.get(key) ?? (await withPaths($, text, cwd))
      if (!next.signal.aborted) {
        found.set(key, paths)
      }
    }
    if (paths === undefined || paths.links.length === 0) {
      const retval = await next({ ...e, props: { ...e.props, text } })
      return retval
    }
    // A click can only be answered on markdown the mod draws itself, so this
    // reply is drawn here, as Claude Code draws one.
    const { Box, Markdown, Text } = $.ui.resolve(e)
    const retval = (
      <Box>
        <Text color="text">{e.props.isFirstOfReply ? '\u23fa ' : '  '}</Text>
        <Markdown
          key="reply"
          text={paths.text}
          pressableLinks={paths.links}
          onLinkPress={link => open($, decodeURIComponent(new URL(link.href).pathname))}
        />
      </Box>
    )
    return retval
  })

  on('ui.key', { component: 'Pane', requestId: FOLDER_PANE }, async ($, e, next) => {
    const action = WALK[e.action ?? '']
    const retval = await next(action === undefined ? e : { ...e, action })
    return retval
  })

  on('ui.render', { component: 'Pane', requestId: FOLDER_PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const folder = e.props.title
    const parent = folder.replace(/[^/]+\/$/, '')
    let paths: string[] = []
    let problem: string | undefined
    try {
      paths = await list($, folder)
    } catch (error) {
      problem = String(error).replace(/^.* failed: /, 'Could not read this folder: ')
    }
    const retval = (
      <Box flexDirection="column">
        <Text dimColor wrap="truncate-start">
          {folder}
        </Text>
        {paths.length > MOST_ROWS && (
          <Text dimColor>{`Only the first ${MOST_ROWS} of ${paths.length} names are here.`}</Text>
        )}
        <Box flexDirection="column" overflowY="scroll">
          <Button key={`${folder}..`} plain autoFocus hotkey="^" onPress={() => browse($, parent, folder)}>
            ..
          </Button>
          {problem !== undefined && <Text color="error">{problem}</Text>}
          {paths.slice(0, MOST_ROWS).map(path => (
            <Button key={path} plain onPress={() => open($, path)}>
              {path.slice(folder.length)}
            </Button>
          ))}
        </Box>
      </Box>
    )
    return retval
  })
}
