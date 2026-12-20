/**
 * 回归测试：空视窗（当前阅读位置附近无条目成功写入）不得泄漏孤立的段标题。
 *
 * 场景：视窗锚点块的章节名过长，小预算下其标签放不下（available <= 0），
 * appendEntry 失败使 usedWindowCount 保持 0；此时全书检索命中仍可写入。
 * 若 windowSectionHeader 写入后未在 usedWindowCount===0 时回滚，最终上下文
 * 会出现「【当前阅读位置附近内容】」孤立标题（其后紧跟检索段落标题）。
 * 另以正常视窗作为守卫：视窗成功写入时标题必须保留，不得被误回滚。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const WINDOW_HEADER = '【当前阅读位置附近内容】';
const MATCH_HEADER = '【全书检索相关段落】';

async function loadModule() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-empty-window-test-'));
  const entryPath = path.join(tmpDir, 'entry.ts');
  const outPath = path.join(tmpDir, 'bundle.mjs');
  const docIndexPath = path.join(projectRoot, 'src/utils/docContextIndex.ts').replace(/\\/g, '/');
  fs.writeFileSync(entryPath, `export * from '${docIndexPath}';`, 'utf-8');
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

async function main() {
  const { mod, cleanup } = await loadModule();
  try {
    const { buildMarkdownContextIndex, retrieveContextForQuery } = mod;

    // 视窗章节名 70 字：预算 80 时标签过长，首条视窗条目写入失败；乙节正文含唯一查询词。
    const longHeading = '窗'.repeat(70);
    const doc = [
      `# ${longHeading}`,
      '',
      '视窗附近的普通背景内容。',
      '',
      '## 乙节',
      '',
      'zephyrquill 唯一证据出现在乙节正文，描述了独特的检索细节。',
    ].join('\n');
    const index = buildMarkdownContextIndex('empty-window-doc', doc);

    // 1. 空视窗 + 有全书命中：不得出现孤立的视窗段标题
    const BUDGET = 80;
    const result = retrieveContextForQuery(index, {
      query: 'zephyrquill',
      progressRatio: 0,
      maxChars: BUDGET,
    });
    assert.equal(result.windowCount, 0, '空视窗：windowCount 应为 0');
    assert.equal(result.matchedCount, 1, '空视窗：matchedCount 应为 1');
    assert.equal(result.sources.length, 1, '空视窗：sources 应只有全书命中一条');
    assert.equal(result.sources[0].title, '乙节', '空视窗：命中来源标题应为乙节');
    assert.ok(result.contextText.length <= BUDGET, `空视窗：上下文超过预算 ${result.contextText.length}/${BUDGET}`);
    assert.ok(result.contextText.includes('zephyrquill'), '空视窗：上下文应包含命中证据');
    assert.ok(!result.contextText.includes(WINDOW_HEADER), `空视窗：上下文不应包含孤立视窗标题，实际: ${result.contextText}`);
    assert.ok(result.contextText.startsWith(MATCH_HEADER), `空视窗：上下文应直接以检索段落标题开头，实际: ${result.contextText}`);
    console.log('OK   空视窗不产生孤立标题（命中仍正常写入）');

    // 2. 空视窗 + 无命中：上下文为空，不得残留视窗标题
    const miss = retrieveContextForQuery(index, {
      query: 'qqzzxxnonexistenttoken',
      progressRatio: 0,
      maxChars: BUDGET,
    });
    assert.equal(miss.windowCount, 0, '空视窗无命中：windowCount 应为 0');
    assert.equal(miss.matchedCount, 0, '空视窗无命中：matchedCount 应为 0');
    assert.equal(miss.sources.length, 0, '空视窗无命中：sources 应为空');
    assert.equal(miss.contextText, '', `空视窗无命中：上下文应为空，实际: ${miss.contextText}`);
    console.log('OK   空视窗且无命中时上下文为空');

    // 3. 守卫：正常视窗写入成功时，视窗标题必须保留
    const normalIndex = buildMarkdownContextIndex(
      'normal-window-doc',
      '# 正常章节\n\n视窗附近的正常正文内容，包含足够长的背景说明文字。',
    );
    const normal = retrieveContextForQuery(normalIndex, {
      query: 'qqzzxxnonexistenttoken',
      progressRatio: 0,
      maxChars: 2800,
    });
    assert.ok(normal.windowCount >= 1, `正常视窗：windowCount 应 >=1，实际 ${normal.windowCount}`);
    assert.ok(normal.contextText.includes(WINDOW_HEADER), '正常视窗：视窗标题应保留');
    assert.ok(normal.sources.length >= 1, '正常视窗：sources 应非空');
    console.log('OK   正常视窗标题保留（未被误回滚）');

    console.log('\nAll empty-window header assertions passed.');
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
