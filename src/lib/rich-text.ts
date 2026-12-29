/**
 * The little formatting a service's description can have. It is stored as it is typed: `**bold**`, `*italic*`, lines that start
 * with "- " or "1. ", and `[words](https://…)`. `parseRich` reads it into a small tree that FormattedText.astro (public pages)
 * and `FormattedText` (the dashboard) turn into real elements: nothing here makes HTML. What isn't complete stays as typed.
 *
 * Browser-safe, pure, and linear in the length of the text. `plainText` is the same text as plain words.
 */

export type Inline = string | {type: 'bold' | 'italic'; children: Inline[]} | {type: 'link'; href: string; children: Inline[]};
export type Block = {type: 'text'; children: Inline[]} | {type: 'list'; ordered: boolean; items: Inline[][]};

/** A booking page shows this many paragraphs. */
export const SHOWN_PARAGRAPHS = 6;

/** Every link in an owner's text: it opens beside the booking, says nothing about where it came from, and isn't followed by search engines. */
export const LINK_ATTRS = {target: '_blank', rel: 'noopener noreferrer nofollow'} as const;

const BULLET = /^ *-[ \t]+(?=\S)/;
const NUMBER = /^ *(\d{1,3})\.[ \t]+(?=\S)/;

/** Its paragraphs (a blank line between them) and lists, in order. `paragraphs`: what comes after that many is left out. */
export function parseRich(text: string, paragraphs = Infinity): Block[] {
  const blocks: Block[] = [];
  let lines: string[] = [];
  let count = 0;
  /** The list the next item goes in: blank lines between items don't end it, another line does. */
  let list = null as Extract<Block, {type: 'list'}> | null;
  const endParagraph = () => {
    const words = lines.join('\n').trim();
    lines = [];
    if (words && ++count <= paragraphs) blocks.push({type: 'text', children: parseInline(words)});
  };
  for (const line of text.split('\n')) {
    if (!line.trim()) {
      endParagraph();
      continue;
    }
    const number = NUMBER.exec(line);
    // "1. " starts one; after that "1. " again or the next number. "3. May" in a sentence is a date.
    const ordered: boolean = Boolean(number && (Number(number[1]) === 1 || (list?.ordered && Number(number[1]) === list.items.length + 1)));
    const marker = ordered ? number : BULLET.exec(line);
    if (!marker) {
      list = null;
      lines.push(line);
      continue;
    }
    endParagraph();
    if (count > paragraphs) break;
    if (!list || list.ordered !== ordered) blocks.push((list = {type: 'list', ordered, items: []}));
    list.items.push(parseInline(line.slice(marker[0].length).trim()));
  }
  endParagraph();
  return blocks;
}

