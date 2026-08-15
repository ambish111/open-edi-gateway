/**
 * Delimiter-aware tokenization of an X12 interchange into raw segments.
 *
 * Pure: takes a string, returns data. Delimiters are *detected* from the
 * interchange header rather than assumed, because real trading partners use
 * non-default delimiters routinely.
 */

import type { Delimiters, RawElement, RawSegment } from '../entities/ast';
import { createParseError, type ParseError } from '../errors/parse-error';

/** X12's conventional delimiter set, used when detection is not possible. */
export const DEFAULT_DELIMITERS: Delimiters = {
  element: '*',
  component: ':',
  segment: '~',
  repetition: '^',
};

/**
 * The interchange header is fixed-width, which is what makes detection work:
 * the element separator is the character right after the tag, and the segment
 * terminator is the character right after the last (fixed-position) element.
 */
const INTERCHANGE_TAG_LENGTH = 3;
/** Offset of the component separator within the interchange header. */
const COMPONENT_SEPARATOR_OFFSET = 104;
/** Offset of the character terminating the interchange header. */
const HEADER_TERMINATOR_OFFSET = 105;
/** Offset of the repetition separator (defined from version 004020 onward). */
const REPETITION_SEPARATOR_OFFSET = 82;

export interface TokenizeResult {
  readonly delimiters: Delimiters;
  readonly segments: readonly RawSegment[];
  readonly errors: readonly ParseError[];
}

function isControlChar(char: string | undefined): boolean {
  if (char === undefined || char.length === 0) return true;
  const code = char.charCodeAt(0);
  return code < 0x20 || code === 0x7f;
}

/**
 * Detects the delimiter set from a fixed-width interchange header.
 *
 * Returns the defaults when the input is too short or does not start with a
 * plausible header — tokenization then proceeds on a best-effort basis.
 */
export function detectDelimiters(
  input: string,
  headerTag: string,
  fallback: Delimiters = DEFAULT_DELIMITERS,
): Delimiters {
  const text = input.replace(/^﻿/, '').trimStart();
  if (!text.startsWith(headerTag)) return fallback;

  const element = text.charAt(INTERCHANGE_TAG_LENGTH);
  if (isControlChar(element)) return fallback;

  // Both separators sit at fixed offsets only when the header is intact.
  const component = text.charAt(COMPONENT_SEPARATOR_OFFSET);
  const terminator = text.charAt(HEADER_TERMINATOR_OFFSET);
  const repetition = text.charAt(REPETITION_SEPARATOR_OFFSET);

  const componentOk = component.length === 1 && !isControlChar(component) && component !== element;
  const terminatorOk =
    terminator.length === 1 && !isControlChar(terminator) && terminator !== element;
  // Older versions carry a data value here rather than a repetition separator.
  const repetitionOk =
    repetition.length === 1 &&
    !isControlChar(repetition) &&
    repetition !== element &&
    !/[A-Za-z0-9 ]/.test(repetition);

  return {
    element,
    component: componentOk ? component : fallback.component,
    segment: terminatorOk ? terminator : fallback.segment,
    repetition: repetitionOk ? repetition : fallback.repetition,
  };
}

function splitElement(value: string, position: number, delimiters: Delimiters): RawElement {
  const element: {
    position: number;
    value: string;
    components?: string[];
    repetitions?: string[];
  } = { position, value };

  if (delimiters.repetition && value.includes(delimiters.repetition)) {
    element.repetitions = value.split(delimiters.repetition);
  }
  if (delimiters.component && value.includes(delimiters.component)) {
    element.components = value.split(delimiters.component);
  }
  return element as RawElement;
}

/**
 * Splits raw EDI text into segments.
 *
 * Whitespace between segments (including the newlines many partners insert for
 * readability) is not significant and is stripped. A trailing terminator is
 * optional.
 */
export function tokenize(
  input: string,
  options: { readonly headerTag: string; readonly delimiters?: Delimiters },
): TokenizeResult {
  const errors: ParseError[] = [];
  const text = input.replace(/^﻿/, '');
  const delimiters = options.delimiters ?? detectDelimiters(text, options.headerTag);

  if (text.trim().length === 0) {
    return {
      delimiters,
      segments: [],
      errors: [createParseError('malformed', 'Input is empty.')],
    };
  }

  if (!text.includes(delimiters.segment)) {
    return {
      delimiters,
      segments: [],
      errors: [
        createParseError('malformed', 'No segment terminator found in input.', {
          expected: delimiters.segment,
        }),
      ],
    };
  }

  const segments: RawSegment[] = [];
  let cursor = 0;
  let index = 0;
  // Line numbers are tracked incrementally so tokenizing stays linear in input size.
  let scanned = 0;
  let line = 1;
  const lineAt = (offset: number): number => {
    for (; scanned < offset && scanned < text.length; scanned += 1) {
      if (text.charCodeAt(scanned) === 10) line += 1;
    }
    return line;
  };

  while (cursor < text.length) {
    const end = text.indexOf(delimiters.segment, cursor);
    const isLast = end === -1;
    const chunk = text.slice(cursor, isLast ? text.length : end);
    const offset = cursor;
    cursor = isLast ? text.length : end + delimiters.segment.length;

    // Leading newlines/indentation belong to formatting, not to the segment.
    const trimmed = chunk.replace(/^[\s]+/, '').replace(/[\r\n]+$/, '');
    if (trimmed.length === 0) {
      if (isLast) break;
      continue;
    }

    const contentOffset = offset + (chunk.length - chunk.replace(/^[\s]+/, '').length);
    const line = lineAt(contentOffset);
    const parts = trimmed.split(delimiters.element);
    const tag = (parts[0] ?? '').trim();

    if (tag.length === 0) {
      errors.push(
        createParseError('malformed', 'Segment has no tag.', { segmentIndex: index, line }),
      );
      continue;
    }

    if (isLast) {
      // Text after the final terminator that still looks like a segment means a
      // truncated document; report it but keep the content.
      errors.push(
        createParseError('malformed', `Segment "${tag}" is missing its terminator.`, {
          segmentTag: tag,
          segmentIndex: index,
          line,
          expected: delimiters.segment,
        }),
      );
    }

    segments.push({
      tag,
      elements: parts.slice(1).map((value, i) => splitElement(value, i + 1, delimiters)),
      index,
      line,
      offset: contentOffset,
    });
    index += 1;
  }

  return { delimiters, segments, errors };
}

/** Reads element `position` (1-based) from a segment, or `''` when absent. */
export function elementValue(segment: RawSegment, position: number): string {
  return segment.elements[position - 1]?.value ?? '';
}

/** Reads component `component` (1-based) of element `position`, or `''`. */
export function componentValue(
  segment: RawSegment,
  position: number,
  component: number,
): string {
  const element = segment.elements[position - 1];
  if (!element) return '';
  if (!element.components) return component === 1 ? element.value : '';
  return element.components[component - 1] ?? '';
}
