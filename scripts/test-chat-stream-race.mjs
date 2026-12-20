/**
 * 回归测试：流式伴读切换 / 新建 / 删除 / 连发 / 索引构建中取消 5 场景竞态。
 *
 * 复用 Vite 内置 esbuild 在 Node 中打包真实的 src/components/Reader/ReaderLayout.tsx，
 * 用轻量 React hook harness + mock 异步流 (AbortSignal) + mock PDF 索引构建 + 内存 DB stub
 * 直接驱动 ReaderLayout 的回调并断言 UI 状态与持久化结果。
 * 零新增依赖、不使用真实网络或 sleep。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(ticks = 6) {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

function makeAbortError() {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

const HARNESS_CODE = `
let states = [];
let refs = [];
let memos = [];
let effects = [];
let stateIdx = 0;
let refIdx = 0;
let memoIdx = 0;
let effectIdx = 0;
let renderFn = null;
let capturedSidebarProps = null;
let rendering = false;
let pendingRerender = false;
let dirty = false;

export const __harness = {
  reset() {
    states = [];
    refs = [];
    memos = [];
    effects = [];
    stateIdx = 0;
    refIdx = 0;
    memoIdx = 0;
    effectIdx = 0;
    renderFn = null;
    capturedSidebarProps = null;
    rendering = false;
    pendingRerender = false;
    dirty = false;
  },
  mount(fn) {
    renderFn = fn;
    this.render();
    this.flushEffects();
  },
  render() {
    if (!renderFn) return;
    if (rendering) {
      pendingRerender = true;
      return;
    }
    rendering = true;
    try {
      let guard = 0;
      do {
        pendingRerender = false;
        dirty = false;
        stateIdx = 0;
        refIdx = 0;
        memoIdx = 0;
        effectIdx = 0;
        renderFn();
        guard += 1;
        if (guard > 50) throw new Error('Too many rerenders');
      } while (pendingRerender || dirty);
    } finally {
      rendering = false;
    }
  },
  flushEffects() {
    for (const entry of effects) {
      if (entry && entry.needsRun) {
        entry.needsRun = false;
        if (typeof entry.cleanup === 'function') entry.cleanup();
        entry.cleanup = entry.cb();
      }
    }
  },
  unmount() {
    for (const entry of effects) {
      if (entry && typeof entry.cleanup === 'function') {
        entry.cleanup();
        entry.cleanup = undefined;
      }
    }
  },
  setSidebarProps(props) {
    capturedSidebarProps = props;
  },
  get sidebar() {
    if (!capturedSidebarProps) throw new Error('RightAiSidebar props not captured');
    return capturedSidebarProps;
  },
};

function depsChanged(prev, next) {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

export function useState(initial) {
  const idx = stateIdx++;
  if (!(idx in states)) {
    states[idx] = typeof initial === 'function' ? initial() : initial;
  }
  const setState = (next) => {
    const value = typeof next === 'function' ? next(states[idx]) : next;
    if (Object.is(states[idx], value)) return;
    states[idx] = value;
    dirty = true;
    if (!rendering) {
      __harness.render();
    }
  };
  return [states[idx], setState];
}

export function useRef(initial) {
  const idx = refIdx++;
  if (!(idx in refs)) {
    refs[idx] = { current: initial };
  }
  return refs[idx];
}

export function useMemo(factory, deps) {
  const idx = memoIdx++;
  const prev = memos[idx];
  if (!prev || depsChanged(prev.deps, deps)) {
    const value = factory();
    memos[idx] = { value, deps };
    return value;
  }
  return prev.value;
}

export function useCallback(fn, deps) {
  return useMemo(() => fn, deps);
}

export function useEffect(cb, deps) {
  const idx = effectIdx++;
  const prev = effects[idx];
  if (!prev || depsChanged(prev.deps, deps)) {
    effects[idx] = { cb, deps, cleanup: prev?.cleanup, needsRun: true };
  }
}

export function forwardRef(fn) { return fn; }
export function createElement(type, props) { return { type, props }; }

export default { useState, useRef, useMemo, useCallback, useEffect, forwardRef, createElement };
`;

const JSX_RUNTIME_CODE = `
export const Fragment = Symbol('Fragment');
export function jsx(type, props) {
  if (typeof type === 'function') {
    return type(props || {});
  }
  return { type, props };
}
export const jsxs = jsx;
export const jsxDEV = jsx;
`;

const MOCKS_CODE = `
export const dbState = {
  threads: new Map(),
  saveCalls: [],
  deleteCalls: [],
  reset(initialThreads = []) {
    this.threads = new Map(initialThreads.map((t) => [t.id, structuredClone(t)]));
    this.saveCalls = [];
    this.deleteCalls = [];
  },
};

export const streamState = {
  calls: [],
  reset() {
    this.calls = [];
  },
};

export const indexState = {
  calls: [],
  handler: async () => null,
  reset(handler) {
    this.calls = [];
    this.handler = handler ?? (async () => null);
  },
};
`;

const STUB_DB_CODE = `
import { dbState } from 'virtual:mocks';
export async function getNotesByDoc() { return []; }
export async function getFlashcardsByDoc() { return []; }
export async function getDocGuide() { return undefined; }
export async function getChatThreadsByDoc(docId) {
  return [...dbState.threads.values()]
    .filter((t) => t.docId === docId)
    .map((t) => structuredClone(t));
}
export async function saveChatThread(thread) {
  const cloned = structuredClone(thread);
  dbState.saveCalls.push(cloned);
  dbState.threads.set(cloned.id, cloned);
}
export async function deleteChatThread(threadId) {
  dbState.deleteCalls.push(threadId);
  dbState.threads.delete(threadId);
}
export async function addNote() {}
export async function updateNote() {}
export async function deleteNote() {}
export async function addFlashcards() {}
export async function deleteFlashcard() {}
export async function saveDocGuide() {}
export async function updateDocumentProgress() {}
`;

const STUB_AI_CODE = `
import { streamState } from 'virtual:mocks';
export function isAbortError(err, signal) {
  if (signal?.aborted) return true;
  if (err && typeof err === 'object' && err.name === 'AbortError') return true;
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (msg.includes('aborted') || msg.includes('abort')) return true;
  }
  return false;
}
export function isAiConfigured() { return true; }
export function streamCompletion(options) {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  let accumulated = '';
  const entry = {
    options,
    signal: options.signal,
    promise,
    get accumulated() { return accumulated; },
    emitChunk(delta) {
      accumulated += delta;
      options.onChunk(delta, accumulated);
    },
    done(fullText = accumulated) {
      accumulated = fullText;
      options.onDone?.(fullText);
      resolve(fullText);
    },
    fail(err) {
      options.onError?.(err);
      reject(err);
    },
    abort() {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      reject(err);
    },
  };
  streamState.calls.push(entry);
  return promise;
}
`;

const STUB_DOC_INDEX_CODE = `
import { indexState } from 'virtual:mocks';
export function buildDocxContextIndex() { return null; }
export function buildMarkdownContextIndex() { return null; }
export function buildStructuredTextContextIndex() { return null; }
export function getOrBuildPdfContextIndex(docId, pdfDoc) {
  indexState.calls.push({ docId, pdfDoc });
  return indexState.handler(docId, pdfDoc);
}
export function getCitedSources(text, sources) { return sources || []; }
export function retrieveContextForQuery() { return { contextText: 'ctx', sources: [] }; }
export function sampleDocumentForGuide() { return ''; }
`;

const STUB_RIGHT_SIDEBAR_CODE = `
import { __harness } from 'react';
export function RightAiSidebar(props) {
  __harness.setSidebarProps(props);
  return null;
}
`;

const STUB_PDF_VIEWER_CODE = `
import { useEffect } from 'react';
export function PdfViewer({ onPdfDocumentReady }) {
  useEffect(() => {
    onPdfDocumentReady?.({ numPages: 3 });
  }, []);
  return null;
}
`;

const STUB_EMPTY_COMPONENT_CODE = `
export function TopBar() { return null; }
export function LeftSidebar() { return null; }
export function DocxViewer() { return null; }
export function MarkdownViewer() { return null; }
export function EpubViewer() { return null; }
export function SelectionToolbar() { return null; }
export function TranslationPopover() { return null; }
export function ExportModal() { return null; }
export function useTextSelection() { return { selectionInfo: null, clearSelection: () => {} }; }
export function scrollToDomHighlight() {}
export function scrollToSource() {}
export function computeReadingStats() { return { wordCount: 0, estimatedMinutes: 0 }; }
export async function parseDocxArrayBuffer() { return { html: '', toc: [], plainText: '' }; }
export function parseMarkdownArrayBuffer() { return { content: '', toc: [] }; }
export async function parseEpubArrayBuffer() { return { html: '', toc: [], plainText: '', blobUrls: [], chapterSections: [] }; }
export function buildChatSystemPrompt() { return 'sys'; }
export function buildDocGuidePrompt() { return { systemPrompt: '', messages: [] }; }
export function buildExplainPrompt() { return ''; }
export function buildFlashcardPrompt() { return ''; }
export function buildSlidingWindowHistory(messages, maxRounds) {
  const max = maxRounds * 2;
  return messages.slice(-max).map((m) => ({ role: m.role, content: m.content }));
}
export function buildSummarizePrompt() { return ''; }
export function formatTocOutline() { return ''; }
export function parseFlashcardsJson() { return []; }
`;

async function loadReaderLayout() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumina-chat-race-test-'));
  const entryPath = path.join(tmpDir, 'entry.ts');
  const outPath = path.join(tmpDir, 'bundle.mjs');
  const readerLayoutPath = path
    .join(projectRoot, 'src/components/Reader/ReaderLayout.tsx')
    .replace(/\\/g, '/');

  fs.writeFileSync(
    entryPath,
    `
export { ReaderLayout } from '${readerLayoutPath}';
export { __harness } from 'react';
export { dbState, streamState, indexState } from 'virtual:mocks';
`,
    'utf-8',
  );

  const stubPlugin = {
    name: 'reader-layout-test-stubs',
    setup(build) {
      build.onResolve({ filter: /^virtual:mocks$/ }, () => ({
        path: 'mocks',
        namespace: 'virtual-mocks',
      }));
      build.onLoad({ filter: /.*/, namespace: 'virtual-mocks' }, () => ({
        contents: MOCKS_CODE,
        loader: 'js',
      }));

      build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub-react' }));
      build.onLoad({ filter: /.*/, namespace: 'stub-react' }, () => ({
        contents: HARNESS_CODE,
        loader: 'js',
      }));

      build.onResolve({ filter: /^react\/jsx-(dev-)?runtime$/ }, () => ({
        path: 'jsx-runtime',
        namespace: 'stub-jsx',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-jsx' }, () => ({
        contents: JSX_RUNTIME_CODE,
        loader: 'js',
      }));

      build.onResolve({ filter: /services\/db$/ }, () => ({ path: 'db', namespace: 'stub-db' }));
      build.onLoad({ filter: /.*/, namespace: 'stub-db' }, () => ({
        contents: STUB_DB_CODE,
        loader: 'js',
      }));

      build.onResolve({ filter: /services\/aiService$/ }, () => ({
        path: 'ai',
        namespace: 'stub-ai',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-ai' }, () => ({
        contents: STUB_AI_CODE,
        loader: 'js',
      }));

      build.onResolve({ filter: /utils\/docContextIndex$/ }, () => ({
        path: 'docIndex',
        namespace: 'stub-doc-index',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-doc-index' }, () => ({
        contents: STUB_DOC_INDEX_CODE,
        loader: 'js',
      }));

      build.onResolve({ filter: /RightAiSidebar$/ }, () => ({
        path: 'rightSidebar',
        namespace: 'stub-right-sidebar',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-right-sidebar' }, () => ({
        contents: STUB_RIGHT_SIDEBAR_CODE,
        loader: 'js',
      }));

      build.onResolve({ filter: /viewers\/PdfViewer$/ }, () => ({
        path: 'pdfViewer',
        namespace: 'stub-pdf-viewer',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub-pdf-viewer' }, () => ({
        contents: STUB_PDF_VIEWER_CODE,
        loader: 'js',
      }));

      build.onResolve(
        {
          filter:
            /(services\/(fileParser|epubParser|prompts)|hooks\/useTextSelection|utils\/domHighlight|Reader\/(TopBar|LeftSidebar)|viewers\/(DocxViewer|MarkdownViewer|EpubViewer)|overlays\/(SelectionToolbar|TranslationPopover)|Export\/ExportModal)$/,
        },
        () => ({ path: 'empty', namespace: 'stub-empty' }),
      );
      build.onLoad({ filter: /.*/, namespace: 'stub-empty' }, () => ({
        contents: STUB_EMPTY_COMPONENT_CODE,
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
    jsx: 'automatic',
    logLevel: 'silent',
    plugins: [stubPlugin],
  });

  const mod = await import(pathToFileURL(outPath).href);
  return { mod, cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }) };
}

