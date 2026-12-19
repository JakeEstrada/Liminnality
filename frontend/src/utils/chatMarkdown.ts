export type ChatBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: string[] };

export type InlinePart = { text: string; bold: boolean };

function draftBlockRegex() {
  return /\*\*\*DRAFT:\s*([^*\n]+?)\s*\*\*\*\s*\r?\n([\s\S]*?)\r?\n\*\*\*END DRAFT\*\*\*/gi;
}

/** Hide draft markers when the Send card is shown under the reply. */
export function stripDraftMarkers(source: string) {
  return String(source || '')
    .replace(draftBlockRegex(), '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The small slice of markdown the assistant writes: headings, bold, and bullet or numbered lists. */
export function parseChatBlocks(source: string): ChatBlock[] {
  const blocks: ChatBlock[] = [];
  let list: { kind: 'list'; ordered: boolean; items: string[] } | null = null;
  const closeList = () => {
    if (list) blocks.push(list);
    list = null;
  };

  for (const raw of String(source || '').split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) {
      closeList();
      continue;
    }
    const heading = line.match(/^\s*#{1,6}\s+(.*)$/) || line.match(/^\s*\*\*([^*]+?)\*\*:?\s*$/);
    if (heading) {
      closeList();
      blocks.push({ kind: 'heading', text: heading[1].replace(/:$/, '').trim() });
      continue;
    }
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      if (!list || list.ordered !== ordered) {
        closeList();
        list = { kind: 'list', ordered, items: [] };
      }
      list.items.push(((bullet || numbered) as RegExpMatchArray)[1].trim());
      continue;
    }
    if (list && /^\s{2,}\S/.test(raw)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    closeList();
    const last = blocks[blocks.length - 1];
    if (last?.kind === 'paragraph') last.text += `\n${line.trim()}`;
    else blocks.push({ kind: 'paragraph', text: line.trim() });
  }
  closeList();
  return blocks;
}

export function inlineParts(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  const pattern = /\*\*(.+?)\*\*/g;
  let last = 0;
  let match: RegExpExecArray | null;
  const source = String(text || '');
  while ((match = pattern.exec(source))) {
    if (match.index > last) parts.push({ text: source.slice(last, match.index), bold: false });
    parts.push({ text: match[1], bold: true });
    last = match.index + match[0].length;
  }
  if (last < source.length) parts.push({ text: source.slice(last), bold: false });
  return parts.length ? parts : [{ text: '', bold: false }];
}
