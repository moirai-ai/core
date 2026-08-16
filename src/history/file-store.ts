import { type FileHandle, mkdir, open, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { type MoiraiEvent } from '../runs/model.js';
import { validate } from '../utils/validation.js';
import { HistoryError } from './history-error.js';
import { RUN_SNAPSHOT_SCHEMA, type RunSnapshot } from './model.js';
import { type RunStore } from './store.js';

/** Which run's history to work with, under a `.moirai` directory. */
export interface RunHistoryLocation {
  /** The `.moirai` directory the history lives under. */
  dir: string;
  flowId: string;
  runId: string;
}

/**
 * A {@link RunStore} kept on disk under `<dir>/history/<flowId>/<runId>`: events are appended to
 * `events.jsonl` as they are emitted, and the checkpoint is written to `state.json` through a
 * temporary file and a rename, so a process that dies mid-write leaves the previous one intact.
 * Checkpoints written while one is still being flushed collapse into a single later write — only
 * the newest state matters.
 */
export class FileRunStore implements RunStore {
  // The layout of a run's history on disk.
  static readonly #HISTORY_DIR = 'history';
  static readonly #EVENTS_FILE = 'events.jsonl';
  static readonly #STATE_FILE = 'state.json';

  readonly #runDir: string;
  readonly #events: FileHandle;

  #appendChain: Promise<void> = Promise.resolve();
  #pendingSnapshot: RunSnapshot | undefined;
  #activeFlush: Promise<void> | undefined;

  private constructor(runDir: string, events: FileHandle) {
    this.#runDir = runDir;
    this.#events = events;
  }

  /** Create the run's history directory and open its event log for appending. */
  static async open(location: RunHistoryLocation): Promise<FileRunStore> {
    const runDir = FileRunStore.resolveRunDir(location);

    await mkdir(runDir, { recursive: true });

    return new FileRunStore(runDir, await open(path.join(runDir, FileRunStore.#EVENTS_FILE), 'a'));
  }

  /** Read the checkpoint a run was left at, validated against the current snapshot layout. */
  static async read(location: RunHistoryLocation): Promise<RunSnapshot> {
    const statePath = path.join(FileRunStore.resolveRunDir(location), FileRunStore.#STATE_FILE);
    let content: string;

    try {
      content = await readFile(statePath, 'utf8');
    } catch (error) {
      throw new HistoryError(`Run "${location.runId}" has no checkpoint at ${statePath}.`, {
        cause: error,
      });
    }

    return validate(RUN_SNAPSHOT_SCHEMA, FileRunStore.#parse(content, statePath), statePath);
  }

  /** Where every run of a workspace is kept: `<dir>/history`. */
  static resolveHistoryDir(dir: string): string {
    return path.join(dir, FileRunStore.#HISTORY_DIR);
  }

  /** Where one run's history is kept: `<dir>/history/<flowId>/<runId>`. */
  static resolveRunDir(location: RunHistoryLocation): string {
    return path.join(FileRunStore.resolveHistoryDir(location.dir), location.flowId, location.runId);
  }

  append(event: MoiraiEvent): Promise<void> {
    this.#appendChain = this.#appendChain.then(async () => {
      await this.#events.write(`${JSON.stringify(event)}\n`);
    });

    return this.#appendChain;
  }

  save(snapshot: RunSnapshot): Promise<void> {
    this.#pendingSnapshot = snapshot;
    this.#activeFlush ??= this.#flush();

    return this.#activeFlush;
  }

  async close(): Promise<void> {
    await this.#activeFlush;
    await this.#appendChain;
    await this.#events.close();
  }

  /** Write pending checkpoints until none is left, so a burst of saves costs one write. */
  async #flush(): Promise<void> {
    while (this.#pendingSnapshot) {
      const snapshot = this.#pendingSnapshot;
      const tempPath = path.join(this.#runDir, `${FileRunStore.#STATE_FILE}.tmp`);

      this.#pendingSnapshot = undefined;

      await writeFile(tempPath, `${JSON.stringify(snapshot, null, 2)}\n`);
      await rename(tempPath, path.join(this.#runDir, FileRunStore.#STATE_FILE));
    }

    this.#activeFlush = undefined;
  }

  static #parse(content: string, source: string): unknown {
    try {
      return JSON.parse(content);
    } catch (error) {
      throw new HistoryError(`Checkpoint ${source} is not valid JSON.`, { cause: error });
    }
  }
}
