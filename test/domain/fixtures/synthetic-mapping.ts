/**
 * A synthetic, deliberately non-real transaction set used by the domain tests.
 *
 * Built as plain domain objects: no YAML, no repository, no file system. If a
 * domain test ever needs a real mapping file to pass, the dependency rule has
 * been broken.
 *
 * Shape:
 *   HDR                      required, once
 *   PTY_LOOP  (trigger PTY)  0..3   -> header.parties[]
 *     PTY                    1..1   <- trigger tag is also the first child
 *     ADR                    0..2
 *   ITEM_LOOP (trigger ITM)  1..50  -> line_items[]
 *     ITM                    1..1   <- trigger tag is also the first child
 *     DSC                    0..1
 *     CHG_LOOP (trigger CHG) 0..5   -> charges[]   (2nd level of nesting)
 *       CHG                  1..1   <- trigger tag is also the first child
 *       CMT                  0..1
 *   TLR                      0..1
 */

import type { CodeList } from '../../../src/domain/entities/code-list';
import type {
  MappingDef,
  ResolvedMapping,
  SegmentDef,
  LoopDef,
} from '../../../src/domain/entities/mapping';

const HDR: SegmentDef = {
  kind: 'segment',
  segment: 'HDR',
  minOccurs: 1,
  maxOccurs: 1,
  jsonPath: 'header',
  elements: [
    { position: 1, field: 'purpose_code', codesRef: 'purpose_codes', required: true },
    { position: 2, field: 'order_number', type: 'string', required: true, maxLength: 10 },
    { position: 3, field: 'order_date', type: 'date', format: 'CCYYMMDD', required: true },
    { position: 4, field: 'order_type_code', codesRef: 'order_type_codes' },
  ],
};

const PTY_LOOP: LoopDef = {
  kind: 'loop',
  loop: 'PTY_LOOP',
  triggerSegment: 'PTY',
  minOccurs: 0,
  maxOccurs: 3,
  jsonPath: 'header.parties[]',
  segments: [
    {
      kind: 'segment',
      segment: 'PTY',
      minOccurs: 1,
      maxOccurs: 1,
      elements: [
        { position: 1, field: 'entity_code', codesRef: 'entity_codes', required: true },
        { position: 2, field: 'name', type: 'string' },
      ],
    },
    {
      kind: 'segment',
      segment: 'ADR',
      minOccurs: 0,
      maxOccurs: 2,
      jsonPath: 'address_lines[]',
      elements: [{ position: 1, field: 'line', type: 'string', required: true }],
    },
  ],
};

const CHG_LOOP: LoopDef = {
  kind: 'loop',
  loop: 'CHG_LOOP',
  triggerSegment: 'CHG',
  minOccurs: 0,
  maxOccurs: 5,
  jsonPath: 'charges[]',
  segments: [
    {
      kind: 'segment',
      segment: 'CHG',
      minOccurs: 1,
      maxOccurs: 1,
      elements: [
        { position: 1, field: 'indicator', codes: ['A', 'C'], required: true },
        { position: 2, field: 'amount', type: 'number' },
      ],
    },
    {
      kind: 'segment',
      segment: 'CMT',
      minOccurs: 0,
      maxOccurs: 1,
      elements: [{ position: 1, field: 'comment', type: 'string' }],
    },
  ],
};

const ITEM_LOOP: LoopDef = {
  kind: 'loop',
  loop: 'ITEM_LOOP',
  triggerSegment: 'ITM',
  minOccurs: 1,
  maxOccurs: 50,
  jsonPath: 'line_items[]',
  segments: [
    {
      kind: 'segment',
      segment: 'ITM',
      minOccurs: 1,
      maxOccurs: 1,
      elements: [
        { position: 1, field: 'line_number', type: 'integer', required: true },
        { position: 2, field: 'quantity', type: 'number', required: true },
        { position: 3, field: 'unit_price', type: 'number' },
        { position: 4, field: 'uom', codesRef: 'uom_codes' },
      ],
    },
    {
      kind: 'segment',
      segment: 'DSC',
      minOccurs: 0,
      maxOccurs: 1,
      elements: [{ position: 1, field: 'description', type: 'string' }],
    },
    CHG_LOOP,
  ],
};

const TLR: SegmentDef = {
  kind: 'segment',
  segment: 'TLR',
  minOccurs: 0,
  maxOccurs: 1,
  jsonPath: 'trailer',
  elements: [{ position: 1, field: 'line_count', type: 'integer', required: true }],
};

export const SYNTHETIC_MAPPING: MappingDef = {
  transactionSet: 'XYZ',
  version: '000000',
  name: 'Synthetic Test Document',
  root: [HDR, PTY_LOOP, ITEM_LOOP, TLR],
};

export const SYNTHETIC_CODE_LISTS: ReadonlyMap<string, CodeList> = new Map<string, CodeList>([
  [
    'purpose_codes',
    { id: 'purpose_codes', codes: [{ code: '00' }, { code: '01' }, { code: '05' }] },
  ],
  [
    'order_type_codes',
    { id: 'order_type_codes', codes: [{ code: 'SA' }, { code: 'BK' }, { code: 'DS' }] },
  ],
  [
    'entity_codes',
    { id: 'entity_codes', codes: [{ code: 'BY' }, { code: 'ST' }, { code: 'VN' }] },
  ],
  ['uom_codes', { id: 'uom_codes', codes: [{ code: 'EA' }, { code: 'CA' }, { code: 'LB' }] }],
]);

export const SYNTHETIC_RESOLVED: ResolvedMapping = {
  ...SYNTHETIC_MAPPING,
  codeLists: SYNTHETIC_CODE_LISTS,
};

/** Wraps body segments in a minimal envelope so parse-level tests stay short. */
export function syntheticDocument(body: string): string {
  const isa = [
    '00',
    ' '.repeat(10),
    '00',
    ' '.repeat(10),
    'ZZ',
    'SENDER'.padEnd(15),
    'ZZ',
    'RECEIVER'.padEnd(15),
    '260813',
    '1200',
    'U',
    '00401',
    '000000001',
    '0',
    'P',
    ':',
  ];
  const segments = body.split('~').filter((s) => s.trim().length > 0);
  return [
    `ISA*${isa.join('*')}~`,
    'GS*PO*SENDER*RECEIVER*20260813*1200*1*X*004010~',
    'ST*XYZ*0001~',
    ...segments.map((s) => `${s}~`),
    `SE*${segments.length + 2}*0001~`,
    'GE*1*1~',
    'IEA*1*000000001~',
  ].join('');
}
