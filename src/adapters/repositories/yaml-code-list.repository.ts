/**
 * CodeListRepositoryPort backed by YAML files in a directory.
 *
 * Translates between the outside world (files, YAML, zod-validated shapes) and
 * the domain's `CodeList` entity. The Application layer never sees any of this.
 */

import type { CodeList, CodeListEntry } from '../../domain/entities/code-list';
import { MappingError } from '../../domain/errors/mapping-error';
import type { CodeListRepositoryPort } from '../../application/ports/code-list-repository.port';
import {
  codeListFileSchema,
  describeSchemaError,
  type RawCodeList,
} from '../../infrastructure/schema/mapping.schema';
import {
  YamlReadError,
  type YamlFileReader,
} from '../../infrastructure/yaml/yaml-file-reader';

export interface YamlCodeListRepositoryOptions {
  /** Directory holding `*.yaml` code list files. */
  readonly directory: string;
}

export class YamlCodeListRepository implements CodeListRepositoryPort {
  private readonly reader: YamlFileReader;
  private readonly directory: string;
  private cache: Map<string, CodeList> | undefined;

  constructor(reader: YamlFileReader, options: YamlCodeListRepositoryOptions) {
    this.reader = reader;
    this.directory = options.directory;
  }

  async loadCodeLists(): Promise<Map<string, CodeList>> {
    if (this.cache) return new Map(this.cache);

    const lists = new Map<string, CodeList>();
    if (!this.reader.exists(this.directory)) {
      this.cache = lists;
      return new Map(lists);
    }

    for (const file of this.reader.listYamlFiles(this.directory)) {
      for (const raw of this.readFile(file)) {
        const list = toCodeList(raw);
        const existing = lists.get(list.id);
        if (existing) {
          throw new MappingError(
            'duplicate_code_list',
            `Code list "${list.id}" is defined more than once.`,
            file,
          );
        }
        lists.set(list.id, list);
      }
    }

    this.cache = lists;
    return new Map(lists);
  }

  private readFile(file: string): RawCodeList[] {
    let contents: unknown;
    try {
      contents = this.reader.readYaml(file);
    } catch (error) {
      if (error instanceof YamlReadError) {
        throw new MappingError('code_list_unreadable', error.message, file);
      }
      throw error;
    }

    const parsed = codeListFileSchema.safeParse(contents);
    if (!parsed.success) {
      throw new MappingError(
        'code_list_invalid',
        describeSchemaError(parsed.error, file),
        file,
      );
    }
    return 'codeLists' in parsed.data ? parsed.data.codeLists : [parsed.data];
  }
}

/** Converts the validated YAML shape into the domain entity. */
function toCodeList(raw: RawCodeList): CodeList {
  const codes: CodeListEntry[] = raw.codes.map((entry) =>
    typeof entry === 'string' ? { code: entry } : entry,
  );
  return { id: raw.id, ...(raw.name ? { name: raw.name } : {}), codes };
}
