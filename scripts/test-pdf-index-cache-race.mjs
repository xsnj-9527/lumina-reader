/**
 * PDF 索引缓存竞态回归测试（零新增依赖，复用 Vite 内置 esbuild 载入 TS 模块）。
 *
 * 场景：文档 A 的旧索引仍在构建时清除缓存，立刻给同一 docId 启动新构建：
 * - 新构建先结束、旧构建晚到：旧结果不得覆盖新版缓存；
 * - 旧构建先结束、新构建仍在进行：旧结果不得移除新版的 pending 记录；
 * - 新构建期间的新增读取应共享该次构建（看 getPage 调用次数 + 最终正文）；
 * - 单文档清理只清 A，文档 B 的缓存保留；全量清理同样有效。
 * 全部用 Promise 门闩控制完成顺序，不使用 sleep、不加载真实 PDF。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

let failures = 0;
function assertEqual(actual, expected, label) {
  if (actual !== expected) {
    failures += 1;
    console.error(`FAIL ${label}\n  expected: ${expected}\n  actual:   ${actual}`);
  } else {
    console.log(`OK   ${label}`);
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

/** 假 PDF：getPage 计数；gate 存在时在返回页面前等门闩放行。 */
function makeFakePdf(text, gate) {
  let calls = 0;
  return {
    numPages: 1,
    get calls() { return calls; },
    getPage: async () => {
      calls += 1;
      if (gate) await gate.promise;
      return { getTextContent: async () => ({ items: [{ str: text, hasEOL: true }] }) };
    },
  };
}

function textOf(index) {
  return index.chunks.map((c) => c.text).join('\n');
}

async function loadModule() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-pdf-cache-test-'));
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

async function runRaceScenario(mod, { clearMode, newFirst }) {
  const tag = `${clearMode === 'one' ? '单文档清理' : '全量清理'}/${newFirst ? '新先结束' : '旧先结束'}`;
  mod.clearPdfIndexCache();

  const oldGate = deferred();
  const newGate = deferred();
  const oldPdf = makeFakePdf('OLDBUILD alpha content', oldGate);
  const newPdf = makeFakePdf('NEWBUILD beta content', newGate);
  const dummyPdf = makeFakePdf('DUMMYBUILD gamma content');

  // 旧构建启动并挂在门闩上；此时清除缓存，再启动新构建。
  const pOld = mod.getOrBuildPdfContextIndex('A', oldPdf);
  assertEqual(oldPdf.calls, 1, `${tag}: 旧构建已启动并调用 getPage`);

  if (clearMode === 'one') mod.clearPdfIndexCache('A');
  else mod.clearPdfIndexCache();

  const pNew = mod.getOrBuildPdfContextIndex('A', newPdf);
  assertEqual(newPdf.calls, 1, `${tag}: 清理后新构建启动并调用 getPage`);

  // 新构建进行期间的新增读取应共享这次构建，不得再调用 getPage。
  const pShared = mod.getOrBuildPdfContextIndex('A', dummyPdf);
  assertEqual(dummyPdf.calls, 0, `${tag}: 新构建期间新增读取共享构建（getPage 次数为 0）`);

  if (newFirst) {
    newGate.resolve();
    assertEqual(textOf(await pNew).includes('NEWBUILD'), true, `${tag}: 新构建结果为新正文`);
    assertEqual(textOf(await pShared).includes('NEWBUILD'), true, `${tag}: 共享读取拿到新正文`);

    // 旧构建晚到：其结果不得覆盖新版缓存。
    oldGate.resolve();
    await pOld;
    const afterPdf = makeFakePdf('DUMMYBUILD gamma content');
    const afterOld = await mod.getOrBuildPdfContextIndex('A', afterPdf);
    assertEqual(afterPdf.calls, 0, `${tag}: 旧构建晚到后仍命中缓存（无额外 getPage）`);
    assertEqual(textOf(afterOld).includes('NEWBUILD'), true, `${tag}: 后续读取仍为新正文（旧结果未覆盖）`);
    assertEqual(textOf(afterOld).includes('OLDBUILD'), false, `${tag}: 后续读取不见旧正文`);
  } else {
    // 旧构建先结束：不得移除新版仍在进行的 pending 记录。
    oldGate.resolve();
    await pOld;

    const earlyPdf = makeFakePdf('DUMMYBUILD gamma content');
    const pEarly = mod.getOrBuildPdfContextIndex('A', earlyPdf);
    assertEqual(earlyPdf.calls, 0, `${tag}: 旧构建结束后新增读取不触发新 getPage`);

    newGate.resolve();
    assertEqual(textOf(await pNew).includes('NEWBUILD'), true, `${tag}: 新构建结果为新正文`);
    assertEqual(textOf(await pShared).includes('NEWBUILD'), true, `${tag}: 共享读取拿到新正文`);
    assertEqual(textOf(await pEarly).includes('NEWBUILD'), true, `${tag}: 旧构建结束后发起的读取拿到新正文（pending 未被旧构建移除）`);

    const afterPdf = makeFakePdf('DUMMYBUILD gamma content');
    const afterNew = await mod.getOrBuildPdfContextIndex('A', afterPdf);
    assertEqual(afterPdf.calls, 0, `${tag}: 新构建完成后命中缓存（无额外 getPage）`);
    assertEqual(textOf(afterNew).includes('NEWBUILD'), true, `${tag}: 后续读取为新正文`);
  }
}

async function main() {
  const { mod, cleanup } = await loadModule();
  try {
    await runRaceScenario(mod, { clearMode: 'one', newFirst: true });
    await runRaceScenario(mod, { clearMode: 'one', newFirst: false });
    await runRaceScenario(mod, { clearMode: 'all', newFirst: true });
    await runRaceScenario(mod, { clearMode: 'all', newFirst: false });

    // 只清 A 时文档 B 的缓存保留（含 A 的新旧竞态全部结束后）。
    mod.clearPdfIndexCache();
    const pdfB = makeFakePdf('BETABUILD delta content');
    const idxB = await mod.getOrBuildPdfContextIndex('B', pdfB);
    assertEqual(pdfB.calls, 1, 'B 缓存: B 首次构建调用 getPage 一次');
    assertEqual(textOf(idxB).includes('BETABUILD'), true, 'B 缓存: B 正文正确');

    const oldGate = deferred();
    const oldPdfA = makeFakePdf('OLDBUILD alpha content', oldGate);
    const pOldA = mod.getOrBuildPdfContextIndex('A', oldPdfA);
    mod.clearPdfIndexCache('A');
    const newPdfA = makeFakePdf('NEWBUILD beta content');
    const idxNewA = await mod.getOrBuildPdfContextIndex('A', newPdfA);
    assertEqual(textOf(idxNewA).includes('NEWBUILD'), true, 'B 缓存: A 新正文构建完成');
    oldGate.resolve();
    await pOldA;

    const dummyB = makeFakePdf('DUMMYBUILD gamma content');
    const idxBAfter = await mod.getOrBuildPdfContextIndex('B', dummyB);
    assertEqual(dummyB.calls, 0, 'B 缓存: 只清 A 后 B 仍命中缓存（无 getPage）');
    assertEqual(textOf(idxBAfter).includes('BETABUILD'), true, 'B 缓存: 只清 A 后 B 正文保留');
  } finally {
    cleanup();
  }

  if (failures > 0) {
    console.error(`\n${failures} assertion(s) failed.`);
    process.exit(1);
  }
  console.log('\nAll PDF index cache race assertions passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
