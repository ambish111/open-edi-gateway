import { describe, expect, it } from 'vitest';
import {
  X12_ENVELOPE,
  allTransactionSets,
  parseEnvelope,
} from '../../src/domain/services/envelope-parser';

/** A well-formed interchange header with the conventional delimiters. */
function isa(controlNumber = '000000001'): string {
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
    'U',
    '00401',
    controlNumber,
    '0',
    'P',
    ':',
  ];
  return `ISA*${fields.join('*')}~`;
}

/** Transaction set with `body` segments; the trailer count includes ST and SE. */
function st(code: string, control: string, body: string[]): string {
  return [`ST*${code}*${control}~`, ...body, `SE*${body.length + 2}*${control}~`].join('');
}

function gs(code: string, control: string, transactions: string[]): string {
  return [
    `GS*${code}*S*R*20260813*1200*${control}*X*004010~`,
    ...transactions,
    `GE*${transactions.length}*${control}~`,
  ].join('');
}

function envelope(groups: string[], control = '000000001'): string {
  return [isa(control), ...groups, `IEA*${groups.length}*${control}~`].join('');
}

describe('parseEnvelope', () => {
  it('nests interchange > group > transaction set', () => {
    const input = envelope([gs('PO', '1', [st('XYZ', '0001', ['AAA*x~', 'BBB*y~'])])]);
    const { envelope: node, errors } = parseEnvelope(input);

    expect(errors).toEqual([]);
    expect(node.interchanges).toHaveLength(1);

    const interchange = node.interchanges[0]!;
    expect(interchange.controlNumber).toBe('000000001');
    expect(interchange.senderId).toBe('SENDER');
    expect(interchange.receiverId).toBe('RECEIVER');
    expect(interchange.trailer?.tag).toBe('IEA');

    const group = interchange.groups[0]!;
    expect(group.functionalCode).toBe('PO');
    expect(group.controlNumber).toBe('1');

    const transaction = group.transactionSets[0]!;
    expect(transaction.code).toBe('XYZ');
    expect(transaction.controlNumber).toBe('0001');
    expect(transaction.segments.map((s) => s.tag)).toEqual(['AAA', 'BBB']);
    expect(transaction.trailer?.tag).toBe('SE');
  });

  it('carries the detected delimiters through to the envelope', () => {
    const { envelope: node } = parseEnvelope(
      envelope([gs('PO', '1', [st('XYZ', '0001', ['AAA*x~'])])]),
    );
    expect(node.delimiters.element).toBe('*');
    expect(node.delimiters.segment).toBe('~');
  });

  it('parses multiple functional groups and multiple transaction sets', () => {
    const input = envelope([
      gs('PO', '1', [
        st('XYZ', '0001', ['AAA*a~']),
        st('XYZ', '0002', ['AAA*b~']),
      ]),
      gs('IN', '2', [st('ABC', '0003', ['CCC*c~'])]),
    ]);
    const { envelope: node, errors } = parseEnvelope(input);

    expect(errors).toEqual([]);
    expect(node.interchanges[0]!.groups.map((g) => g.functionalCode)).toEqual(['PO', 'IN']);
    expect(allTransactionSets(node).map((t) => t.controlNumber)).toEqual([
      '0001',
      '0002',
      '0003',
    ]);
    expect(allTransactionSets(node).map((t) => t.code)).toEqual(['XYZ', 'XYZ', 'ABC']);
  });

  it('parses multiple interchanges in one stream', () => {
    const input =
      envelope([gs('PO', '1', [st('XYZ', '0001', ['AAA*a~'])])], '000000001') +
      envelope([gs('PO', '1', [st('XYZ', '0002', ['AAA*b~'])])], '000000002');
    const { envelope: node, errors } = parseEnvelope(input);

    expect(errors).toEqual([]);
    expect(node.interchanges.map((i) => i.controlNumber)).toEqual([
      '000000001',
      '000000002',
    ]);
  });

  it('reports a missing transaction trailer without losing the segments', () => {
    const input = envelope([
      [`GS*PO*S*R*20260813*1200*1*X*004010~`, `ST*XYZ*0001~`, `AAA*x~`, `GE*1*1~`].join(''),
    ]);
    const { envelope: node, errors } = parseEnvelope(input);

    expect(errors.map((e) => e.rule)).toContain('envelope');
    expect(errors.some((e) => e.message.includes('has no "SE" trailer'))).toBe(true);
    const transaction = node.interchanges[0]!.groups[0]!.transactionSets[0]!;
    expect(transaction.segments.map((s) => s.tag)).toEqual(['AAA']);
  });

  it('reports a control number mismatch between header and trailer', () => {
    const input = envelope([
      ['GS*PO*S*R*20260813*1200*1*X*004010~', st('XYZ', '0001', ['AAA*x~']), 'GE*1*99~'].join(
        '',
      ),
    ]);
    const { errors } = parseEnvelope(input);

    const mismatch = errors.find((e) => e.message.includes('does not match'));
    expect(mismatch).toBeDefined();
    expect(mismatch!.expected).toBe('1');
    expect(mismatch!.actual).toBe('99');
  });

  it('reports a transaction segment count that disagrees with the trailer', () => {
    const input = envelope([
      gs('PO', '1', [['ST*XYZ*0001~', 'AAA*x~', 'SE*9*0001~'].join('')]),
    ]);
    const { errors } = parseEnvelope(input);

    const countError = errors.find((e) => e.message.includes('declares 9 segments'));
    expect(countError).toBeDefined();
    expect(countError!.actual).toBe('3');
  });

  it('reports a group child count that disagrees with the trailer', () => {
    const input = envelope([
      ['GS*PO*S*R*20260813*1200*1*X*004010~', st('XYZ', '0001', ['AAA*x~']), 'GE*4*1~'].join(
        '',
      ),
    ]);
    const { errors } = parseEnvelope(input);

    expect(errors.some((e) => e.message.includes('declares 4 children but contains 1'))).toBe(
      true,
    );
  });

  it('accepts a bare transaction set with no outer envelope, and says so', () => {
    const { envelope: node, errors } = parseEnvelope(st('XYZ', '0001', ['AAA*x~']));

    expect(errors.some((e) => e.message.includes('outside any "GS"'))).toBe(true);
    expect(allTransactionSets(node)).toHaveLength(1);
    expect(allTransactionSets(node)[0]!.segments.map((s) => s.tag)).toEqual(['AAA']);
  });

  it('reports segments floating outside any transaction set', () => {
    const input = envelope([
      ['GS*PO*S*R*20260813*1200*1*X*004010~', 'ZZZ*stray~', 'GE*0*1~'].join(''),
    ]);
    const { errors } = parseEnvelope(input);

    expect(
      errors.some((e) => e.message.includes('outside any transaction set') && e.segmentTag === 'ZZZ'),
    ).toBe(true);
  });

  it('propagates tokenizer errors', () => {
    const { errors } = parseEnvelope('this input has no terminator');
    expect(errors.map((e) => e.rule)).toContain('malformed');
  });

  it('works with a caller-supplied envelope spec', () => {
    const custom = {
      ...X12_ENVELOPE,
      transaction: { ...X12_ENVELOPE.transaction, headerTag: 'UH', trailerTag: 'UT' },
    };
    const input = envelope([
      ['GS*PO*S*R*20260813*1200*1*X*004010~', 'UH*XYZ*0001~', 'AAA*x~', 'UT*3*0001~', 'GE*1*1~'].join(
        '',
      ),
    ]);
    const { envelope: node, errors } = parseEnvelope(input, custom);

    expect(errors).toEqual([]);
    expect(allTransactionSets(node)[0]!.code).toBe('XYZ');
  });
});