/** The address as a link may have it, or null: only https (without a name and password in it) and mailto. */
export function safeHref(raw: string): string | null {
  if (!/^(?:https:\/\/|mailto:)[^\s]/i.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === 'mailto:') return url.href;
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

type Mark = 'bold' | 'italic';
const STARS: Record<Mark, string> = {bold: '**', italic: '*'};
/** A mark is typed text until something closes it: then `to` is where. */
type Token = string | {mark: Mark; to: number} | Exclude<Inline, string>;

// A link (its address may have pairs of brackets in it), or a run of stars. Neither can start inside a failed try of another.
const TOKENS = /\[([^[\]\n]+)\]\(([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)|\*+/g;
const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
const isDigit = (char: string | undefined) => char !== undefined && char >= '0' && char <= '9';

function parseInline(text: string): Inline[] {
  const tokens: Token[] = [];
  /** At most one of each mark is open, so the tree is never deep. */
  let open: {mark: Mark; at: number}[] = [];

  const close = (mark: Mark) => {
    const k = open.findIndex(o => o.mark === mark);
    let {at} = open[k]!;
    const above = open[k + 1];
    if (above?.at === at + 1) {
      // `***a** b*`: which of the two came first is only known now.
      tokens[at] = {mark: above.mark, to: -1};
      open = [...open.slice(0, k), {mark: above.mark, at}];
      at += 1;
    } else open = open.slice(0, k);
    tokens[at] = {mark, to: tokens.length};
    tokens.push({mark, to: -1});
  };

  let from = 0;
  for (const match of text.matchAll(TOKENS)) {
    const [raw, label, address] = match;
    if (match.index > from) tokens.push(text.slice(from, match.index));
    from = match.index + raw.length;
    if (label !== undefined) {
      const href = label.trim() ? safeHref(address!) : null;
      tokens.push(href ? {type: 'link', href, children: parseInline(label)} : raw);
      continue;
    }
    const before = text[match.index - 1];
    const after = text[from];
    // "2*3*4" is a sum.
    if (raw.length > 3 || (isDigit(before) && isDigit(after))) {
      tokens.push(raw);
      continue;
    }
    let marks: Mark[] = raw.length === 1 ? ['italic'] : raw.length === 2 ? ['bold'] : ['bold', 'italic'];
    if (!isSpace(before)) {
      for (const {mark} of [...open].reverse()) {
        if (!marks.includes(mark)) continue;
        close(mark);
        marks = marks.filter(m => m !== mark);
      }
    }
    for (const mark of marks) {
      if (isSpace(after)) {
        tokens.push(STARS[mark]);
        continue;
      }
      open = [...open.filter(o => o.mark !== mark), {mark, at: tokens.length}];
      tokens.push({mark, to: -1});
    }
  }
  if (from < text.length) tokens.push(text.slice(from));

  const build = (start: number, end: number): Inline[] => {
    const nodes: Inline[] = [];
    let words: string[] = [];
    const endWords = () => {
      if (words.length) nodes.push(words.join(''));
      words = [];
    };
    for (let i = start; i < end; i++) {
      const token = tokens[i]!;
      if (typeof token === 'string') words.push(token);
      else if ('mark' in token) {
        if (token.to < 0) {
          words.push(STARS[token.mark]);
          continue;
        }
        endWords();
        nodes.push({type: token.mark, children: build(i + 1, token.to)});
        i = token.to;
      } else {
        endWords();
        nodes.push(token);
      }
    }
    endWords();
    return nodes;
  };
  return build(0, tokens.length);
}

/* ---------------------------- as plain words ---------------------------- */

const words = (nodes: readonly Inline[]): string => nodes.map(n => (typeof n === 'string' ? n : words(n.children))).join('');
const isPlain = (block: Block) => block.type === 'text' && block.children.every(n => typeof n === 'string');

/**
 * The text without its marks, for a list, a search engine or an email; at most `max` characters. Cut here, never before: half a
 * link can't be read. A text without marks is given back as it is.
 */
export function plainText(text: string, max = Infinity): string {
  const blocks = /[*[]|^ *(?:-|1\.)[ \t]/m.test(text) ? parseRich(text) : [];
  const plain = blocks.every(isPlain)
    ? text
    : blocks.map(b => (b.type === 'text' ? words(b.children) : b.items.map((item, i) => `${b.ordered ? `${i + 1}.` : '•'} ${words(item)}`).join('\n'))).join('\n');
  if (plain.length <= max) return plain;
  // By whole characters, as Postgres' left() does: never half an emoji.
  return [...plain.slice(0, max * 2)].slice(0, max).join('');
}

/* ------------------------------- writing ------------------------------- */

/** A text and what is selected in it. */
export interface Edited {
  text: string;
  start: number;
  end: number;
}

const splice = ({text, start, end}: Edited, by: string): Edited => ({text: text.slice(0, start) + by + text.slice(end), start, end: start + by.length});
const MARKER = /^ *(?:-|\d{1,3}\.)[ \t]+/;

/** The marks at both ends of it: `**x**` has bold, `***x***` both. */
const hasMark = (stars: number, mark: Mark) => stars === 3 || stars === STARS[mark].length;
const starsAround = (left: string, right: string) => Math.min(/\*{0,3}$/.exec(left.slice(-3))![0].length, /^\*{0,3}/.exec(right)![0].length);

/** Bold or italic on the selection, or off when it has it. Each line of several is marked by itself. Nothing selected: `example` is put there. */
export function toggleMark(edited: Edited, mark: Mark, example: string): Edited {
  const stars = STARS[mark];
  let {text, start, end} = edited;
  while (start < end && isSpace(text[start])) start++;
  while (end > start && isSpace(text[end - 1])) end--;
  if (start === end) {
    const at = edited.start;
    const next = splice({text, start: at, end: edited.end}, `${stars}${example}${stars}`);
    return {text: next.text, start: at + stars.length, end: next.end - stars.length};
  }
  if (hasMark(starsAround(text.slice(0, start), text.slice(end)), mark)) {
    const inner = text.slice(start, end);
    return splice({text, start: start - stars.length, end: end + stars.length}, inner);
  }
  const lines = text.slice(start, end).split('\n').map(line => {
    const marker = MARKER.exec(line)?.[0] ?? '';
    const inner = line.slice(marker.length).trim();
    const has = inner.length > 2 * stars.length && hasMark(starsAround(/^\*{0,3}/.exec(inner)![0], /\*{0,3}$/.exec(inner.slice(-3))![0]), mark);
    return {marker, inner, has};
  });
  const off = lines.every(l => l.has || !l.inner);
  const next = lines.map(({marker, inner, has}) => marker + (off && inner ? inner.slice(stars.length, -stars.length) : has || !inner ? inner : `${stars}${inner}${stars}`));
  const done = splice({text, start, end}, next.join('\n'));
  // One line: what was selected stays selected, so pressing again takes it off.
  return lines.length === 1 && !lines[0]!.marker && !off ? {...done, start: start + stars.length, end: done.end - stars.length} : done;
}

/** The lines of the selection as a list, or as plain lines when they are one. */
export function toggleList(edited: Edited, ordered: boolean): Edited {
  const {text} = edited;
  const start = text.lastIndexOf('\n', edited.start - 1) + 1;
  const stop = text.indexOf('\n', edited.end);
  const end = stop < 0 ? text.length : stop;
  const lines = text.slice(edited.start === 0 ? 0 : start, end).split('\n');
  const typed = lines.filter(l => l.trim());
  const kind = ordered ? /^ *\d{1,3}\.[ \t]+/ : /^ *-[ \t]+/;
  const off = typed.length > 0 && typed.every(l => kind.test(l));
  let n = 0;
  const next = lines.map(line => {
    if (!line.trim() && lines.length > 1) return line;
    const bare = line.replace(MARKER, '');
    return off ? bare : `${ordered ? `${++n}.` : '-'} ${bare}`;
  });
  const done = splice({text, start: edited.start === 0 ? 0 : start, end}, next.join('\n'));
  // Only a cursor: it stays at the end of its line, to go on typing.
  return edited.start === edited.end ? {...done, start: done.end} : done;
}

/** What somebody types as an address: "example.com" and "me@example.com" work too. Null when it can't be a link. */
export function linkAddress(typed: string): string | null {
  const text = typed.trim();
  const full = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(text) ? text : /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(text) ? `mailto:${text}` : /^[^\s/@]+\.[^\s@]/.test(text) ? `https://${text}` : '';
  const href = /\s/.test(full) ? null : safeHref(full);
  return href && href.replaceAll('(', '%28').replaceAll(')', '%29');
}

/** The selection as a link; nothing selected: the address is what it says. */
export function putLink(edited: Edited, href: string): Edited {
  const label = edited.text.slice(edited.start, edited.end).replace(/\s*[[\]\n]\s*/g, ' ').trim() || href.replace(/^(?:https:\/\/|mailto:)/, '').replace(/\/$/, '');
  const done = splice(edited, `[${label}](${href})`);
  return {...done, start: done.end};
}
