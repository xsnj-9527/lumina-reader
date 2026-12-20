/**
 * T02 PDF 划词软连字符回归测试：真实导入 src/utils/textCleaner.ts 的 cleanSelectedText。
 * 覆盖 LF / CRLF / 换行边空白 / 同一词连续断开两次，并保留普通换行、空行段落、
 * GPT- 接数字、中文空格清洗与非 PDF 路径的既有行为。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

async function loadCleaner() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-shy-test-'));
  const entryPath = path.join(tmpDir, 'entry.ts');
  const outPath = path.join(tmpDir, 'bundle.mjs');
  const cleanerPath = path.join(projectRoot, 'src/utils/textCleaner.ts').replace(/\\/g, '/');
  fs.writeFileSync(entryPath, `export { cleanSelectedText } from '${cleanerPath}';`, 'utf-8');
  await esbuild.build({
    entryPoints: [entryPath],
    outfile: outPath,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
  });
  const mod = await import(pathToFileURL(outPath).href);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return mod.cleanSelectedText;
}

const cleanSelectedText = await loadCleaner();

function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    console.error(`FAIL ${label}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
    process.exitCode = 1;
  } else {
    console.log(`OK   ${label}`);
  }
}

// --- T02 软连字符行尾断词：应无空格拼接恢复完整单词 ---
assertEqual(cleanSelectedText('inter\u00AD\nnational', true), 'international', 'SHY + LF joins word');
assertEqual(cleanSelectedText('inter\u00AD\r\nnational', true), 'international', 'SHY + CRLF joins word');
assertEqual(cleanSelectedText('inter\u00AD \n\t  national', true), 'international', 'SHY + LF with edge whitespace joins word');
assertEqual(cleanSelectedText('inter\u00AD\n   national', true), 'international', 'SHY + LF + leading spaces joins word');
assertEqual(
  cleanSelectedText('inter\u00AD\nna\u00AD\ntional', true),
  'international',
  'same word broken twice by SHY joins word',
);
assertEqual(
  cleanSelectedText('the inter\u00AD\nnational conference', true),
  'the international conference',
  'SHY-broken word inside sentence joins word',
);

// --- 保留既有行为 ---
assertEqual(cleanSelectedText('local\u00ADfirst\u200Breader\uFEFF', true), 'localfirstreader', 'SHY/zero-width stripped without break');
assertEqual(cleanSelectedText('hello\nworld reading', true), 'hello world reading', 'ordinary English newline keeps space');
assertEqual(
  cleanSelectedText('first paragraph.\n\nsecond paragraph.', true),
  'first paragraph.\n\nsecond paragraph.',
  'paragraph blank line preserved',
);
assertEqual(
  cleanSelectedText('word\u00AD\n\nnext paragraph', true),
  'word\n\nnext paragraph',
  'SHY before blank line does not swallow paragraph break',
);
assertEqual(cleanSelectedText('model GPT-\n4o and Tauri-\nV2', true), 'model GPT-4o and Tauri-V2', 'ordinary hyphen before digit/uppercase kept');
assertEqual(
  cleanSelectedText('reading compre-\nhension in papers', true),
  'reading comprehension in papers',
  'ordinary hyphen lowercase break joins',
);
assertEqual(cleanSelectedText('注 意 力 机 制 与 检 索', true), '注意力机制与检索', 'PDF CJK inner spaces cleaned');
assertEqual(cleanSelectedText('注 意 力', false), '注 意 力', 'non-PDF keeps spaces');

if (process.exitCode) {
  console.error('\nSome assertions failed.');
  process.exit(1);
}
console.log('\nAll PDF soft-hyphen assertions passed.');
