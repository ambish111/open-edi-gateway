import { describe, expect, it } from 'vitest';
import { buildAST } from '../../src/domain/services/ast-builder';
import type { ASTNode, LoopASTNode, RawSegment } from '../../src/domain/entities/ast';
import type { MappingDef } from '../../src/domain/entities/mapping';
import { tokenize } from '../../src/domain/services/tokenizer';
import { SYNTHETIC_MAPPING } from './fixtures/synthetic-mapping';

/** Tokenizes bare body segments — no envelope, this layer does not need one. */
function segmentsOf(edi: string): readonly RawSegment[] {
  return tokenize(edi, { headerTag: 'ISA' }).segments;
}

function build(edi: string, mapping: MappingDef = SYNTHETIC_MAPPING) {
  return buildAST(segmentsOf(edi), mapping, {
    transactionSet: mapping.transactionSet,
    controlNumber: '0001',
  });
}

function loops(nodes: readonly ASTNode[], loopId: string): LoopASTNode[] {
  return nodes.filter((n): n is LoopASTNode => n.kind === 'loop' && n.loopId === loopId);
}

function tagsOf(nodes: readonly ASTNode[]): string[] {
  return nodes.map((n) => (n.kind === 'loop' ? n.loopId : n.tag));
}

/**
 * The single easiest bug to introduce in this system.
 *
 * A loop's trigger tag is normally also the first segment inside the loop body,
 * with maxOccurs 1. When iteration N+1 starts, the inner segment node sees its
 * own tag again and — if nothing suppresses it — reports an occurs_max
 * violation, even though a repeat there always means "next iteration", a
 * decision that belongs one level up.
 */
describe('ast-builder: a loop trigger repeating is a new iteration, not an overflow', () => {
  it('starts a new iteration on a repeated trigger tag without any error', () => {
    const { ast, errors } = build('HDR*00*ORD1*20260813~PTY*BY~PTY*ST~ITM*1*10~');

    expect(errors.filter((e) => e.rule === 'occurs_max')).toEqual([]);
    expect(errors).toEqual([]);

    const parties = loops(ast.children, 'PTY_LOOP');
    expect(parties).toHaveLength(2);
    expect(parties.map((l) => l.occurrence)).toEqual([0, 1]);
    expect(tagsOf(parties[0]!.children)).toEqual(['PTY']);
    expect(tagsOf(parties[1]!.children)).toEqual(['PTY']);
  });

  it('keeps each iteration’s own children with the right iteration', () => {
    const { ast, errors } = build(
      'HDR*00*ORD1*20260813~PTY*BY~ADR*One Way~PTY*ST~ADR*Two Way~ADR*Suite 3~ITM*1*10~',
    );

    expect(errors).toEqual([]);
    const parties = loops(ast.children, 'PTY_LOOP');
    expect(parties).toHaveLength(2);
    expect(tagsOf(parties[0]!.children)).toEqual(['PTY', 'ADR']);
    expect(tagsOf(parties[1]!.children)).toEqual(['PTY', 'ADR', 'ADR']);
  });

  it('applies the same rule to a nested loop two levels deep', () => {
    const { ast, errors } = build(
      'HDR*00*ORD1*20260813~ITM*1*10~DSC*Widget~CHG*A*5~CMT*rush~CHG*C*2~ITM*2*20~CHG*A*1~',
    );

    expect(errors).toEqual([]);
    const items = loops(ast.children, 'ITEM_LOOP');
    expect(items).toHaveLength(2);

    const firstItemCharges = loops(items[0]!.children, 'CHG_LOOP');
    expect(tagsOf(items[0]!.children)).toEqual(['ITM', 'DSC', 'CHG_LOOP', 'CHG_LOOP']);
    expect(firstItemCharges).toHaveLength(2);
    expect(tagsOf(firstItemCharges[0]!.children)).toEqual(['CHG', 'CMT']);
    expect(tagsOf(firstItemCharges[1]!.children)).toEqual(['CHG']);

    expect(loops(items[1]!.children, 'CHG_LOOP')).toHaveLength(1);
  });

  it('still reports a genuine overflow of the trigger segment inside one iteration', () => {
    // A mapping whose trigger segment may legitimately appear twice per
    // iteration: the third occurrence really is an overflow, not a new loop.
    const mapping: MappingDef = {
      transactionSet: 'XYZ',
      version: '000000',
      name: 'Trigger repeats within an iteration',
      root: [
        {
          kind: 'loop',
          loop: 'REP_LOOP',
          triggerSegment: 'REP',
          minOccurs: 0,
          maxOccurs: 9,
          jsonPath: 'reps[]',
          segments: [
            {
              kind: 'segment',
              segment: 'REP',
              minOccurs: 1,
              maxOccurs: 2,
              elements: [{ position: 1, field: 'value', type: 'string' }],
            },
          ],
        },
      ],
    };

    const { ast, errors } = build('REP*a~REP*b~REP*c~', mapping);

    // Two iterations: [a, b] then [c]. No overflow, because the third REP is a
    // new iteration.
    expect(errors).toEqual([]);
    expect(loops(ast.children, 'REP_LOOP')).toHaveLength(2);
    expect(tagsOf(loops(ast.children, 'REP_LOOP')[0]!.children)).toEqual(['REP', 'REP']);
  });
});

