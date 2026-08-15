# Open EDI Gateway

Mapping-driven X12 EDI parsing, validation and generation. New transaction sets are YAML,
not code.

```bash
npm install
npm test           # 290 tests
npm run dev        # playground on http://localhost:4010
```

## How it works

Nothing in `src/` knows what a purchase order is. Every transaction-specific detail lives
in `mappings/x12-4010/<code>.yaml`, with shared code lists in `codelists/`. An architecture
test fails the build if a transaction-specific literal appears anywhere in the source, so
**adding a document type needs no code change.**

```
tokenize → parse envelope → build AST → project to JSON → validate
```

Parsing never throws. Errors are values, so you get all of them at once, each with a JSON
path carrying real array indices:

```
content code_list line_items[1].allowances_charges[0].service_code:
  "ZZ" is not an allowed value. [SAC02]
```

## Mapping format

```yaml
transactionSet: "850"
functionalCode: "PO"               # written to GS01 when generating

root:
  - segment: BEG
    jsonPath: "header"             # fields land in the `header` object
    elements:
      - { position: 3, field: "purchase_order_number", type: "string", required: true }
      - { position: 5, field: "date", type: "date", format: "CCYYMMDD", required: true }

  - loop: "N1_LOOP"
    triggerSegment: N1             # this tag starts a new iteration
    jsonPath: "header.parties[]"   # trailing [] means "append an object"
    segments: [...]                # loops nest recursively, to any depth

conditionalRules:
  - id: "priced-line-requires-unit-of-measure"
    if:   { path: "line_items[*].unit_price", exists: true }
    then: { path: "line_items[*].unit_of_measure", rule: "required" }
```

Rules run against the projected JSON, so they read like business rules rather than segment
arithmetic. Partner overlays in `mappings/<version>/partners/<name>/` may only ever
**tighten** a base mapping; anything that loosens is rejected at load time.

## CLI

```bash
npx tsx src/cli.ts validate -t 850 order.edi        # 0 clean · 1 bad doc · 2 tool error
npx tsx src/cli.ts parse    -t 850 order.edi        # EDI → JSON
npx tsx src/cli.ts generate -t 850 --full           # sample document
npx tsx src/cli.ts describe -t 850                  # mapping as an outline
```

Add `--partner ACME` to apply an overlay, `-f json` for machine-readable output.

## Adding a transaction set

Copy `mappings/x12-4010/850.yaml`, edit it, then round-trip it:

```bash
npx tsx src/cli.ts generate -t <code> --full > s.edi
npx tsx src/cli.ts validate -t <code> s.edi         # expect: No problems found
npm test                                            # confirm src/ is untouched
```

## Limitations

An unknown segment cascades into later `order` violations. `generateValid` guarantees
structural and code-list conformance, not conditional-rule conformance. X12 only; no
997/999 acknowledgements yet.

## Roadmap

**856** (Advance Ship Notice) and **810** (Invoice) are listed in `roadmap.yaml` but not
yet mapped. [Open an issue](https://github.com/ambish111/open-edi-gateway/issues/new) if
you need one.

## License

MIT