function makeThread(id, title, messages) {
  return {
    id,
    docId: 'doc-1',
    title,
    messages: messages.map((m) => ({ ...m })),
    createdAt: 1000,
    updatedAt: 1000,
  };
}

function makeInitialThreads() {
  return [
    makeThread('thread-a', '话题 A', [
      { id: 'a-u1', role: 'user', content: 'A 初始提问', createdAt: 1000 },
      { id: 'a-a1', role: 'assistant', content: 'A 初始回答', createdAt: 1001 },
    ]),
    makeThread('thread-b', '话题 B', [
      { id: 'b-u1', role: 'user', content: 'B 初始提问', createdAt: 2000 },
      { id: 'b-a1', role: 'assistant', content: 'B 初始回答', createdAt: 2001 },
    ]),
  ];
}

async function mountReader(mod, { format = 'md', initialThreads = makeInitialThreads(), indexHandler } = {}) {
  const { ReaderLayout, __harness, dbState, streamState, indexState } = mod;
  __harness.reset();
  dbState.reset(initialThreads);
  streamState.reset();
  indexState.reset(indexHandler);

  const props = {
    documentRecord: {
      id: 'doc-1',
      title: '测试书籍',
      fileName: format === 'pdf' ? 'book.pdf' : 'book.md',
      format,
      fileData: new ArrayBuffer(0),
      progress: 10,
      scrollTop: 0,
      currentPage: 1,
      totalPages: 3,
      wordCount: 100,
      addedAt: 1,
      lastReadAt: 1,
    },
    preferences: {},
    aiSettings: {
      profiles: [],
      chatProfileId: 'p1',
      translateProfileId: 'p1',
    },
    dataRevision: 0,
    onBackHome: () => {},
    onOpenSettings: () => {},
    onSelectChatProfile: () => {},
  };

  __harness.mount(() => ReaderLayout(props));
  await flush(10);
  __harness.render();
  __harness.flushEffects();
  return { __harness, dbState, streamState, indexState };
}

