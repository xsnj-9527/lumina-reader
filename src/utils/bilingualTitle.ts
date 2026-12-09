const SEPARATOR_RE = /\s+·\s+/;
const DONE_ATTR = 'data-bilingual-title';

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

function collectTextSegments(root: HTMLElement): { segments: TextSegment[]; fullText: string } {
  const segments: TextSegment[] = [];
  let fullText = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let current = walker.nextNode();
  while (current) {
    const node = current as Text;
    const len = node.data.length;
    if (len > 0) {
      segments.push({ node, start: fullText.length, end: fullText.length + len });
      fullText += node.data;
    }
    current = walker.nextNode();
  }
  return { segments, fullText };
}

function wrapRange(segments: TextSegment[], start: number, end: number): HTMLElement | null {
  if (end <= start) return null;
  const overlapping = segments.filter((seg) => seg.end > start && seg.start < end);
  if (overlapping.length === 0) return null;

  const pieces: Text[] = [];
  for (const seg of overlapping) {
    let node = seg.node;
    const localStart = Math.max(0, start - seg.start);
    const localEnd = Math.min(seg.end - seg.start, end - seg.start);
    if (localEnd < node.data.length) node.splitText(localEnd);
    if (localStart > 0) node = node.splitText(localStart);
    pieces.push(node);
  }

  const span = document.createElement('span');
  span.className = 'lumina-title-seg';
  const first = pieces[0];
  first.parentNode?.insertBefore(span, first);
  for (const piece of pieces) span.appendChild(piece);
  return span;
}

/**
 * 把文章标题 h1 中「英文 · 中文」拆成两个不可内部断行的片段，
 * 让换行只发生在「·」之后，中文书名整体留在下一行。
 * 放得下时仍保持一行；不改标题字号。
 */
export function decorateBilingualArticleTitles(root: HTMLElement): void {
  const headings = root.querySelectorAll('h1');
  headings.forEach((node) => {
    const heading = node as HTMLElement;
    if (heading.getAttribute(DONE_ATTR) === '1') return;
    if (heading.querySelector('.lumina-title-seg')) {
      heading.setAttribute(DONE_ATTR, '1');
      return;
    }

    const { segments, fullText } = collectTextSegments(heading);
    const match = SEPARATOR_RE.exec(fullText);
    if (!match || match.index <= 0) return;

    const sepStart = match.index;
    const sepEnd = match.index + match[0].length;
    const dotOffset = fullText.indexOf('·', sepStart);
    if (dotOffset < 0) return;

    const leadEnd = dotOffset + 1;
    const trailStart = sepEnd;
    if (trailStart >= fullText.length || !fullText.slice(trailStart).trim()) return;

    // 从后往前包，避免前面的拆分让后面的偏移失效
    wrapRange(segments, trailStart, fullText.length);
    const { segments: afterTrail } = collectTextSegments(heading);
    wrapRange(afterTrail, 0, leadEnd);

    heading.setAttribute(DONE_ATTR, '1');
  });
}
