/**
 * SampleRepositoryPort backed by files on disk.
 *
 * Layout mirrors the mappings directory:
 *   <root>/<version>/<transactionSet>.edi
 *
 * A missing sample is not an error — most mappings will not have one, and the
 * caller is expected to fall back to a generated document.
 */

import { join } from 'node:path';
import type { SampleRepositoryPort } from '../../application/ports/sample-repository.port';
import type { MappingId } from '../../application/ports/mapping-repository.port';
import type { TextFileReader } from '../../infrastructure/fs/text-file-reader';

export interface FileSampleRepositoryOptions {
  readonly directory: string;
  readonly defaultVersion?: string;
  /** File extension samples are stored with. */
  readonly extension?: string;
}

export class FileSampleRepository implements SampleRepositoryPort {
  private readonly reader: TextFileReader;
  private readonly directory: string;
  private readonly defaultVersion: string | undefined;
  private readonly extension: string;

  constructor(reader: TextFileReader, options: FileSampleRepositoryOptions) {
    this.reader = reader;
    this.directory = options.directory;
    this.defaultVersion = options.defaultVersion;
    this.extension = options.extension ?? '.edi';
  }

  async loadSample(id: MappingId): Promise<string | null> {
    const version = id.version ?? this.defaultVersion;
    if (!version) return null;

    const file = join(this.directory, version, `${id.transactionSet}${this.extension}`);
    if (!this.reader.exists(file)) return null;
    return this.reader.readText(file);
  }
}
