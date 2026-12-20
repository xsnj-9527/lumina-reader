/**
 * 回归测试：markdownExporter.downloadMarkdownFile 导出的文件名后缀剥离。
 * 覆盖 epub/markdown（大小写不敏感）、PDF 大写、无后缀、空名回退 lumina-notes，
 * 以及原有非法字符清洗行为不回归。
 * 通过 esbuild 打包真实 TS 源码，并以桩 DOM（document.createElement('a') / URL.createObjectURL）
 * 捕获 a.download 的实际值进行断言。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

// --- 浏览器全局桩（在调用 downloadMarkdownFile 前生效） ---
let capturedDownloads = [];
globalThis.document = {
  createElement() {
    return {
      href: '',
      download: '',
      click() {
        capturedDownloads.push(this.download);
      },
    };
  },
  body: {
    appendChild() {},
    removeChild() {},
  },
};
URL.createObjectURL = () => 'blob:mock';
URL.revokeObjectURL = () => {};

async function loadModules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-exporter-test-'));
  const entryPath = path.join(tmpDir, 'entry.ts');
  const outPath = path.join(tmpDir, 'bundle.mjs');

  const exporterPath = path
    .join(projectRoot, 'src/utils/markdownExporter.ts')
    .replace(/\\/g, '/');

  fs.writeFileSync(
    entryPath,
    [`export { downloadMarkdownFile } from '${exporterPath}';`].join('\n'),
    'utf-8',
  );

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
  return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

function downloadedName(downloadMarkdownFile, filename) {
  capturedDownloads = [];
  downloadMarkdownFile(filename, '# 内容');
  assert.equal(capturedDownloads.length, 1, `期望恰好触发一次下载: ${JSON.stringify(filename)}`);
  return capturedDownloads[0];
}

const CASES = [
  // 必需覆盖：epub / markdown / PDF 大写 / 无后缀 / 空名回退
  ['book.epub', 'book-笔记.md', '.epub 后缀剥离'],
  ['book.markdown', 'book-笔记.md', '.markdown 后缀剥离'],
  ['book.PDF', 'book-笔记.md', '.PDF 大写后缀剥离'],
  ['book', 'book-笔记.md', '无后缀保持原名'],
  ['', 'lumina-notes-笔记.md', '空名回退 lumina-notes'],
  // 补充覆盖：大小写不敏感、既有后缀不回归、非法字符清洗、仅后缀回退
  ['book.EPUB', 'book-笔记.md', '.EPUB 大写后缀剥离'],
  ['book.MARKDOWN', 'book-笔记.md', '.MARKDOWN 大写后缀剥离'],
  ['book.pdf', 'book-笔记.md', '.pdf 后缀剥离（既有）'],
  ['book.docX', 'book-笔记.md', '.docX 大小写混写后缀剥离（既有大小写不敏感）'],
  ['book.md', 'book-笔记.md', '.md 后缀剥离（既有）'],
  ['a/b:c*.epub', 'a_b_c_-笔记.md', '非法字符清洗后剥离 .epub'],
  ['.epub', 'lumina-notes-笔记.md', '仅含后缀时剥离后回退 lumina-notes'],
];

async function main() {
  const { mod, cleanup } = await loadModules();
  try {
    assert.equal(typeof mod.downloadMarkdownFile, 'function', '应导出 downloadMarkdownFile');
    for (const [input, expected, label] of CASES) {
      const actual = downloadedName(mod.downloadMarkdownFile, input);
      assert.equal(actual, expected, `${label}: 输入 ${JSON.stringify(input)}`);
      console.log(`OK   ${label}（${JSON.stringify(input)} -> ${actual}）`);
    }
    console.log('\nAll markdown exporter suffix tests passed.');
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
