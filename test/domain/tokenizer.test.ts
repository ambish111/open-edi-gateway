import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DELIMITERS,
  componentValue,
  detectDelimiters,
  elementValue,
  tokenize,
} from '../../src/domain/services/tokenizer';

const HEADER_TAG = 'ISA';

/**
 * Builds a fixed-width interchange header with an arbitrary delimiter set.
 * Delimiter detection depends on exact offsets, so the widths matter.
 */
function interchangeHeader(d: {
  element: string;
  component: string;
  segment: string;
  standardsId?: string;
}): string {
  const e = d.element;
  const fields = [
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
    d.standardsId ?? 'U',
    '00401',
    '000000001',
    '0',
    'P',
    d.component,
  ];
  return `${HEADER_TAG}${e}${fields.join(e)}${d.segment}`;
}

describe('detectDelimiters', () => {
  it('detects the conventional delimiter set', () => {
    const header = interchangeHeader({ element: '*', component: ':', segment: '~' });
    expect(header).toHaveLength(106);
    expect(detectDelimiters(header, HEADER_TAG)).toEqual({
      element: '*',
      component: ':',
      segment: '~',
      repetition: '^',
    });
  });

  it('detects non-default delimiters', () => {
    const header = interchangeHeader({ element: '|', component: '>', segment: "'" });
    expect(detectDelimiters(header, HEADER_TAG)).toEqual({
      element: '|',
      component: '>',
      segment: "'",
      repetition: '^',
    });
  });

  it('detects a repetition separator when the standards position carries one', () => {
    const header = interchangeHeader({
      element: '*',
      component: ':',
      segment: '~',
      standardsId: '^',
    });
    expect(detectDelimiters(header, HEADER_TAG).repetition).toBe('^');
  });

  it('keeps the fallback repetition separator when that position is a data value', () => {
    const header = interchangeHeader({
      element: '*',
      component: ':',
      segment: '~',
      standardsId: 'U',
    });
    expect(detectDelimiters(header, HEADER_TAG).repetition).toBe('^');
  });

  it('falls back when the input does not start with the header tag', () => {
    expect(detectDelimiters('GS*PO*A*B~', HEADER_TAG)).toEqual(DEFAULT_DELIMITERS);
  });

  it('falls back when the header is truncated', () => {
    expect(detectDelimiters('ISA*00*   ~', HEADER_TAG)).toEqual({
      element: '*',
      component: ':',
      segment: '~',
      repetition: '^',
    });
  });

  it('ignores a byte order mark and leading whitespace', () => {
    const header = interchangeHeader({ element: '|', component: '>', segment: "'" });
    expect(detectDelimiters(`﻿\n  ${header}`, HEADER_TAG).element).toBe('|');
  });
});

describe('tokenize', () => {
  it('splits segments and 1-based elements', () => {
    const result = tokenize('AAA*one*two~BBB*three~', { headerTag: HEADER_TAG });

    expect(result.errors).toEqual([]);
    expect(result.segments).toHaveLength(2);
    expect(result.segments[0]!.tag).toBe('AAA');
    expect(result.segments[0]!.index).toBe(0);
    expect(result.segments[0]!.elements.map((e) => [e.position, e.value])).toEqual([
      [1, 'one'],
      [2, 'two'],
    ]);
    expect(result.segments[1]!.tag).toBe('BBB');
    expect(result.segments[1]!.index).toBe(1);
  });

  it('tokenizes with non-default delimiters detected from the header', () => {
    const header = interchangeHeader({ element: '|', component: '>', segment: "'" });
    const result = tokenize(`${header}AAA|x|y'`, { headerTag: HEADER_TAG });

    expect(result.delimiters.element).toBe('|');
    expect(result.errors).toEqual([]);
    expect(result.segments.map((s) => s.tag)).toEqual(['ISA', 'AAA']);
    expect(elementValue(result.segments[1]!, 2)).toBe('y');
  });

  it('treats newlines between segments as insignificant formatting', () => {
    const result = tokenize('AAA*one~\r\nBBB*two~\r\n  CCC*three~\r\n', {
      headerTag: HEADER_TAG,
    });

    expect(result.errors).toEqual([]);
    expect(result.segments.map((s) => s.tag)).toEqual(['AAA', 'BBB', 'CCC']);
    expect(result.segments.map((s) => s.line)).toEqual([1, 2, 3]);
  });

  it('keeps empty elements so positions stay aligned', () => {
    const result = tokenize('AAA*one**three~', { headerTag: HEADER_TAG });

    expect(result.segments[0]!.elements.map((e) => e.value)).toEqual(['one', '', 'three']);
    expect(elementValue(result.segments[0]!, 2)).toBe('');
    expect(elementValue(result.segments[0]!, 9)).toBe('');
  });

  it('splits composite elements into components', () => {
    const result = tokenize('AAA*x:y:z~', { headerTag: HEADER_TAG });

    expect(result.segments[0]!.elements[0]!.components).toEqual(['x', 'y', 'z']);
    expect(componentValue(result.segments[0]!, 1, 2)).toBe('y');
    expect(componentValue(result.segments[0]!, 1, 9)).toBe('');
  });

  it('reads a non-composite element as its own first component', () => {
    const result = tokenize('AAA*plain~', { headerTag: HEADER_TAG });

    expect(componentValue(result.segments[0]!, 1, 1)).toBe('plain');
    expect(componentValue(result.segments[0]!, 1, 2)).toBe('');
  });

  it('splits repeated elements', () => {
    const result = tokenize('AAA*a^b^c~', {
      headerTag: HEADER_TAG,
      delimiters: { ...DEFAULT_DELIMITERS },
    });

    expect(result.segments[0]!.elements[0]!.repetitions).toEqual(['a', 'b', 'c']);
  });

  it('reports empty input as malformed', () => {
    const result = tokenize('   \n ', { headerTag: HEADER_TAG });

    expect(result.segments).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.rule).toBe('malformed');
  });

  it('reports input with no segment terminator as malformed', () => {
    const result = tokenize('AAA*one*two', { headerTag: HEADER_TAG });

    expect(result.segments).toEqual([]);
    expect(result.errors[0]!.rule).toBe('malformed');
    expect(result.errors[0]!.expected).toBe('~');
  });

  it('reports a missing final terminator but keeps the segment', () => {
    const result = tokenize('AAA*one~BBB*two', { headerTag: HEADER_TAG });

    expect(result.segments.map((s) => s.tag)).toEqual(['AAA', 'BBB']);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.rule).toBe('malformed');
    expect(result.errors[0]!.segmentTag).toBe('BBB');
  });

  it('accepts a trailing terminator without emitting an empty segment', () => {
    const result = tokenize('AAA*one~', { headerTag: HEADER_TAG });

    expect(result.segments).toHaveLength(1);
    expect(result.errors).toEqual([]);
  });

  it('honours an explicitly supplied delimiter set over detection', () => {
    const result = tokenize("AAA|one|two'", {
      headerTag: HEADER_TAG,
      delimiters: { element: '|', component: '>', segment: "'", repetition: '^' },
    });

    expect(result.errors).toEqual([]);
    expect(result.segments[0]!.elements.map((e) => e.value)).toEqual(['one', 'two']);
  });
});
