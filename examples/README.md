# Magik model scripts

These fixtures are synthetic Smallworld-style workspaces used by `npm test` and by the audit CLI. They do not contain proprietary customer names or production GIS data.

## Clean enterprise workspace

[`clean/`](clean/) is a small but realistic module layout:

- `products/field_ops/product.def` — product module list
- `modules/network_assets/module.def` — module definition, including a duplicated `requires` entry
- `modules/network_assets/load_list.txt` — load order
- `modules/network_assets/source/*.magik` — exemplars, mixins, methods, shared state, pseudo slots, globals, `_handling`, `_protect`, `perform()` dispatch, and `##` doc comments immediately after `(` in `define_*` calls

Audit the clean workspace with:

```bash
npm run build
node dist/cli.js examples/clean
```

A well-mapped clean file should score **high** and recommend `use-graph`. Duplicate `requires` lines must not lower the module score.

## Intentionally malformed scripts

[`syntax-errors/`](syntax-errors/) contains files that must never crash the parser:

| File | Defect |
| --- | --- |
| `missing_endmethod.magik` | First method omits `_endmethod`; a later valid method must still be mapped |
| `unclosed_block.magik` | `_if` / `_block` left open inside a method |
| `truncated_exemplar.magik` | `def_slotted_exemplar(` cut off before the closing `)` |
| `broken_slot_access.magik` | `define_slot_access(` with a missing slot name |
| `stray_endmethod.magik` | `_endmethod` with no matching `_method` |
| `corrupted_mid_file.magik` | Broken syntax in the middle of an otherwise valid file |

Audit them with:

```bash
node dist/cli.js examples/syntax-errors
```

The plugin should finish cleanly, report unmatched blocks or syntax anomalies, drop confidence, and recommend `verify-flagged-in-source` or `read-source-directly`. Valid symbols around the defect should still be extracted.