describe('ast-builder: structural errors are returned, never thrown', () => {
  it('reports a missing required segment as missing_required', () => {
    const { ast, errors } = build('ITM*1*10~');

    const missing = errors.find((e) => e.rule === 'missing_required');
    expect(missing).toBeDefined();
    expect(missing!.segmentTag).toBe('HDR');
    expect(missing!.defPath).toBe('HDR');
    // Everything that could still be built, was built.
    expect(loops(ast.children, 'ITEM_LOOP')).toHaveLength(1);
  });

  it('reports a missing required loop as missing_required', () => {
    const { errors } = build('HDR*00*ORD1*20260813~');

    const missing = errors.find((e) => e.rule === 'missing_required' && e.loopId === 'ITEM_LOOP');
    expect(missing).toBeDefined();
    expect(missing!.expected).toBe('1');
  });

  it('reports a segment occurring more often than maxOccurs allows', () => {
    const { ast, errors } = build(
      'HDR*00*ORD1*20260813~PTY*BY~ADR*a~ADR*b~ADR*c~ITM*1*10~',
    );

    const overflow = errors.find((e) => e.rule === 'occurs_max');
    expect(overflow).toBeDefined();
    expect(overflow!.segmentTag).toBe('ADR');
    expect(overflow!.expected).toBe('2');
    expect(overflow!.actual).toBe('3');
    // Tolerant: the extra occurrence is still placed in the tree.
    expect(tagsOf(loops(ast.children, 'PTY_LOOP')[0]!.children)).toEqual([
      'PTY',
      'ADR',
      'ADR',
      'ADR',
    ]);
  });

  it('reports a loop iterating more often than maxOccurs allows', () => {
    const { errors } = build(
      'HDR*00*ORD1*20260813~PTY*BY~PTY*ST~PTY*VN~PTY*BY~ITM*1*10~',
    );

    const overflow = errors.find((e) => e.rule === 'occurs_max' && e.loopId === 'PTY_LOOP');
    expect(overflow).toBeDefined();
    expect(overflow!.expected).toBe('3');
    expect(overflow!.actual).toBe('4');
  });

  it('reports an out-of-order mapped segment as "order", not "unexpected_segment"', () => {
    // PTY_LOOP's slot has already passed by the time PTY appears.
    const { errors } = build('HDR*00*ORD1*20260813~ITM*1*10~PTY*BY~');

    const order = errors.find((e) => e.segmentTag === 'PTY');
    expect(order).toBeDefined();
    expect(order!.rule).toBe('order');
    expect(errors.some((e) => e.rule === 'unexpected_segment')).toBe(false);
  });

  it('reports a tag the mapping does not know as "unexpected_segment"', () => {
    const { ast, errors } = build('HDR*00*ORD1*20260813~ITM*1*10~ZZZ*mystery~');

    const unexpected = errors.find((e) => e.rule === 'unexpected_segment');
    expect(unexpected).toBeDefined();
    expect(unexpected!.segmentTag).toBe('ZZZ');
    expect(errors.some((e) => e.rule === 'order')).toBe(false);
    expect(ast.unmatched.map((s) => s.tag)).toEqual(['ZZZ']);
  });

  it('produces zero errors when every optional node is absent', () => {
    const { ast, errors } = build('HDR*00*ORD1*20260813~ITM*1*10~');

    expect(errors).toEqual([]);
    expect(tagsOf(ast.children)).toEqual(['HDR', 'ITEM_LOOP']);
    expect(loops(ast.children, 'PTY_LOOP')).toEqual([]);
    expect(ast.unmatched).toEqual([]);
  });

  it('reports fewer occurrences than minOccurs as occurs_min', () => {
    const mapping: MappingDef = {
      transactionSet: 'XYZ',
      version: '000000',
      name: 'Needs two',
      root: [
        {
          kind: 'segment',
          segment: 'DUP',
          minOccurs: 2,
          maxOccurs: 4,
          elements: [{ position: 1, field: 'value', type: 'string' }],
        },
      ],
    };

    const { errors } = build('DUP*a~', mapping);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.rule).toBe('occurs_min');
    expect(errors[0]!.expected).toBe('2');
    expect(errors[0]!.actual).toBe('1');
  });
});

describe('ast-builder: node shape', () => {
  it('carries the matching definition and raw segment on each node', () => {
    const { ast } = build('HDR*00*ORD1*20260813~ITM*1*10~');

    const header = ast.children[0]!;
    expect(header.kind).toBe('segment');
    if (header.kind !== 'segment') throw new Error('expected a segment node');
    expect(header.def.jsonPath).toBe('header');
    expect(header.segment.elements[1]!.value).toBe('ORD1');
  });

  it('records the transaction set and control number it was built for', () => {
    const { ast } = build('HDR*00*ORD1*20260813~ITM*1*10~');

    expect(ast.transactionSet).toBe('XYZ');
    expect(ast.controlNumber).toBe('0001');
  });

  it('handles an empty segment list by reporting every required node', () => {
    const { ast, errors } = build('');

    expect(ast.children).toEqual([]);
    expect(errors.map((e) => e.defPath).sort()).toEqual(['HDR', 'ITEM_LOOP']);
    expect(errors.every((e) => e.rule === 'missing_required')).toBe(true);
  });
});
