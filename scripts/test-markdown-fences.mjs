/**
 * 回归测试：Markdown 代码围栏（反引号与波浪线）在目录解析与伴读检索索引中的一致性。
 * 覆盖场景：
 * 1. 四反引号/四波浪线围栏内包含更短标记、异种标记、以及带尾随非空白文字的同名标记
 * 2. 合法结束标记（同字符、长度不短于开头、仅含尾随空白）正确闭合围栏
 * 3. 目录不含示例假标题，真标题顺序与跳转 ID 连续正确
 * 4. 示例代码仍归属外层真实章节正文；真实章节唯一证据可被检索，sources 标题与证据准确（2800 字符预算）
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

async function loadModules() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-fence-test-'));
  const entryPath = path.join(tmpDir, 'entry.ts');
  const outPath = path.join(tmpDir, 'bundle.mjs');

  const fileParserPath = path.join(projectRoot, 'src/services/fileParser.ts').replace(/\\/g, '/');
  const docIndexPath = path.join(projectRoot, 'src/utils/docContextIndex.ts').replace(/\\/g, '/');

  fs.writeFileSync(
    entryPath,
    [
      `export { parseMarkdownArrayBuffer } from '${fileParserPath}';`,
      `export { buildMarkdownContextIndex, retrieveContextForQuery } from '${docIndexPath}';`,
    ].join('\n'),
    'utf-8',
  );

  const stubDepsPlugin = {
    name: 'stub-browser-deps',
    setup(build) {
      build.onResolve({ filter: /^(mammoth|dompurify)$/ }, (args) => ({
        path: args.path,
        namespace: 'stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export default {};',
        loader: 'js',
      }));
    },
  };

  await esbuild.build({
    entryPoints: [entryPath],
    outfile: outPath,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    plugins: [stubDepsPlugin],
    logLevel: 'silent',
  });

  const mod = await import(pathToFileURL(outPath).href);
  return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

function flattenToc(items) {
  const out = [];
  for (const item of items) {
    out.push({ id: item.id, title: item.title, level: item.level });
    if (item.children?.length) {
      out.push(...flattenToc(item.children));
    }
  }
  return out;
}

const PADDING_BLOCK = '本段为背景说明，用于确保后续真实章节位于初始阅读视窗之外。'.repeat(45);

const BACKTICK_EXAMPLE_CODE = 'backtick-sample-token-alpha';
const TILDE_EXAMPLE_CODE = 'tilde-sample-token-beta';
const BACKTICK_REAL_EVIDENCE = '青岚站反引号章节后实测流速为 4.83 米每秒。';
const TILDE_REAL_EVIDENCE = '赤松站波浪线章节后实测气压为 1018 百帕。';

const FENCE_DOC = [
  '# 围栏解析回归文档',
  '',
  PADDING_BLOCK,
  '',
  '## 章节一：四反引号示例',
  '',
  '以下用四个反引号包裹嵌套的 Markdown 示例：',
  '',
  '````markdown',
  '```',
  '## 示例标题-短反引号',
  '````text',
  '## 示例标题-反引号尾随文字',
  '~~~~',
  '## 示例标题-反引号内异种波浪线',
  `const demoA = "${BACKTICK_EXAMPLE_CODE}";`,
  '```',
  '````   ',
  '',
  '## 章节二：反引号后的真实章节',
  '',
  BACKTICK_REAL_EVIDENCE,
  '',
  PADDING_BLOCK,
  '',
  '## 章节三：四波浪线示例',
  '',
  '以下用四个波浪线包裹嵌套的 Markdown 示例：',
  '',
  '~~~~markdown',
  '~~~',
  '## 示例标题-短波浪线',
  '~~~~info',
  '## 示例标题-波浪线尾随文字',
  '````',
  '## 示例标题-波浪线内异种反引号',
  `const demoB = "${TILDE_EXAMPLE_CODE}";`,
  '~~~',
  '~~~~~\t  ',
  '',
  '## 章节四：波浪线后的真实章节',
  '',
  TILDE_REAL_EVIDENCE,
  '',
  '```inline``` 不应开启围栏。',
  '',
  '## 章节五：行内三反引号后的真实章节',
  '',
  '行内三反引号之后的收尾结论：状态正常。',
].join('\n');

async function main() {
  const { mod, cleanup } = await loadModules();
  try {
    const {
      parseMarkdownArrayBuffer,
      buildMarkdownContextIndex,
      retrieveContextForQuery,
    } = mod;

    // 1. 目录（TOC）回归检查
    const buffer = new TextEncoder().encode(FENCE_DOC).buffer;
    const { toc } = parseMarkdownArrayBuffer(buffer);
    const flat = flattenToc(toc);

    const expectedHeadings = [
      { id: 'md-h-0', title: '围栏解析回归文档', level: 1 },
      { id: 'md-h-1', title: '章节一：四反引号示例', level: 2 },
      { id: 'md-h-2', title: '章节二：反引号后的真实章节', level: 2 },
      { id: 'md-h-3', title: '章节三：四波浪线示例', level: 2 },
      { id: 'md-h-4', title: '章节四：波浪线后的真实章节', level: 2 },
      { id: 'md-h-5', title: '章节五：行内三反引号后的真实章节', level: 2 },
    ];

    assert.deepEqual(flat, expectedHeadings, '目录标题、层级或连续跳转 ID 不符合预期');
    for (const item of flat) {
      assert.ok(!item.title.includes('示例标题'), `目录不应收录示例标题: ${item.title}`);
    }
    console.log('OK   TOC 目录过滤示例标题并保持真标题顺序与连续 ID');

    // 2. 伴读索引元数据检查
    const index = buildMarkdownContextIndex('fence-regression', FENCE_DOC);
    const allMetas = new Set(index.chunks.map((c) => c.meta));
    for (const meta of allMetas) {
      assert.ok(!meta.includes('示例标题'), `伴读索引不应出现示例标题来源: ${meta}`);
    }

    const backtickCodeChunk = index.chunks.find((c) => c.text.includes(BACKTICK_EXAMPLE_CODE));
    assert.ok(backtickCodeChunk, '反引号围栏示例代码必须保留在索引正文中');
    assert.equal(backtickCodeChunk.meta, '章节一：四反引号示例', '反引号围栏示例代码必须归属外层真实章节');
    assert.ok(backtickCodeChunk.text.includes('## 示例标题-短反引号'), '围栏内示例标题应作为示例代码正文保留');

    const tildeCodeChunk = index.chunks.find((c) => c.text.includes(TILDE_EXAMPLE_CODE));
    assert.ok(tildeCodeChunk, '波浪线围栏示例代码必须保留在索引正文中');
    assert.equal(tildeCodeChunk.meta, '章节三：四波浪线示例', '波浪线围栏示例代码必须归属外层真实章节');
    assert.ok(tildeCodeChunk.text.includes('## 示例标题-短波浪线'), '波浪线围栏内示例标题应作为示例代码正文保留');

    console.log('OK   伴读索引保留示例代码并归属外层真实章节');

    // 3. 检索路径检查（2800 字符预算）
    const BUDGET = 2800;
    const checks = [
      {
        label: '反引号围栏后真实章节唯一证据',
        query: '青岚站反引号章节后实测流速是多少？',
        evidence: BACKTICK_REAL_EVIDENCE,
        expectedTitle: '章节二：反引号后的真实章节',
      },
      {
        label: '波浪线围栏后真实章节唯一证据',
        query: '赤松站波浪线章节后实测气压是多少？',
        evidence: TILDE_REAL_EVIDENCE,
        expectedTitle: '章节四：波浪线后的真实章节',
      },
      {
        label: '反引号围栏内示例代码检索归属',
        query: BACKTICK_EXAMPLE_CODE,
        evidence: BACKTICK_EXAMPLE_CODE,
        expectedTitle: '章节一：四反引号示例',
      },
      {
        label: '波浪线围栏内示例代码检索归属',
        query: TILDE_EXAMPLE_CODE,
        evidence: TILDE_EXAMPLE_CODE,
        expectedTitle: '章节三：四波浪线示例',
      },
    ];

    for (const tc of checks) {
      const result = retrieveContextForQuery(index, {
        query: tc.query,
        progressRatio: 0,
        maxChars: BUDGET,
      });

      assert.ok(
        result.contextText.length <= BUDGET,
        `[${tc.label}] 检索上下文超过预算 ${BUDGET}: ${result.contextText.length}`,
      );
      assert.ok(
        result.contextText.includes(tc.evidence),
        `[${tc.label}] 最终上下文缺少证据: ${tc.evidence}`,
      );
      const matchedSource = result.sources.find((s) => s.text.includes(tc.evidence));
      assert.ok(matchedSource, `[${tc.label}] sources 缺少包含证据的条目`);
      assert.equal(
        matchedSource.title,
        tc.expectedTitle,
        `[${tc.label}] sources 所属标题错误: expected "${tc.expectedTitle}", got "${matchedSource.title}"`,
      );
      assert.ok(
        result.contextText.includes(`【${matchedSource.id}】[${matchedSource.title}] ${matchedSource.text}`),
        `[${tc.label}] 最终上下文中的来源标签与 sources 不一致`,
      );
      console.log(`OK   检索 ${tc.label}（${result.contextText.length}/${BUDGET} 字符，来源=${matchedSource.title}）`);
    }

    console.log('\nAll markdown fence regression tests passed.');
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
