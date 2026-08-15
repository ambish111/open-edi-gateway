/**
 * The composition root.
 *
 * This is the ONLY file allowed to import from every layer at once, and the
 * only place that constructs concrete adapters. Everything else receives its
 * collaborators through its constructor.
 *
 * Both entry points — `cli.ts` and `index.ts` — go through here, so there is
 * exactly one description of how this system is wired.
 */

import { join } from 'node:path';
import type { CodeListRepositoryPort } from '../../application/ports/code-list-repository.port';
import type { MappingRepositoryPort } from '../../application/ports/mapping-repository.port';
import type { SampleRepositoryPort } from '../../application/ports/sample-repository.port';
import { GenerateInvalidDocumentUseCase } from '../../application/use-cases/generate-invalid-document.use-case';
import { GenerateRuleViolationUseCase } from '../../application/use-cases/generate-rule-violation.use-case';
import { GenerateValidDocumentUseCase } from '../../application/use-cases/generate-valid-document.use-case';
import { LoadResolvedMappingUseCase } from '../../application/use-cases/load-resolved-mapping.use-case';
import { ParseDocumentUseCase } from '../../application/use-cases/parse-document.use-case';
import { ProjectDocumentUseCase } from '../../application/use-cases/project-document.use-case';
import { ValidateDocumentUseCase } from '../../application/use-cases/validate-document.use-case';
import { EMPTY_ROADMAP, loadRoadmap, type Roadmap } from '../../adapters/http/roadmap';
import { FileSampleRepository } from '../../adapters/repositories/file-sample.repository';
import { YamlCodeListRepository } from '../../adapters/repositories/yaml-code-list.repository';
import { YamlMappingRepository } from '../../adapters/repositories/yaml-mapping.repository';
import { createTextFileReader, type TextFileReader } from '../fs/text-file-reader';
import { createYamlFileReader, type YamlFileReader } from '../yaml/yaml-file-reader';

/** Where the engine looks for its data, and how it is wired. */
export interface ContainerOptions {
  /** Directory of mapping files, one subdirectory per standard version. */
  readonly mappingsDirectory?: string;
  /** Directory of code list files. */
  readonly codeListsDirectory?: string;
  /** Directory of example documents, one subdirectory per mapping set. */
  readonly samplesDirectory?: string;
  /** Data file listing transaction sets that are planned but not implemented. */
  readonly roadmapFile?: string;
  /** Standard version used when a caller does not name one. */
  readonly defaultVersion?: string;
  /**
   * Replace either repository — the seam that makes a database-backed or
   * HTTP-backed mapping store a drop-in change with no use-case edits.
   */
  readonly mappingRepository?: MappingRepositoryPort;
  readonly codeListRepository?: CodeListRepositoryPort;
  readonly sampleRepository?: SampleRepositoryPort;
  readonly fileReader?: YamlFileReader;
  readonly textReader?: TextFileReader;
}

export interface Container {
  readonly loadResolvedMapping: LoadResolvedMappingUseCase;
  readonly parseDocument: ParseDocumentUseCase;
  readonly projectDocument: ProjectDocumentUseCase;
  readonly validateDocument: ValidateDocumentUseCase;
  readonly generateValidDocument: GenerateValidDocumentUseCase;
  readonly generateInvalidDocument: GenerateInvalidDocumentUseCase;
  readonly generateRuleViolation: GenerateRuleViolationUseCase;
  readonly mappingRepository: MappingRepositoryPort;
  readonly codeListRepository: CodeListRepositoryPort;
  readonly sampleRepository: SampleRepositoryPort;
  /** Presentation data for document types with no mapping yet. */
  readonly roadmap: Roadmap;
}

/** Package-relative defaults, so the engine works with zero configuration. */
const PACKAGE_ROOT = join(__dirname, '..', '..', '..');
export const DEFAULT_MAPPINGS_DIRECTORY = join(PACKAGE_ROOT, 'mappings');
export const DEFAULT_CODE_LISTS_DIRECTORY = join(PACKAGE_ROOT, 'codelists');
export const DEFAULT_SAMPLES_DIRECTORY = join(PACKAGE_ROOT, 'samples');
export const DEFAULT_ROADMAP_FILE = join(PACKAGE_ROOT, 'roadmap.yaml');
/**
 * Names the mapping-set directory under `mappings/`, not the X12 release code.
 * The release code (`004010`) lives inside each mapping file as `version:`.
 */
export const DEFAULT_VERSION = 'x12-4010';

export function createContainer(options: ContainerOptions = {}): Container {
  const fileReader = options.fileReader ?? createYamlFileReader();
  const textReader = options.textReader ?? createTextFileReader();

  const mappingRepository =
    options.mappingRepository ??
    new YamlMappingRepository(fileReader, {
      directory: options.mappingsDirectory ?? DEFAULT_MAPPINGS_DIRECTORY,
      defaultVersion: options.defaultVersion ?? DEFAULT_VERSION,
    });

  const codeListRepository =
    options.codeListRepository ??
    new YamlCodeListRepository(fileReader, {
      directory: options.codeListsDirectory ?? DEFAULT_CODE_LISTS_DIRECTORY,
    });

  const sampleRepository =
    options.sampleRepository ??
    new FileSampleRepository(textReader, {
      directory: options.samplesDirectory ?? DEFAULT_SAMPLES_DIRECTORY,
      defaultVersion: options.defaultVersion ?? DEFAULT_VERSION,
    });

  // A missing or broken roadmap file must not stop the engine starting.
  let roadmap: Roadmap = EMPTY_ROADMAP;
  try {
    roadmap = loadRoadmap(fileReader, options.roadmapFile ?? DEFAULT_ROADMAP_FILE);
  } catch {
    roadmap = EMPTY_ROADMAP;
  }

  return {
    loadResolvedMapping: new LoadResolvedMappingUseCase(mappingRepository, codeListRepository),
    parseDocument: new ParseDocumentUseCase(),
    projectDocument: new ProjectDocumentUseCase(),
    validateDocument: new ValidateDocumentUseCase(),
    generateValidDocument: new GenerateValidDocumentUseCase(),
    generateInvalidDocument: new GenerateInvalidDocumentUseCase(),
    generateRuleViolation: new GenerateRuleViolationUseCase(),
    mappingRepository,
    codeListRepository,
    sampleRepository,
    roadmap,
  };
}
