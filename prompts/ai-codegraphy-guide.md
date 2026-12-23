# AI guide: CodeGraphy Magik plugin

Use this rule set in Claude, Cursor, or `AGENTS.md` when working in a GE Smallworld / Magik repository indexed by CodeGraphy with `codegraphy-plugin-magik`.

## Goal

Save tokens on massive Smallworld trees. Prefer the CodeGraphy Magik graph for navigation, then open only the source slices the graph identifies.

## Before reading source

1. Confirm the workspace is indexed and `codegraphy.magik` is enabled.
2. Query CodeGraphy for the exemplar, mixin, method, module, or call edge you need.
3. Read the file or symbol metadata:
   - `confidenceScore` / `confidenceLevel`
   - `recommendedStrategy`
   - `confidenceReasons`
   - `startLine` / `endLine`
   - `signature`, `docComment`, `visibility`, `qualifiedName`, `containerId`

You can also run a post-index audit:

```bash
npx codegraphy-plugin-magik-audit /path/to/smallworld-workspace
```

## How to use the graph first

- Start from modules (`module.def` / `product.def`) and `load_list.txt` membership.
- Jump from an exemplar or mixin to its methods through `defines_method`.
- Follow `inherit` edges before searching parent implementations by hand.
- Follow `call` edges for `_self`, `_super`, and qualified Magik calls.
- Treat `perform()`, `perform_private()`, `perform_iter()`, and `sys!perform` as dynamic dispatch. Literal symbols such as `perform(:atualizar!)` are mapped; computed names are not.

## Confidence protocol

Read `level`, `score`, `reasons`, and `recommendedStrategy`.

### `high` → `use-graph`

Trust the graph. Open only the targeted `startLine..endLine` slice for the method, exemplar, or mixin. Do not load the whole `.magik` file unless the slice is missing.

### `medium` → `verify-flagged-in-source`

Use the graph to find candidates, then verify the flagged methods or dynamic `perform()` calls in the original `.magik` source. Read the reported line range first, then a small surrounding window if the call target is computed.

### `low` → `read-source-directly`

Do not rely on the graph alone. Read the original source file directly, then use any partial graph hits only as hints.

## Fallback checklist

Copy this checklist into the agent scratchpad when confidence is not high:

1. Record `filePath`, `qualifiedName`, `startLine`, `endLine`, and `reasons`.
2. If `unclosedBlocks > 0` or `syntaxAnomalies > 0`, read the file directly; method slices may be truncated.
3. If `dynamicDispatchCount > 0`, inspect each `perform()` site in source.
4. If `unresolvedReceivers` is high, confirm the receiver exemplar in source before trusting the call edge.
5. After verifying, continue using graph slices for the remaining high-confidence symbols.

## What the graph contains

- Symbols: modules, exemplars, mixins, methods, shared constants/variables, properties, slot access, pseudo slots, globals and global procedures
- Edges: inheritance, method definition, calls, module requires, load-list files
- Metadata: package, pragma classify level/topics/usage, privacy, iterator/abstract flags, documentation comments

## What the graph does not guarantee

- Runtime method lookup through computed `perform()` names
- Cross-image monkey patches applied after load
- Magik generated at runtime from strings

When those appear, switch to source and say so in the answer.
