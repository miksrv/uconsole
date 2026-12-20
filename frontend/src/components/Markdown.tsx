import React from 'react'

/*
 * A small Markdown renderer for model answers: headings, paragraphs, bold / italic, inline code,
 * fenced code, nested lists, quotes, rules, links and simple tables. It builds React elements (never
 * HTML), so an answer cannot inject markup. It runs again on every streamed token: with `streaming`,
 * a `**` or a backtick still waiting for its partner formats the rest of its block at once.
 */

type Inline = React.ReactNode[]

const LINK = /^\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/

function inline(text: string, streaming: boolean, key = 'i'): Inline {
    const out: Inline = []
    let plain = ''
    let n = 0
    const flush = () => {
        if (plain) {
            out.push(plain)
            plain = ''
        }
    }
    const push = (node: React.ReactNode) => {
        flush()
        out.push(<React.Fragment key={`${key}-${n++}`}>{node}</React.Fragment>)
    }
    let i = 0
    while (i < text.length) {
        const rest = text.slice(i)
        if (rest[0] === '`') {
            const end = text.indexOf('`', i + 1)
            if (end > i) {
                push(<code>{text.slice(i + 1, end)}</code>)
                i = end + 1
                continue
            }
            if (streaming) {
                push(<code>{text.slice(i + 1)}</code>)
                break
            }
        } else if (rest.startsWith('**') || rest.startsWith('__')) {
            const mark = rest.slice(0, 2)
            const end = text.indexOf(mark, i + 2)
            if (end > i + 2) {
                push(<strong>{inline(text.slice(i + 2, end), streaming, `${key}-${n}`)}</strong>)
                i = end + 2
                continue
            }
            if (streaming && end < 0) {
                push(<strong>{inline(text.slice(i + 2), streaming, `${key}-${n}`)}</strong>)
                break
            }
        } else if (rest[0] === '*' && rest[1] && rest[1] !== ' ' && rest[1] !== '*' && !/\w/.test(text[i - 1] ?? '')) {
            // *italic*: the closing star follows a non-space
            let end = text.indexOf('*', i + 1)
            while (end > 0 && text[end - 1] === ' ') {
                end = text.indexOf('*', end + 1)
            }
            if (end > i + 1) {
                push(<em>{inline(text.slice(i + 1, end), streaming, `${key}-${n}`)}</em>)
                i = end + 1
                continue
            }
        } else if (rest[0] === '[') {
            const m = LINK.exec(rest)
            if (m) {
                push(
                    <a
                        href={m[2]}
                        target='_blank'
                        rel='noreferrer'
                    >
                        {m[1]}
                    </a>
                )
                i += m[0].length
                continue
            }
        }
        plain += text[i]
        i++
    }
    flush()
    return out
}

/** Lines of a paragraph keep their breaks: models use single newlines on purpose. */
function lines(textLines: string[], streaming: boolean, key: string): Inline {
    return textLines.flatMap((line, i) => [...(i ? [<br key={`${key}-br${i}`} />] : []), ...inline(line, streaming, `${key}-${i}`)])
}

