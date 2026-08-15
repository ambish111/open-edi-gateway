/**
 * Port: where example documents come from.
 *
 * A sample is a real (anonymised) document kept alongside a mapping, for
 * demonstrating the engine and for onboarding a trading partner. It is
 * deliberately *not* generated: a generated document proves the mapping is
 * self-consistent, while a real one shows what actually arrives on the wire.
 */

import type { MappingId } from './mapping-repository.port';

export interface SampleRepositoryPort {
  /** Returns the sample document's text, or null when there is none. */
  loadSample(id: MappingId): Promise<string | null>;
}
