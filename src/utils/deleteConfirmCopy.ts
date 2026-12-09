export interface DeleteAffiliateCounts {
  noteCount: number;
  flashcardCount: number;
  threadCount: number;
  hasGuide: boolean;
}

function joinAffiliateList(parts: string[]): string {
  if (parts.length === 1) return parts[0];
  const last = parts[parts.length - 1];
  const head = parts.slice(0, -1).join('、');
  // 「全文导读」前不加空格；数字项前加空格，更易读
  const glue = last.startsWith('全文') ? '和' : '和 ';
  return `${head}${glue}${last}`;
}

/**
 * 构建「最近阅读」删除确认正文。数量为 0 的项不写；无附属内容时只用短句。
 */
export function buildDeleteConfirmBody(counts: DeleteAffiliateCounts): string {
  const parts: string[] = [];
  if (counts.noteCount > 0) parts.push(`${counts.noteCount} 条笔记`);
  if (counts.flashcardCount > 0) parts.push(`${counts.flashcardCount} 张闪卡`);
  if (counts.threadCount > 0) parts.push(`${counts.threadCount} 个伴读话题`);
  if (counts.hasGuide) parts.push('全文导读');

  if (parts.length === 0) {
    return '会删除这本书。删除后不能恢复。';
  }

  const list = joinAffiliateList(parts);
  const space = list.startsWith('全文') ? '' : ' ';
  return `会一起删除这本书，以及${space}${list}。删除后不能恢复。`;
}

export function buildDeleteConfirmTitle(bookTitle: string): string {
  return `删除《${bookTitle}》？`;
}
