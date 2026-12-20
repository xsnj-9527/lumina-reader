/**
 * 回归测试：EPUB 章节内与跨章节锚点链接重写。
 * 覆盖场景：
 * 1. 同章脚注（#frag、百分号编码片段、缺失同章锚点保留原样）
 * 2. 跨章锚点（chapter2.xhtml#frag、相对路径 ../text/ch2.xhtml#frag、反向回链、缺失目标片段回退章节）
 * 3. 纯章节链接（chapter2.xhtml、带空 hash / query 参数）
 * 4. 外链保留原样（http/https/mailto/tel/协议相对链接）
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

async function loadModule() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-epub-anchors-test-'));
  const entryPath = path.join(tmpDir, 'entry.ts');
  const outPath = path.join(tmpDir, 'bundle.mjs');

  const epubParserPath = path.join(projectRoot, 'src/services/epubParser.ts').replace(/\\/g, '/');

  fs.writeFileSync(
    entryPath,
    `export { rewriteEpubLinkHref, rewriteChapterAnchorLinks, resolveEpubPath } from '${epubParserPath}';\n`,
    'utf-8',
  );

  const stubDepsPlugin = {
    name: 'stub-browser-deps',
    setup(build) {
      build.onResolve({ filter: /^dompurify$/ }, (args) => ({
        path: args.path,
        namespace: 'stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: 'export default { sanitize: (s) => s };',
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

function createMockContainer(hrefs) {
  const anchors = hrefs.map((initialHref) => {
    let href = initialHref;
    return {
      getAttribute(name) {
        return name === 'href' ? href : null;
      },
      setAttribute(name, value) {
        if (name === 'href') href = value;
      },
      get href() {
        return href;
      },
    };
  });
  return {
    querySelectorAll(selector) {
      assert.equal(selector, 'a[href]');
      return anchors;
    },
    getHrefs() {
      return anchors.map((a) => a.href);
    },
  };
}

async function main() {
  const { mod, cleanup } = await loadModule();
  try {
    const { rewriteEpubLinkHref, rewriteChapterAnchorLinks } = mod;

    const chapterIdMap = new Map([
      ['OEBPS/text/chapter1.xhtml', 'epub-ch-0'],
      ['OEBPS/text/chapter2.xhtml', 'epub-ch-1'],
      ['OEBPS/notes/appendix.xhtml', 'epub-ch-2'],
    ]);

    const anchorMap = new Map([
      ['OEBPS/text/chapter1.xhtml#fn-1', 'epub-ch-0--fn-1'],
      ['OEBPS/text/chapter1.xhtml#note 2', 'epub-ch-0--note 2'],
      ['OEBPS/text/chapter2.xhtml#sec-intro', 'epub-ch-1--sec-intro'],
      ['OEBPS/text/chapter2.xhtml#fig-1', 'epub-ch-1--fig-1'],
      ['OEBPS/notes/appendix.xhtml#ref-a', 'epub-ch-2--ref-a'],
    ]);

    const ch1 = 'OEBPS/text/chapter1.xhtml';
    const ch2 = 'OEBPS/text/chapter2.xhtml';
    const appendix = 'OEBPS/notes/appendix.xhtml';

    // 1. 同章脚注
    assert.equal(rewriteEpubLinkHref(ch1, '#fn-1', anchorMap, chapterIdMap), '#epub-ch-0--fn-1');
    assert.equal(rewriteEpubLinkHref(ch1, '#note%202', anchorMap, chapterIdMap), '#epub-ch-0--note 2');
    assert.equal(rewriteEpubLinkHref(ch1, '#missing', anchorMap, chapterIdMap), '#missing');
    assert.equal(rewriteEpubLinkHref(ch1, '#', anchorMap, chapterIdMap), '#');
    console.log('OK   同章脚注锚点重写');

    // 2. 跨章锚点
    assert.equal(rewriteEpubLinkHref(ch1, 'chapter2.xhtml#sec-intro', anchorMap, chapterIdMap), '#epub-ch-1--sec-intro');
    assert.equal(rewriteEpubLinkHref(appendix, '../text/chapter2.xhtml#fig-1', anchorMap, chapterIdMap), '#epub-ch-1--fig-1');
    assert.equal(rewriteEpubLinkHref(ch2, '../notes/appendix.xhtml#ref-a', anchorMap, chapterIdMap), '#epub-ch-2--ref-a');
    assert.equal(rewriteEpubLinkHref(ch2, 'chapter1.xhtml#fn-1', anchorMap, chapterIdMap), '#epub-ch-0--fn-1');
    assert.equal(rewriteEpubLinkHref(ch1, 'chapter2.xhtml#nonexistent', anchorMap, chapterIdMap), '#epub-ch-1');
    console.log('OK   跨章锚点重写');

    // 3. 纯章节链接
    assert.equal(rewriteEpubLinkHref(ch1, 'chapter2.xhtml', anchorMap, chapterIdMap), '#epub-ch-1');
    assert.equal(rewriteEpubLinkHref(appendix, '../text/chapter1.xhtml', anchorMap, chapterIdMap), '#epub-ch-0');
    assert.equal(rewriteEpubLinkHref(ch1, 'chapter2.xhtml#', anchorMap, chapterIdMap), '#epub-ch-1');
    assert.equal(rewriteEpubLinkHref(ch1, 'chapter2.xhtml?ref=1', anchorMap, chapterIdMap), '#epub-ch-1');
    console.log('OK   纯章节链接重写');

    // 4. 外链保持原样
    const externals = [
      'https://example.com/guide#section-1',
      'http://example.org/path',
      'HTTPS://EXAMPLE.COM/UPPER',
      'mailto:reader@example.com',
      'tel:+8613800000000',
      '//cdn.example.com/resource',
    ];
    for (const url of externals) {
      assert.equal(rewriteEpubLinkHref(ch1, url, anchorMap, chapterIdMap), url, `外链应保持原样: ${url}`);
    }
    console.log('OK   外链保持原样');

    // 批量重写章节 DOM <a> 元素
    const mockBody = createMockContainer([
      '#fn-1',
      'chapter2.xhtml#sec-intro',
      '../notes/appendix.xhtml',
      'https://example.com/docs',
      'mailto:help@example.com',
      'unknown.xhtml#x',
    ]);
    rewriteChapterAnchorLinks(mockBody, ch1, anchorMap, chapterIdMap);
    assert.deepEqual(mockBody.getHrefs(), [
      '#epub-ch-0--fn-1',
      '#epub-ch-1--sec-intro',
      '#epub-ch-2',
      'https://example.com/docs',
      'mailto:help@example.com',
      'unknown.xhtml#x',
    ]);
    console.log('OK   章节正文 <a href> 批量重写');

    console.log('\nAll EPUB anchor tests passed.');
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
