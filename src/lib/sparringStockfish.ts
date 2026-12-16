const workerUrl = '/engine/stockfish-19-lite-single.js';

export class SparringStockfish {
  private readonly worker: Worker;
  private readyPromise: Promise<void>;
  private resolveReady?: () => void;
  private rejectReady?: (error: Error) => void;
  private pendingMove?: { resolve: (uci: string) => void; reject: (error: Error) => void };

  constructor() {
    this.readyPromise = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    void this.readyPromise.catch(() => undefined);
    this.worker = new Worker(workerUrl);
    this.worker.onmessage = (event: MessageEvent<string>) => this.handleMessage(String(event.data));
    this.worker.onerror = (event) => {
      const error = new Error(event.message || 'Stockfish failed to start.');
      this.rejectReady?.(error);
      this.pendingMove?.reject(error);
      this.pendingMove = undefined;
    };
    this.worker.postMessage('uci');
  }

  private handleMessage(message: string) {
    for (const line of message.split(/\r?\n/)) {
      if (line === 'uciok') {
        this.worker.postMessage('isready');
      } else if (line === 'readyok') {
        this.resolveReady?.();
        this.resolveReady = undefined;
        this.rejectReady = undefined;
      } else if (line.startsWith('bestmove ')) {
        const move = line.split(/\s+/)[1];
        const pending = this.pendingMove;
        this.pendingMove = undefined;
        if (!pending) continue;
        if (!move || move === '(none)' || move === '0000') pending.reject(new Error('Stockfish found no legal move.'));
        else pending.resolve(move);
      }
    }
  }

  async move(fen: string, level: number) {
    await this.readyPromise;
    if (this.pendingMove) throw new Error('Stockfish is already searching for a move.');
    const result = new Promise<string>((resolve, reject) => {
      this.pendingMove = { resolve, reject };
    });
    this.worker.postMessage(`setoption name Skill Level value ${Math.max(0, Math.min(20, Math.floor(level)))}`);
    this.worker.postMessage(`position fen ${fen}`);
    this.worker.postMessage('go depth 10');
    return result;
  }

  close() {
    const error = new Error('Stockfish search was cancelled.');
    this.rejectReady?.(error);
    this.rejectReady = undefined;
    this.pendingMove?.reject(error);
    this.pendingMove = undefined;
    this.worker.terminate();
  }
}
