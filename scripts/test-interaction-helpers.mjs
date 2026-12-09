function joinAffiliateList(parts) {
  if (parts.length === 1) return parts[0];
  const last = parts[parts.length - 1];
  const head = parts.slice(0, -1).join('、');
  const glue = last.startsWith('全文') ? '和' : '和 ';
  return `${head}${glue}${last}`;
}

function buildDeleteConfirmBody(counts) {
  const parts = [];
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

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    console.error(`FAIL ${label}\n  expected: ${expected}\n  actual:   ${actual}`);
    process.exitCode = 1;
  } else {
    console.log(`OK   ${label}`);
  }
}

assertEqual(
  buildDeleteConfirmBody({ noteCount: 0, flashcardCount: 0, threadCount: 0, hasGuide: false }),
  '会删除这本书。删除后不能恢复。',
  'zero affiliates',
);

assertEqual(
  buildDeleteConfirmBody({ noteCount: 3, flashcardCount: 0, threadCount: 0, hasGuide: false }),
  '会一起删除这本书，以及 3 条笔记。删除后不能恢复。',
  'notes only',
);

assertEqual(
  buildDeleteConfirmBody({ noteCount: 2, flashcardCount: 4, threadCount: 0, hasGuide: false }),
  '会一起删除这本书，以及 2 条笔记和 4 张闪卡。删除后不能恢复。',
  'notes + flashcards',
);

assertEqual(
  buildDeleteConfirmBody({ noteCount: 1, flashcardCount: 2, threadCount: 3, hasGuide: true }),
  '会一起删除这本书，以及 1 条笔记、2 张闪卡、3 个伴读话题和全文导读。删除后不能恢复。',
  'all affiliates',
);

assertEqual(
  buildDeleteConfirmBody({ noteCount: 0, flashcardCount: 0, threadCount: 0, hasGuide: true }),
  '会一起删除这本书，以及全文导读。删除后不能恢复。',
  'guide only',
);

assertEqual(
  buildDeleteConfirmBody({ noteCount: 0, flashcardCount: 5, threadCount: 1, hasGuide: false }),
  '会一起删除这本书，以及 5 张闪卡和 1 个伴读话题。删除后不能恢复。',
  'flashcards + threads',
);

assertEqual(
  buildDeleteConfirmBody({ noteCount: 0, flashcardCount: 0, threadCount: 2, hasGuide: true }),
  '会一起删除这本书，以及 2 个伴读话题和全文导读。删除后不能恢复。',
  'threads + guide',
);

function shouldShowNoteFilters(count) {
  return count >= 4;
}
assertEqual(String(shouldShowNoteFilters(0)), 'false', 'note filter threshold 0');
assertEqual(String(shouldShowNoteFilters(3)), 'false', 'note filter threshold 3');
assertEqual(String(shouldShowNoteFilters(4)), 'true', 'note filter threshold 4');
assertEqual(String(shouldShowNoteFilters(9)), 'true', 'note filter threshold 9');

if (process.exitCode) {
  console.error('\nSome assertions failed.');
  process.exit(1);
}
console.log('\nAll interaction helper assertions passed.');
