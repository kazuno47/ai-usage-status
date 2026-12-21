import { execFile, ChildProcess } from 'node:child_process';
import { parseUsage, ProviderUsage } from './usageParser';
export class UsageError extends Error {
  constructor(public readonly kind: 'missing' | 'execution' | 'json') {
    super(kind === 'missing' ? 'codexbar が PATH 上に見つかりません。CodexBar CLIをインストールし、Cursor / VS Codeを再起動してください。'
      : kind === 'json' ? 'CodexBarのJSON出力を読み取れませんでした。次回の更新で再試行します。'
        : 'CodexBarのUsage取得に失敗しました（実行エラーまたはタイムアウト）。次回の更新で再試行します。');
  }
}
export class CodexBarClient {
  private cancel?: () => void;
  private disposed = false;
  constructor(private readonly timeoutMs = 45_000, private readonly killGraceMs = 2_000) {}
  fetch(): Promise<ProviderUsage[]> {
    if (this.disposed) return Promise.reject(new UsageError('execution'));
    return new Promise((resolve, reject) => {
      let settled = false;
      const stop = (target: ChildProcess): void => {
        target.kill('SIGTERM');
        setTimeout(() => { target.kill('SIGKILL'); }, this.killGraceMs).unref();
      };
      const cancel = (): void => {
        settle(() => reject(new UsageError('execution')));
        stop(child);
      };
      // Do not pass execFile's timeout option: it only sends SIGTERM, waits for exit, and cannot be
      // cancelled on dispose. Deadline and disposal share this timer + force-stop path instead.
      const deadline = setTimeout(cancel, this.timeoutMs);
      const settle = (finish: () => void): void => {
        if (settled) return; // A callback that arrives after the deadline or disposal is ignored.
        settled = true;
        clearTimeout(deadline);
        if (this.cancel === cancel) this.cancel = undefined;
        finish();
      };
      const child = execFile('codexbar', ['dashboard', '--identity', 'redacted'], { maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', windowsHide: true }, (error, stdout) => settle(() => {
        // Some dashboards can return usable per-provider data with a nonzero exit.
        if (error && (error.code === 'ENOENT' || error.killed || !stdout.trim())) {
          reject(new UsageError(error.code === 'ENOENT' ? 'missing' : 'execution')); return;
        }
        try { resolve(parseUsage(stdout)); } catch { reject(new UsageError(error ? 'execution' : 'json')); }
      }));
      if (!settled) this.cancel = cancel;
    });
  }
  dispose(): void {
    this.disposed = true;
    const cancel = this.cancel;
    this.cancel = undefined;
    cancel?.();
  }
}
