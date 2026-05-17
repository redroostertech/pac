import { Fragment, type ReactNode } from 'react';

/**
 * Tiny markdown renderer scoped to what LLM chat actually emits:
 *
 *   - **bold** / __bold__
 *   - *italic* / _italic_
 *   - `inline code`
 *   - ```fenced code blocks```
 *   - # / ## / ### headings
 *   - - / * bullet lists, 1. numbered lists (single level)
 *   - [text](url) links (open in new tab)
 *   - paragraphs separated by blank lines; single newlines become <br/>
 *
 * Intentionally NOT supported: tables, nested lists, blockquotes, footnotes,
 * task lists, html passthrough. If/when chat output needs them, swap this for
 * react-markdown + remark-gfm (~30KB) instead of growing this file.
 *
 * No dangerouslySetInnerHTML — all output is constructed via React elements,
 * so the renderer is XSS-safe even for content streamed from an LLM.
 */

const INLINE_PATTERN = new RegExp(
  [
    '\\*\\*([^*]+)\\*\\*', // 1: **bold**
    '__([^_]+)__', // 2: __bold__
    '\\*([^*\\s][^*]*?[^*\\s]|\\S)\\*', // 3: *italic*
    '_([^_\\s][^_]*?[^_\\s]|\\S)_', // 4: _italic_
    '`([^`]+)`', // 5: `code`
    '\\[([^\\]]+)\\]\\(([^)]+)\\)', // 6: link text, 7: url
  ].join('|'),
  'g',
);

function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let cursor = 0;
  let key = 0;
  INLINE_PATTERN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_PATTERN.exec(text)) !== null) {
    if (m.index > cursor) out.push(text.slice(cursor, m.index));
    const [, bold1, bold2, italic1, italic2, code, linkText, linkUrl] = m;
    const k = `i-${key++}`;
    if (bold1 || bold2) {
      out.push(<strong key={k}>{bold1 || bold2}</strong>);
    } else if (italic1 || italic2) {
      out.push(<em key={k}>{italic1 || italic2}</em>);
    } else if (code) {
      out.push(
        <code
          key={k}
          className="rounded bg-surface-hover/60 px-1 py-0.5 font-mono text-[0.9em]"
        >
          {code}
        </code>,
      );
    } else if (linkText && linkUrl) {
      out.push(
        <a
          key={k}
          href={linkUrl}
          className="text-accent underline underline-offset-2 hover:text-accent-hover"
          target="_blank"
          rel="noreferrer noopener"
        >
          {linkText}
        </a>,
      );
    }
    cursor = m.index + m[0].length;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

interface BlockProps {
  text: string;
}

export default function MessageMarkdown({ text }: BlockProps) {
  if (!text) return null;
  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // skip closing fence
      blocks.push(
        <pre
          key={`b-${blockKey++}`}
          className="my-2 overflow-x-auto rounded-md border border-border bg-surface/80 p-2 font-mono text-[12px] leading-snug"
        >
          {lang ? (
            <div className="mb-1 text-[10px] uppercase tracking-widest text-fg-subtle">
              {lang}
            </div>
          ) : null}
          <code>{buf.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Heading
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const cls =
        level === 1
          ? 'mt-3 mb-1 text-base font-semibold text-fg'
          : level === 2
          ? 'mt-2 mb-1 text-sm font-semibold text-fg'
          : 'mt-2 mb-1 text-sm font-medium text-fg';
      // Use h3/h4/h5 (chat lives below a recording header; demote markdown
      // levels two steps so we don't compete with the page hierarchy).
      const Tag = (`h${Math.min(level + 2, 6)}` as 'h3' | 'h4' | 'h5');
      blocks.push(
        <Tag key={`b-${blockKey++}`} className={cls}>
          {renderInline(heading[2])}
        </Tag>,
      );
      i++;
      continue;
    }

    // List (single level — bullet or ordered)
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const ordered = line.match(/^\s*\d+\.\s+(.*)$/);
    if (bullet || ordered) {
      const isOrdered = !!ordered;
      const items: string[] = [];
      while (i < lines.length) {
        const b = lines[i].match(/^\s*[-*]\s+(.*)$/);
        const o = lines[i].match(/^\s*\d+\.\s+(.*)$/);
        if (!b && !o) break;
        items.push((b || o)![1]);
        i++;
      }
      const Tag = isOrdered ? 'ol' : 'ul';
      blocks.push(
        <Tag
          key={`b-${blockKey++}`}
          className={
            isOrdered
              ? 'my-1 list-decimal space-y-1 pl-5'
              : 'my-1 list-disc space-y-1 pl-5'
          }
        >
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </Tag>,
      );
      continue;
    }

    // Blank line → paragraph separator
    if (line.trim() === '') {
      i++;
      continue;
    }

    // Paragraph (collect contiguous non-blank, non-block lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].match(/^#{1,3}\s+/) &&
      !lines[i].match(/^\s*[-*]\s+/) &&
      !lines[i].match(/^\s*\d+\.\s+/)
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={`b-${blockKey++}`} className="my-1.5 leading-relaxed">
        {paraLines.map((pl, idx) => (
          <Fragment key={idx}>
            {idx > 0 ? <br /> : null}
            {renderInline(pl)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return <div className="space-y-1">{blocks}</div>;
}
