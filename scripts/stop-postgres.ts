import { spawn, type ChildProcess } from 'child_process';
import { rmSync } from 'fs';
import path from 'path';
import type EmbeddedPostgres from 'embedded-postgres';

/**
 * Ends a throwaway test database and removes its folder.
 * `pg.stop()` kills the programs of the database one by one on Windows. One of them often survives that, runs for ever
 * and keeps the folder. The database's own stop command ends all of them.
 */
export async function stopPostgres(pg: EmbeddedPostgres, dataDir: string) {
  const running = pg as unknown as { process?: ChildProcess };
  const server = running.process;
  if (server && server.exitCode === null) {
    const command = path.join(path.dirname(server.spawnfile), process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl');
    const stopped = await new Promise<boolean>((resolve) => {
      spawn(command, ['stop', '-D', dataDir, '-m', 'immediate', '-w', '-t', '15'], { stdio: 'ignore', windowsHide: true })
        .on('error', () => resolve(false))
        .on('exit', (code) => resolve(code === 0));
    });
    if (stopped) running.process = undefined;
    // A slow stop must not hang the tests
    else await Promise.race([pg.stop().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 20000))]);
  }
  try {
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    // Something still holds a file; the folder is in the temporary folder of the system
  }
}