function contentsOf(messages) {
  return messages.map((m) => m.content);
}

const scenarios = [
  {
    name: '场景 1: 流式进行中切换话题（不得把 B 写回 A 或污染 B）',
    async run(mod) {
      const { __harness, dbState, streamState } = await mountReader(mod);
      assert.equal(__harness.sidebar.activeThreadId, 'thread-a');

      __harness.sidebar.onSendMessage('A 新提问');
      await flush();
      assert.equal(streamState.calls.length, 1);
      const reqA = streamState.calls[0];
      reqA.emitChunk('A 半截回答');

      // 切换到 B
      __harness.sidebar.onSelectThread('thread-b');
      assert.equal(reqA.signal.aborted, true, '切换话题应 abort 旧流');
      assert.equal(__harness.sidebar.activeThreadId, 'thread-b');
      assert.deepEqual(contentsOf(__harness.sidebar.messages), ['B 初始提问', 'B 初始回答']);
      assert.equal(__harness.sidebar.isStreaming, false);

      // 模拟旧流 abort 进入 .catch
      reqA.abort();
      await flush();

      assert.equal(__harness.sidebar.activeThreadId, 'thread-b');
      assert.deepEqual(contentsOf(__harness.sidebar.messages), ['B 初始提问', 'B 初始回答']);
      assert.equal(__harness.sidebar.isStreaming, false);

      const savedA = dbState.threads.get('thread-a');
      assert.ok(savedA, '线程 A 应仍存在');
      const aTexts = contentsOf(savedA.messages);
      assert.ok(!aTexts.includes('B 初始提问'), `线程 A 不得被写入 B 的消息: ${JSON.stringify(aTexts)}`);
      assert.ok(!aTexts.includes('B 初始回答'), `线程 A 不得被写入 B 的消息: ${JSON.stringify(aTexts)}`);
      assert.ok(aTexts.includes('A 初始提问'), '线程 A 应保留原有提问');
      assert.ok(aTexts.includes('A 新提问'), '线程 A 应保留本次提问');

      const savedB = dbState.threads.get('thread-b');
      assert.deepEqual(contentsOf(savedB.messages), ['B 初始提问', 'B 初始回答']);

      // 再验证晚到的 onDone / onError 也不得污染 A 或 B
      reqA.options.onDone?.('A 晚到完成');
      reqA.options.onError?.(new Error('A 晚到错误'));
      await flush();

      assert.equal(__harness.sidebar.activeThreadId, 'thread-b');
      assert.deepEqual(contentsOf(__harness.sidebar.messages), ['B 初始提问', 'B 初始回答']);
      const savedAAfter = dbState.threads.get('thread-a');
      assert.ok(!contentsOf(savedAAfter.messages).includes('A 晚到完成'), '晚到 onDone 不得覆盖 A');
      assert.ok(!contentsOf(savedAAfter.messages).includes('A 晚到错误'), '晚到 onError 不得覆盖 A');
      assert.ok(!contentsOf(savedAAfter.messages).includes('B 初始提问'), '线程 A 不得被写入 B 的消息');

      __harness.unmount();
    },
  },
  {
    name: '场景 2: 流式进行中新建话题（不得把 A 清空）',
    async run(mod) {
      const { __harness, dbState, streamState } = await mountReader(mod);
      assert.equal(__harness.sidebar.activeThreadId, 'thread-a');

      __harness.sidebar.onSendMessage('A 待保留提问');
      await flush();
      assert.equal(streamState.calls.length, 1);
      const reqA = streamState.calls[0];
      reqA.emitChunk('A 半截');

      // 新建话题
      __harness.sidebar.onCreateNewThread();
      assert.equal(reqA.signal.aborted, true, '新建话题应 abort 旧流');
      assert.equal(__harness.sidebar.activeThreadId, null);
      assert.deepEqual(__harness.sidebar.messages, []);
      assert.equal(__harness.sidebar.isStreaming, false);

      // 模拟旧流 abort 与晚到回调
      reqA.abort();
      await flush();
      reqA.options.onDone?.('A 晚到完成');
      await flush();

      assert.equal(__harness.sidebar.activeThreadId, null);
      assert.deepEqual(__harness.sidebar.messages, []);
      assert.equal(__harness.sidebar.isStreaming, false);

      const savedA = dbState.threads.get('thread-a');
      assert.ok(savedA, '线程 A 不得丢失');
      assert.ok(savedA.messages.length > 0, '线程 A 消息不得被清空');
      assert.ok(contentsOf(savedA.messages).includes('A 初始提问'), '线程 A 应保留初始提问');
      assert.ok(contentsOf(savedA.messages).includes('A 待保留提问'), '线程 A 应保留新提问');
      assert.ok(!contentsOf(savedA.messages).includes('A 晚到完成'), '晚到 onDone 不得覆盖 A');

      __harness.unmount();
    },
  },
  {
    name: '场景 3: 流式进行中删除话题 A（A 不得被 .catch 或晚到回调复活）',
    async run(mod) {
      const { __harness, dbState, streamState } = await mountReader(mod);
      assert.equal(__harness.sidebar.activeThreadId, 'thread-a');

      __harness.sidebar.onSendMessage('A 删除前提问');
      await flush();
      assert.equal(streamState.calls.length, 1);
      const reqA = streamState.calls[0];
      reqA.emitChunk('A 删除前半截');

      // 删除话题 A
      await __harness.sidebar.onDeleteThread('thread-a');
      assert.equal(reqA.signal.aborted, true, '删除正在流式的话题应 abort');

      // 模拟旧流 abort 进入 .catch + 晚到 onDone/onError
      reqA.abort();
      await flush();
      reqA.options.onDone?.('A 复活完成');
      reqA.options.onError?.(new Error('A 复活错误'));
      await flush();

      assert.equal(dbState.threads.has('thread-a'), false, 'DB 中线程 A 不得被复活');
      assert.equal(
        __harness.sidebar.threads.some((t) => t.id === 'thread-a'),
        false,
        'threads 列表中线程 A 不得被复活',
      );
      assert.equal(__harness.sidebar.activeThreadId, 'thread-b');
      assert.deepEqual(contentsOf(__harness.sidebar.messages), ['B 初始提问', 'B 初始回答']);
      assert.equal(__harness.sidebar.isStreaming, false);

      __harness.unmount();
    },
  },
  {
    name: '场景 4: 同话题连发（旧流 abort/晚到回调不得覆盖新流状态与持久化）',
    async run(mod) {
      const { __harness, dbState, streamState } = await mountReader(mod);

      __harness.sidebar.onSendMessage('第一问');
      await flush();
      assert.equal(streamState.calls.length, 1);
      const req1 = streamState.calls[0];
      req1.emitChunk('第一答半截');

      // 在第一流未完成时连发第二问
      __harness.sidebar.onSendMessage('第二问');
      await flush();
      assert.equal(req1.signal.aborted, true, '连发应 abort 第一流');
      assert.equal(streamState.calls.length, 2);
      const req2 = streamState.calls[1];
      req2.emitChunk('第二答半截');

      // 第一流 abort + 晚到回调
      req1.abort();
      await flush();
      req1.options.onDone?.('第一答晚到完整');
      req1.options.onError?.(new Error('第一答晚到错误'));
      await flush();

      assert.equal(__harness.sidebar.isStreaming, true, '旧流结束不得关闭新流 isStreaming');
      const midTexts = contentsOf(__harness.sidebar.messages);
      assert.ok(midTexts.includes('第二问'), 'UI 应保留第二问');
      assert.ok(midTexts.includes('第二答半截'), 'UI 应保留第二答半截');
      assert.ok(!midTexts.includes('第一答晚到完整'), '旧流 onDone 不得污染 UI');
      assert.ok(!midTexts.includes('第一答晚到错误'), '旧流 onError 不得污染 UI');

      const midSaved = dbState.threads.get('thread-a');
      assert.ok(contentsOf(midSaved.messages).includes('第二问'), '旧流不得回滚已持久化的第二问');

      // 完成第二流
      req2.done('第二答完整');
      await flush();

      assert.equal(__harness.sidebar.isStreaming, false);
      const finalTexts = contentsOf(__harness.sidebar.messages);
      assert.ok(finalTexts.includes('第二答完整'));
      assert.ok(!finalTexts.includes('第一答晚到完整'));
      const finalSaved = dbState.threads.get('thread-a');
      assert.ok(contentsOf(finalSaved.messages).includes('第二答完整'));
      assert.ok(!contentsOf(finalSaved.messages).includes('第一答晚到完整'));

      __harness.unmount();
    },
  },
  {
    name: '场景 5: await ensureContextIndex() 期间取消（切换 / 新建 / 删除 / 连发不得再发起流）',
    async run(mod) {
      // 5a: 构建中切换话题
      {
        const gate = deferred();
        const { __harness, dbState, streamState, indexState } = await mountReader(mod, {
          format: 'pdf',
          indexHandler: () => gate.promise,
        });
        __harness.sidebar.onSendMessage('PDF 提问 A');
        await flush();
        assert.ok(indexState.calls.length >= 1);
        assert.equal(streamState.calls.length, 0);

        __harness.sidebar.onSelectThread('thread-b');
        gate.resolve({ docId: 'doc-1', chunks: [] });
        await flush();

        assert.equal(streamState.calls.length, 0, '5a: 切换话题后索引完成不得再发起 streamCompletion');
        assert.equal(__harness.sidebar.activeThreadId, 'thread-b');
        assert.deepEqual(contentsOf(__harness.sidebar.messages), ['B 初始提问', 'B 初始回答']);
        assert.equal(__harness.sidebar.isStreaming, false);
        assert.ok(!contentsOf(dbState.threads.get('thread-a').messages).includes('B 初始提问'));
        __harness.unmount();
      }

      // 5b: 构建中新建话题
      {
        const gate = deferred();
        const { __harness, dbState, streamState, indexState } = await mountReader(mod, {
          format: 'pdf',
          indexHandler: () => gate.promise,
        });
        __harness.sidebar.onSendMessage('PDF 提问新');
        await flush();
        assert.ok(indexState.calls.length >= 1);

        __harness.sidebar.onCreateNewThread();
        gate.resolve({ docId: 'doc-1', chunks: [] });
        await flush();

        assert.equal(streamState.calls.length, 0, '5b: 新建话题后索引完成不得再发起 streamCompletion');
        assert.equal(__harness.sidebar.activeThreadId, null);
        assert.deepEqual(__harness.sidebar.messages, []);
        assert.equal(__harness.sidebar.isStreaming, false);
        assert.ok(contentsOf(dbState.threads.get('thread-a').messages).includes('PDF 提问新'));
        __harness.unmount();
      }

      // 5c: 构建中删除话题 A
      {
        const gate = deferred();
        const { __harness, dbState, streamState, indexState } = await mountReader(mod, {
          format: 'pdf',
          indexHandler: () => gate.promise,
        });
        __harness.sidebar.onSendMessage('PDF 删除前提问');
        await flush();
        assert.ok(indexState.calls.length >= 1);

        await __harness.sidebar.onDeleteThread('thread-a');
        gate.resolve({ docId: 'doc-1', chunks: [] });
        await flush();

        assert.equal(streamState.calls.length, 0, '5c: 删除话题后索引完成不得再发起 streamCompletion');
        assert.equal(dbState.threads.has('thread-a'), false, '5c: 线程 A 不得被复活');
        assert.equal(__harness.sidebar.activeThreadId, 'thread-b');
        __harness.unmount();
      }

      // 5d: 构建中连发（只允许第二次真正发起流）
      {
        const gate1 = deferred();
        const gate2 = deferred();
        let n = 0;
        const { __harness, streamState, indexState } = await mountReader(mod, {
          format: 'pdf',
          indexHandler: () => {
            n += 1;
            return n === 1 ? gate1.promise : gate2.promise;
          },
        });
        __harness.sidebar.onSendMessage('PDF 连发 1');
        __harness.sidebar.onSendMessage('PDF 连发 2');
        await flush();
        assert.ok(indexState.calls.length >= 2);

        gate1.resolve({ docId: 'doc-1', chunks: [] });
        await flush(30);
        assert.equal(streamState.calls.length, 0, '5d: 第一次过期请求不得发起 streamCompletion');

        gate2.resolve({ docId: 'doc-1', chunks: [] });
        await flush(30);
        assert.equal(streamState.calls.length, 1, '5d: 只有第二次请求允许发起 streamCompletion');
        __harness.unmount();
      }
    },
  },
];

async function main() {
  globalThis.window = {
    setTimeout: () => 0,
    clearTimeout: () => {},
    getSelection: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const { mod, cleanup } = await loadReaderLayout();
  let failures = 0;
  try {
    for (const scenario of scenarios) {
      try {
        await scenario.run(mod);
        console.log(`OK   ${scenario.name}`);
      } catch (err) {
        failures += 1;
        console.error(`FAIL ${scenario.name}\n  ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    cleanup();
  }

  if (failures > 0) {
    console.error(`\n${failures} scenario(s) failed.`);
    process.exit(1);
  }
  console.log('\nAll chat stream race assertions passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