const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const FENCE = /^\s*```/
const HEADING = /^(#{1,6})\s+(.*)$/
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

interface ListItem {
    indent: number
    ordered: boolean
    start: number
    text: string[]
    children: ListItem[]
}

function renderList(items: ListItem[], streaming: boolean, key: string): React.ReactNode {
    const ordered = items[0].ordered
    const body = items.map((item, i) => (
        <li key={i}>
            {lines(item.text, streaming, `${key}-${i}`)}
            {item.children.length > 0 && renderList(item.children, streaming, `${key}-${i}c`)}
        </li>
    ))
    return ordered ? (
        <ol
            key={key}
            start={items[0].start}
        >
            {body}
        </ol>
    ) : (
        <ul key={key}>{body}</ul>
    )
}

const cells = (row: string) =>
    row
        .trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((c) => c.trim())

// memo: while an answer streams the page draws on every token, and only the growing answer has a new text
export const Markdown = React.memo<{ text: string; streaming?: boolean }>(({ text, streaming = false }) => {
    const src = text.replace(/\r\n?/g, '\n').split('\n')
    const blocks: React.ReactNode[] = []
    let i = 0
    while (i < src.length) {
        const line = src[i]
        const key = `b${blocks.length}`
        if (!line.trim()) {
            i++
            continue
        }
        if (FENCE.test(line)) {
            const code: string[] = []
            i++
            while (i < src.length && !FENCE.test(src[i])) {
                code.push(src[i])
                i++
            }
            i++
            blocks.push(
                <pre key={key}>
                    <code>{code.join('\n')}</code>
                </pre>
            )
            continue
        }
        const heading = HEADING.exec(line)
        if (heading) {
            const Tag = `h${Math.min(heading[1].length + 2, 6)}` as 'h3'
            blocks.push(<Tag key={key}>{inline(heading[2], streaming, key)}</Tag>)
            i++
            continue
        }
        if (RULE.test(line)) {
            blocks.push(<hr key={key} />)
            i++
            continue
        }
        if (line.includes('|') && i + 1 < src.length && TABLE_SEP.test(src[i + 1])) {
            const head = cells(line)
            const rows: string[][] = []
            i += 2
            while (i < src.length && src[i].includes('|') && src[i].trim()) {
                rows.push(cells(src[i]))
                i++
            }
            blocks.push(
                <div
                    key={key}
                    className='md-table'
                >
                    <table>
                        <thead>
                            <tr>
                                {head.map((c, j) => (
                                    <th key={j}>{inline(c, streaming, `${key}-h${j}`)}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r, k) => (
                                <tr key={k}>
                                    {r.map((c, j) => (
                                        <td key={j}>{inline(c, streaming, `${key}-${k}-${j}`)}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )
            continue
        }
        if (/^\s*>/.test(line)) {
            const quote: string[] = []
            while (i < src.length && /^\s*>/.test(src[i])) {
                quote.push(src[i].replace(/^\s*>\s?/, ''))
                i++
            }
            blocks.push(<blockquote key={key}>{lines(quote, streaming, key)}</blockquote>)
            continue
        }
        if (ITEM.test(line)) {
            // a list runs until a blank line followed by something that is not a list item
            const root: ListItem[] = []
            const stack: ListItem[] = []
            while (i < src.length) {
                const m = ITEM.exec(src[i])
                if (m) {
                    const indent = m[1].replace(/\t/g, '    ').length
                    const item: ListItem = {
                        indent,
                        ordered: /\d/.test(m[2]),
                        start: parseInt(m[2], 10) || 1,
                        text: [m[3]],
                        children: []
                    }
                    while (stack.length && stack[stack.length - 1].indent >= indent) {
                        stack.pop()
                    }
                    const parent = stack[stack.length - 1]
                    const siblings = parent ? parent.children : root
                    if (siblings.length && siblings[0].ordered !== item.ordered && !parent) {
                        break
                    }
                    siblings.push(item)
                    stack.push(item)
                    i++
                } else if (src[i].trim() && stack.length && /^\s+/.test(src[i])) {
                    stack[stack.length - 1].text.push(src[i].trim())
                    i++
                } else if (!src[i].trim() && i + 1 < src.length && ITEM.test(src[i + 1])) {
                    i++
                } else {
                    break
                }
            }
            blocks.push(renderList(root, streaming, key))
            continue
        }
        const para: string[] = []
        while (
            i < src.length &&
            src[i].trim() &&
            !FENCE.test(src[i]) &&
            !HEADING.test(src[i]) &&
            !ITEM.test(src[i]) &&
            !RULE.test(src[i]) &&
            !/^\s*>/.test(src[i])
        ) {
            para.push(src[i])
            i++
        }
        if (!para.length) {
            // a line no rule took: show it as it is
            para.push(src[i])
            i++
        }
        blocks.push(<p key={key}>{lines(para, streaming, key)}</p>)
    }
    return <div className='md'>{blocks}</div>
})
Markdown.displayName = 'Markdown'
