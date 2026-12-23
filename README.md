# codegraphy-plugin-magik

Static analysis plugin that teaches [CodeGraphy](https://codegraphy.dev) how to read **GE Smallworld Magik** workspaces. It parses `.magik` sources plus Smallworld `module.def`, `product.def`, and `load_list.txt` files and contributes exemplars, mixins, methods, shared state, globals, inheritance, calls, and module dependencies to the CodeGraphy relationship graph.

The analysis engine is a dependency-free TypeScript tokenizer and structural parser. Only `src/index.ts` talks to [`@codegraphy-dev/plugin-api`](https://www.npmjs.com/package/@codegraphy-dev/plugin-api).

## Why this plugin exists

Smallworld repositories are large, method-heavy, and full of legacy syntax (`_package`, `_pragma`, `<<`, `?` / `!` method names, `_super`, mixins). Feeding those files to an agent as raw text burns tokens and hides the call graph. This plugin extracts the symbols, ranges, documentation comments, and edges CodeGraphy can query, so agents can open an exact method slice without loading a huge `.magik` file.

## Requirements

- Node.js `^22.14.0 || >=23.6.0` (required by CodeGraphy Core and Plugin API 8)
- CodeGraphy Core with Plugin API `^4.0.0`
- `@codegraphy-dev/plugin-api@8.0.0` (type-only package used at build time)

`@codegraphy-dev/plugin-api` exists on npm under that exact name. The published versions start at `3.0.0`; there is no `0.1.0` release. This plugin is aligned to **8.0.0**, whose runtime contract is **Core Plugin API v4** (`IPlugin` / `IPluginFactory`, `analyzeFile` → `IFileAnalysisResult`).

The installed 8.0.0 symbol contract exposes `id`, `name`, `kind`, `filePath`, `signature`, `range`, and scalar `metadata`. Fields such as `docComment`, `visibility`, `qualifiedName`, and `containerId` are stored in `metadata` because they are not first-class `IAnalysisSymbol` properties.

## Installation

```bash
npm install -g @codegraphy-dev/core
npm install -g codegraphy-plugin-magik
codegraphy plugins register codegraphy-plugin-magik
codegraphy plugins enable codegraphy.magik
```

For local development from this repository:

```bash
npm install
npm run build
codegraphy plugins link /path/to/codegraphy-plugin-magik
codegraphy -C /path/to/smallworld-workspace plugins enable codegraphy.magik
codegraphy -C /path/to/smallworld-workspace index
```

## CodeGraphy configuration

Current CodeGraphy does **not** load a `codegraphy.config.ts` file. Plugin identity lives in `package.json#codegraphy.plugins`. Workspace activation and options live in `.codegraphy/settings.json`.

```json
{
  "plugins": [
    {
      "id": "codegraphy.magik",
      "activation": "enabled",
      "options": {
        "defaultPackage": "user",
        "includeModuleDef": true,
        "includeLoadList": true,
        "extensions": [".magik", ".def", ".txt"],
        "confidenceThresholds": { "high": 80, "medium": 55 }
      }
    }
  ]
}
```

| Option | Default | Meaning |
| --- | --- | --- |
| `defaultPackage` | `"user"` | Package used until a `_package` statement is seen |
| `includeModuleDef` | `true` | Parse `module.def` and `product.def` |
| `includeLoadList` | `true` | Parse `load_list.txt` files |
| `extensions` | `[".magik", ".def", ".txt"]` | Files claimed by the plugin. `.def` is processed only for `module.def` / `product.def`. `.txt` is processed only for `load_list.txt` |
| `confidenceThresholds.high` | `80` | Minimum score for `high` / `use-graph` |
| `confidenceThresholds.medium` | `55` | Minimum score for `medium` / `verify-flagged-in-source` |

## What gets indexed

### Symbols

| Magik / Smallworld form | Symbol kind | Example id |
| --- | --- | --- |
| `module.def` / `product.def` first line | `module` | `module:rede_eletrica` |
| `def_slotted_exemplar` / `def_indexed_exemplar` | `exemplar` | `user:poste_eletrico` |
| `def_mixin` | `mixin` | `user:meu_mixin` |
| `_method exemplar.name` including `?`, `!`, `<<`, `^<<`, `[]` | `method` | `user:poste_eletrico.ativo?` |
| `define_shared_constant` | `shared_constant` | `user:poste_eletrico.tensao_padrao` |
| `define_shared_variable` | `shared_variable` | `user:poste_eletrico.cache` |
| `define_property` | `property` | `user:poste_eletrico.tensao` |
| `define_slot_access` | `slot_access` | `user:poste_eletrico.id` |
| `define_pseudo_slot` | `pseudo_slot` | `user:poste_eletrico.inspection_note` |
| `_global name` / `_global name << _proc ... _endproc` | `global` | `user:electric_network` |
| `load_list.txt` | `load_list` | `load_list:rede_eletrica` |

Each symbol carries `startLine` / `endLine`, an optional `signature`, and Magik `##` documentation comments. CodeGraphy symbol ids are prefixed with `magik:`. `_pragma(...)` is stored on the next exemplar, mixin, or method. `_private`, `_iter`, and `_abstract` are recorded on methods.

### Edges

| Parser edge | CodeGraphy kind | Meaning |
| --- | --- | --- |
| `inherits` | `inherit` | Exemplar or mixin parent / mixin list |
| `defines_method` | `magik:defines_method` | Exemplar or mixin owns a method |
| `calls` | `call` | `_self`, `_clone`, `_super`, qualified calls, and literal `perform(:name)` dispatch |
| `requires_module` | `magik:requires_module` | `requires` / `modules` entries in `module.def` or `product.def` |
| `loads_file` | `magik:loads_file` | `.magik` files listed in `load_list.txt` |

`#` comments, strings, and character literals are stripped before parsing. `##` comments are kept as documentation. Duplicate edges in the same file are removed.

`_handling condition _with _proc ... _endproc` and `_handling condition _with _default` are valid Magik and do **not** expect `_endhandling`. Slot writes such as `.status << val` are recorded with `variant: "assignment"`. Calls on locals, parameters, `_for` binders, and implicitly assigned variables (`a_stream << ...`) are emitted as `var:name.message` unless the receiver type can be inferred from `_local x << exemplar.new()`. Variable or concatenated `perform()` names become `dynamic-unresolved` edges instead of malformed targets. `##` documentation comments may appear immediately after `(` in `define_pseudo_slot`, `define_shared_constant`, `define_shared_variable`, and `define_slot_access`.

## Mapping confidence

Every parse result includes `confidence`:

```ts
{
  score: 86,            // 0-100
  ratio: 0.86,          // 0.0-1.0
  level: "high",        // high | medium | low
  recommendedStrategy: "use-graph",
  metrics: {
    totalDefinitions,
    mappedDefinitions,
    dynamicDispatchCount,
    unresolvedReceivers,
    unclosedBlocks,
    syntaxAnomalies,
    callCount,
    pragmaCoverage
  },
  reasons: ["..."]
}
```

The CodeGraphy adapter copies the file-level estimate onto the file node metadata (`confidenceScore`, `confidenceLevel`, `recommendedStrategy`, `confidenceReasons`) so agents can decide whether to trust the graph.

Directory audits do **not** re-score pooled counters. The directory score is:

1. the definition-weighted average of file scores (`weight = max(mappedDefinitions, 1)`)
2. minus `4` points per low-confidence file (maximum `12`)
3. minus `2` points per medium-confidence file (maximum `6`)
4. capped below `high` when any file is low, or when the directory still contains unmatched blocks or syntax anomalies

The CLI still exits `2` when any file is low or the directory contains unmatched blocks / syntax anomalies, even if the averaged score itself is higher.

After indexing, run:

```bash
npx codegraphy-plugin-magik-audit /path/to/smallworld-workspace
```

Or call the exported helpers:

```ts
import {
  analyzeDirectoryConfidence,
  summarizeMappingConfidence,
} from "codegraphy-plugin-magik";

const report = await analyzeDirectoryConfidence("/path/to/workspace");
console.log(report.text);
```

## AI agent fallback

See [`prompts/ai-codegraphy-guide.md`](prompts/ai-codegraphy-guide.md) for a copy-pasteable Cursor / Claude / `AGENTS.md` rule set.

- **high** / `use-graph`: trust the graph and open only `startLine..endLine`
- **medium** / `verify-flagged-in-source`: verify flagged methods and `perform()` sites in the original `.magik` file
- **low** / `read-source-directly`: read the original source instead of relying on the graph

## Usage examples

```ts
import { parseMagikFile, parseModuleDef } from "codegraphy-plugin-magik";

const magik = parseMagikFile("poste_eletrico.magik", source, {
  defaultPackage: "user",
});

console.log(magik.confidence.level, magik.symbols[0]?.startLine, magik.symbols[0]?.endLine);
```

```magik
_package user
$
## Electric pole exemplar.
_pragma(classify_level=basic, topic={rede})
def_slotted_exemplar(:poste_eletrico,
    {
        {:id, _unset}
    },
    {:rwo_record, :meu_mixin})
$
## True when the pole is active.
_private _method poste_eletrico.ativo?
    _return _self.id _isnt _unset
_endmethod
$
```

## Model scripts

Reusable fixtures live under [`examples/`](examples/README.md):

- [`examples/clean/`](examples/clean/) — synthetic `product.def`, `module.def` (including duplicate `requires`), `load_list.txt`, and Magik sources covering exemplars, pseudo slots, `_handling`, `_protect`, global procedures, and `perform()`
- [`examples/syntax-errors/`](examples/syntax-errors/) — intentionally malformed files used to prove the parser never crashes and that confidence drops when correlation is unsafe

```bash
npm run build
node dist/cli.js examples/clean
node dist/cli.js examples/syntax-errors
```

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

`npm run build` emits `dist/index.js`, `dist/index.d.ts`, and the audit CLI at `dist/cli.js`.

`@codegraphy-dev/plugin-api@8.0.0` publishes TypeScript sources with extensionless relative imports. Those files do not typecheck under `moduleResolution: NodeNext`, so this repository keeps a declaration shim in `plugin-api.d.ts` that restates the installed 8.0.0 public contracts. Runtime code still imports the official package name.

## License

MIT © 2026 Wesley Silva de Oliveira
