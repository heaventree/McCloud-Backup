/**
 * Unit tests for the per-file retry in the backup runner.
 * The runner's database, storage and agent modules are mocked: only withRetry is tested.
 */
jest.mock('../../../server/prisma', () => ({ __esModule: true, default: {} }));
jest.mock('../../../server/utils/logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }));
jest.mock('../../../server/engine/retention', () => ({ enforceRetention: jest.fn() }));
jest.mock('../../../server/engine/alerts', () => ({ alert: jest.fn() }));
jest.mock('../../../server/engine/destinations/s3', () => ({}));
jest.mock('../../../server/engine/destinations/rclone', () => ({}));
jest.mock('../../../server/engine/agents', () => ({ getAgent: jest.fn() }));

import { withRetry, isTransient } from '../../../server/engine/runner';

const noSleep = () => Promise.resolve();

describe('backup file retry', () => {
  it('retries a file the host dropped and returns the later result', async () => {
    const fn = jest.fn()
      .mockRejectedValueOnce(new Error('Job "files-uploads-2.tar.gz" exited null: '))
      .mockResolvedValueOnce(1234);

    await expect(withRetry('files-uploads-2.tar.gz', fn, {}, [1, 1], noSleep)).resolves.toBe(1234);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('gives up after the last delay and throws the last error', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('Connection to ssh-node-gb1.hosting.stackcp.net closed by remote host.'));

    await expect(withRetry('files-core.tar.gz', fn, {}, [1, 1], noSleep)).rejects.toThrow('closed by remote host');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('does not retry a real failure such as a bad command or a size mismatch', async () => {
    const fn = jest.fn().mockRejectedValue(new Error('Verify failed for files.tar.gz: sent 10 bytes, stored 9'));

    await expect(withRetry('files.tar.gz', fn, {}, [1, 1], noSleep)).rejects.toThrow('Verify failed');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('treats only connection drops as transient', () => {
    expect(isTransient('Job "db.sql.gz" exited null: ')).toBe(true);
    expect(isTransient('read ECONNRESET')).toBe(true);
    expect(isTransient('Job "files.tar.gz" exited 2: tar: Cannot open')).toBe(false);
    expect(isTransient('Job "files.tar.gz" exited undefined: ')).toBe(true);
    expect(isTransient('Job "files.tar.gz" exited 2: read ECONNRESET')).toBe(false);
    expect(isTransient('Verify failed for EPIPE.tar.gz: sent 10 bytes, stored 9')).toBe(false);
  });
});
