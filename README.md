# Open EDI Gateway

Mapping-driven X12 EDI parsing, validation and generation. New transaction sets are YAML,
not code.

## Install

```bash
npm install
npm test           # 290 tests
```

## Use

```bash
npm run dev        # playground on http://localhost:4010

npx tsx src/cli.ts validate -t 850 order.edi    # 0 clean · 1 bad doc · 2 tool error
npx tsx src/cli.ts parse    -t 850 order.edi    # EDI → JSON
npx tsx src/cli.ts generate -t 850 --full       # sample document
```

## Adding a transaction set

Copy `mappings/x12-4010/850.yaml`, edit it, and run `npm test`. No code changes needed —
nothing in `src/` knows what a purchase order is.

## License

MIT
