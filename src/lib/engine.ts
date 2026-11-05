export type EngineScore =
  | { kind: 'cp'; value: number }
  | { kind: 'mate'; value: number };

export interface EngineResult {
  depth: number;
  line: number;
  score: EngineScore;
  pv: string[];
}

export type EngineListener = (result: EngineResult) => void;
export type EngineErrorListener = (error: Error) => void;

const workerUrl = '/engine/stockfish-19-lite-single.js';
let worker: Worker | undefined;
let readyPromise: Promise<void> | undefined;
let resolveReady: (() => void) | undefined;
let rejectReady: ((error: Error) => void) | undefined;
let searchActive = false;
let stopResolver: (() => void) | undefined;
let stopTimer: number | undefined;
let stopPromise: Promise<void> | undefined;
let requestId = 0;
let currentFen = '';
let currentDepth = 10;
let multiPv = 1;
const listeners = new Set<EngineListener>();
const errorListeners = new Set<EngineErrorListener>();

export function parseEngineInfo(line: string, rootSide: 'w' | 'b'): EngineResult | undefined {
  if (!line.startsWith('info ')) return undefined;
  const depth = line.match(/\bdepth (\d+)/);
  const score = line.match(/\bscore (cp|mate) (-?\d+)/);
  const pv = line.match(/\bpv (.+)$/);
  if (!depth || !score || !pv) return undefined;

  const value = Number(score[2]) * (rootSide === 'w' ? 1 : -1);
  return {
    depth: Number(depth[1]),
    line: Number(line.match(/\bmultipv (\d+)/)?.[1] || 1),
    score: score[1] === 'mate' ? { kind: 'mate', value } : { kind: 'cp', value },
    pv: pv[1].trim().split(/\s+/),
  };
}

function finishStop() {
  searchActive = false;
  if (stopTimer !== undefined) window.clearTimeout(stopTimer);
  stopTimer = undefined;
  const resolve = stopResolver;
  stopResolver = undefined;
  stopPromise = undefined;
  resolve?.();
}

function handleMessage(message: string) {
  for (const line of message.split(/\r?\n/)) {
    if (line === 'uciok') {
      worker?.postMessage('isready');
      continue;
    }
    if (line === 'readyok') {
      resolveReady?.();
      resolveReady = undefined;
      rejectReady = undefined;
      continue;
    }
    if (line.startsWith('bestmove ')) {
      finishStop();
      continue;
    }
    if (currentFen) {
      const result = parseEngineInfo(line, currentFen.split(' ')[1] === 'b' ? 'b' : 'w');
      if (result) listeners.forEach((listener) => listener(result));
    }
  }
}

function ensureWorker() {
  if (!worker) {
    readyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    worker = new Worker(workerUrl);
    worker.onmessage = (event: MessageEvent<string>) => handleMessage(String(event.data));
    worker.onerror = (event) => {
      const error = new Error(event.message || 'Stockfish worker failed to start.');
      searchActive = false;
      rejectReady?.(error);
      rejectReady = undefined;
      resolveReady = undefined;
      errorListeners.forEach((listener) => listener(error));
    };
    worker.postMessage('uci');
  }
  return readyPromise!;
}

async function stopCurrentSearch() {
  if (!worker || !searchActive) return;
  if (!stopPromise) {
    stopPromise = new Promise<void>((resolve) => {
    stopResolver = resolve;
    stopTimer = window.setTimeout(finishStop, 1200);
    worker?.postMessage('stop');
    });
  }
  await stopPromise;
}

export async function startAnalysis(fen: string, depth = 10) {
  const thisRequest = ++requestId;
  await stopCurrentSearch();
  await ensureWorker();
  if (thisRequest !== requestId) return;

  currentFen = fen;
  currentDepth = Math.max(1, Math.min(30, Math.floor(depth)));
  worker!.postMessage(`setoption name MultiPV value ${multiPv}`);
  worker!.postMessage(`position fen ${fen}`);
  searchActive = true;
  worker!.postMessage(`go depth ${currentDepth}`);
}

export async function stopAnalysis() {
  requestId += 1;
  await stopCurrentSearch();
}

export async function setMultiPv(lines: number) {
  const bounded = Math.max(1, Math.min(3, Math.floor(lines)));
  if (bounded === multiPv) return;
  multiPv = bounded;
  if (searchActive && currentFen) await startAnalysis(currentFen, currentDepth);
}

export function subscribeToResults(listener: EngineListener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function subscribeToErrors(listener: EngineErrorListener) {
  errorListeners.add(listener);
  return () => errorListeners.delete(listener);
}