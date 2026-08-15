# Open EDI Gateway

Mapping-driven X12 EDI parsing, validation and generation. New transaction sets are YAML,
not code.

```bash
npm install
npm test           # 290 tests
npm run dev        # playground on http://localhost:4010
```

## What it is

An engine, not a converter. It has no idea what a purchase order is — every
transaction-specific detail lives in a mapping file:

```
mappings/x12-4010/850.yaml     the only file here that knows what an 850 is
codelists/x12-common.yaml      reusable code lists
samples/x12-4010/850.edi       an anonymised example document
roadmap.yaml                   transaction sets planned but not yet mapped
```

Adding a transaction set requires **zero changes to `src/`**. That is enforced by a test:
`test/architecture/dependency-rule.test.ts` fails the build if a transaction-specific
literal appears anywhere under `src/`.

## Pipeline

| Stage | Output |
|---|---|
| Tokenize | segments + elements, delimiters read from the interchange header |
| Parse envelope | interchange → functional group → transaction set |
| Build AST | mapping-shaped tree + `ParseError[]` |
| Project | plain JSON, shaped by the mapping's `jsonPath` values |
| Validate | `ValidationError[]` — required, type, format, code list, length, conditional |
| Generate | a conforming EDI document, or a deliberately broken one |

Parsing never throws. Errors are values, so you get all of them at once, each with a JSON
path carrying real array indices:

```
content code_list line_items[1].allowances_charges[0].service_code:
  "ZZ" is not an allowed value. [SAC02]
```

## Architecture

Clean Architecture; dependencies point inward only. `domain/` imports nothing — not zod,
not js-yaml, not `node:fs` — so its tests use no mocks and touch no files. A test reads
every import in `src/` and checks it against the layer it lives in.

```
Infrastructure  →  Adapters  →  Application  →  Domain
```

`infrastructure/di/container.ts` is the single composition root.

## Mapping format

```yaml
transactionSet: "850"
functionalCode: "PO"               # written to GS01 when generating

root:
  - segment: BEG
    jsonPath: "header"             # fields land in the `header` object
    elements:
      - { position: 3, field: "purchase_order_number", type: "string", required: true, maxLength: 22 }
      - { position: 5, field: "date", type: "date", format: "CCYYMMDD", required: true }

  - loop: "N1_LOOP"
    triggerSegment: N1             # this tag starts a new iteration
    maxOccurs: 200
    jsonPath: "header.parties[]"   # trailing [] means "append an object"
    segments: [...]                # loops nest recursively, to any depth

conditionalRules:
  - id: "priced-line-requires-unit-of-measure"
    if:   { path: "line_items[*].unit_price", exists: true }
    then: { path: "line_items[*].unit_of_measure", rule: "required" }
```

Rules run against the projected JSON, so they read like business rules rather than segment
arithmetic; `[*]` wildcards scope per element at any depth. Partner overlays in
`mappings/<version>/partners/<name>/` may only ever **tighten** a base mapping — anything
that loosens is rejected at load time with the reason and location.

## CLI

```bash
npx tsx src/cli.ts mappings                              # what can be loaded
npx tsx src/cli.ts validate -t 850 order.edi             # 0 clean · 1 bad doc · 2 tool error
npx tsx src/cli.ts validate -t 850 -f json order.edi     # machine-readable
npx tsx src/cli.ts validate -t 850 --partner ACME o.edi  # with a partner overlay
npx tsx src/cli.ts parse -t 850 order.edi                # EDI → JSON
npx tsx src/cli.ts generate -t 850 --full --pretty       # sample document
npx tsx src/cli.ts generate -t 850 --invalid             # deliberately broken
npx tsx src/cli.ts describe -t 850                       # mapping as an outline
```

`EDI_MAPPINGS_DIR` and `EDI_CODELISTS_DIR` override where data is read from.

## Library

```ts
import { createEngine } from 'edi-engine';

const engine = createEngine();
const result = await engine.process(ediText, { transactionSet: '850', partner: 'ACME' });

if (!result.valid) result.validationErrors.forEach((e) => console.error(e.path, e.message));
console.log(result.documents[0].json);
```

`validateDocument` accepts an AST *or* plain JSON, so you can validate a document you are
about to send, before any EDI exists.

## Adding a transaction set

No TypeScript involved. Copy `mappings/x12-4010/850.yaml`, edit it, then:

```bash
npx tsx src/cli.ts describe -t <code>                    # does it load?
npx tsx src/cli.ts generate -t <code> --full > s.edi     # round-trip it
npx tsx src/cli.ts validate -t <code> s.edi              # expect: No problems found
npm test                                                 # confirm src/ is untouched
```

One gotcha: a loop's trigger tag is normally also its first child segment with
`maxOccurs: 1`. The engine handles this — see the first test in `ast-builder.test.ts`.

## Known limitations

- An unknown segment cascades: later segments can also be reported as `order` violations.
- `generateValid` guarantees structural, element and code-list conformance — not
  conditional-rule conformance. Use `example:` to steer generated values.
- X12 only. The envelope is a replaceable `EnvelopeSpec`, but no EDIFACT tokenizer ships.
- No 997/999 acknowledgement generation yet.
- The repetition separator is detected, but repeated elements are exposed on the raw
  element only.

## Roadmap

`roadmap.yaml` lists sets with no mapping yet — **856** (Advance Ship Notice) and **810**
(Invoice). They appear in the playground marked *Planned*, and drop out automatically once
a real mapping lands. Want one? [Open an issue.](https://github.com/ambish111/open-edi-gateway/issues/new)

## License

MIT
