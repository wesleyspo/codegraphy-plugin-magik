import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  analyzeDirectoryConfidence,
  createMagikPlugin,
  parseLoadList,
  parseMagikFile,
  parseModuleDef,
  summarizeMappingConfidence,
} from "../src/index.js";
import { tokenizeMagik } from "../src/tokenizer.js";

const EXEMPLAR_SOURCE = `
_package user
$
_pragma(classify_level=basic, topic={rede})
def_slotted_exemplar(:poste_eletrico,
    {
        {:id, _unset}
    },
    {:rwo_record, :meu_mixin})
$
`;

const METHOD_SOURCE = `
_package user
$
def_slotted_exemplar(:poste_eletrico, {}, {:rwo_record})
$
_pragma(classify_level=restricted, topic={rede}, usage={internal})
_private _method poste_eletrico.ativo?
    _return _self.id _isnt _unset
_endmethod
$
_iter _method poste_eletrico.conexoes()
    _super.init()
    _self.atualizar!()
    # _self.metodo_falso()
    _return _self.conexoes
_endmethod
$
`;

describe("tokenizeMagik", () => {
  it("discards comments and strings while preserving line numbers", () => {
    const source = [
      "_package user",
      "# _method fake.comment()",
      'write("not a # comment")',
      "_method poste_eletrico.ativo?",
      "_endmethod",
    ].join("\n");

    const tokens = tokenizeMagik(source);
    const values = tokens.map((token) => token.value);

    expect(values).not.toContain("fake");
    expect(values).not.toContain("comment");
    expect(values).toContain("_method");
    expect(tokens.find((token) => token.value === "ativo?")?.line).toBe(4);
    expect(tokens.find((token) => token.value === "_endmethod")?.line).toBe(5);
  });

  it("keeps ? and ! in identifiers and reads piped symbols", () => {
    const tokens = tokenizeMagik("empty? add! :|nome com espaco| sw:rope");
    expect(tokens.map((token) => [token.type, token.value])).toEqual([
      ["identifier", "empty?"],
      ["identifier", "add!"],
      ["symbol", "nome com espaco"],
      ["identifier", "sw"],
      ["colon", ":"],
      ["identifier", "rope"],
    ]);
  });

  it("does not treat hashes or quotes inside character literals as syntax", () => {
    const tokens = tokenizeMagik("_method foo.bar()\n %\" %# %newline\n_endmethod");
    expect(tokens.some((token) => token.value === "_method")).toBe(true);
    expect(tokens.some((token) => token.value === "_endmethod")).toBe(true);
  });
});

describe("parseMagikFile", () => {
  it("extracts exemplars, packages, pragmas, and inheritance", () => {
    const result = parseMagikFile("poste_eletrico.magik", EXEMPLAR_SOURCE);

    expect(result.packageName).toBe("user");
    const exemplar = result.symbols.find((symbol) => symbol.kind === "exemplar");
    expect(exemplar).toMatchObject({
      id: "user:poste_eletrico",
      name: "poste_eletrico",
      packageName: "user",
      kind: "exemplar",
    });
    expect(exemplar?.pragma).toEqual({
      classifyLevel: "basic",
      topics: ["rede"],
    });

    const inherits = result.dependencies.filter((edge) => edge.kind === "inherits");
    expect(inherits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: "user:poste_eletrico",
          targetId: "user:rwo_record",
          kind: "inherits",
        }),
        expect.objectContaining({
          sourceId: "user:poste_eletrico",
          targetId: "user:meu_mixin",
          kind: "inherits",
        }),
      ]),
    );
    expect(inherits).toHaveLength(2);
  });

  it("extracts methods with ?, !, _private, _iter, and real calls", () => {
    const result = parseMagikFile("poste_eletrico.magik", METHOD_SOURCE);

    const privateMethod = result.symbols.find((symbol) => symbol.name === "poste_eletrico.ativo?");
    expect(privateMethod).toMatchObject({
      id: "user:poste_eletrico.ativo?",
      kind: "method",
      isPrivate: true,
    });
    expect(privateMethod?.pragma).toEqual({
      classifyLevel: "restricted",
      topics: ["rede"],
      usage: ["internal"],
    });

    const iterMethod = result.symbols.find((symbol) => symbol.name === "poste_eletrico.conexoes");
    expect(iterMethod).toMatchObject({
      id: "user:poste_eletrico.conexoes",
      kind: "method",
      isIter: true,
    });

    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: "user:poste_eletrico",
          targetId: "user:poste_eletrico.ativo?",
          kind: "defines_method",
        }),
        expect.objectContaining({
          sourceId: "user:poste_eletrico.conexoes",
          targetId: "user:poste_eletrico.init",
          kind: "calls",
        }),
        expect.objectContaining({
          sourceId: "user:poste_eletrico.conexoes",
          targetId: "user:poste_eletrico.atualizar!",
          kind: "calls",
        }),
      ]),
    );

    expect(
      result.dependencies.some((edge) => edge.targetId.includes("metodo_falso")),
    ).toBe(false);
  });

  it("extracts shared constants and properties", () => {
    const source = `
_package user
$
poste_eletrico.define_shared_constant(:tensao_padrao, 13800, :public)
$
poste_eletrico.define_shared_variable(:cache, _unset, :private)
$
poste_eletrico.define_property(:tensao, :tensao<<, :public)
$
`;
    const result = parseMagikFile("poste_eletrico.magik", source);

    expect(result.symbols).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "user:poste_eletrico.tensao_padrao",
          kind: "shared_constant",
        }),
        expect.objectContaining({
          id: "user:poste_eletrico.cache",
          kind: "shared_variable",
        }),
        expect.objectContaining({
          id: "user:poste_eletrico.tensao",
          kind: "property",
        }),
      ]),
    );
  });

  it("handles assignment methods, indexed methods, abstract methods, mixins, and globals", () => {
    const source = `
_package sw
$
_global electric_network << _unset
$
def_mixin(:rede_mixin, {:serial_mixin})
$
def_indexed_exemplar(:rope, {}, {:rwo_record})
$
_abstract _method rope.geom()
_endmethod
$
_method rope[i]
    _return _self.nth(i)
_endmethod
$
_method rope[i] << val
    _self.nth<<(i, val)
_endmethod
$
_method rope.name << val
    .slot << val
_endmethod
$
_method rope.rebuild()
    _super(rwo_record).init()
    sw:electric_network.refresh()
    rope.geom()
    _local tmp << rope
    tmp.ignored()
_endmethod
$
`;
    const result = parseMagikFile("rope.magik", source);

    expect(result.symbols).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "sw:electric_network", kind: "global" }),
        expect.objectContaining({ id: "sw:rede_mixin", kind: "mixin" }),
        expect.objectContaining({ id: "sw:rope", kind: "exemplar" }),
        expect.objectContaining({ id: "sw:rope.geom", isAbstract: true }),
        expect.objectContaining({ id: "sw:rope.[]", kind: "method" }),
        expect.objectContaining({ id: "sw:rope.[]<<", kind: "method" }),
        expect.objectContaining({ id: "sw:rope.name<<", kind: "method" }),
      ]),
    );

    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: "sw:rede_mixin",
          targetId: "sw:serial_mixin",
          kind: "inherits",
        }),
        expect.objectContaining({
          sourceId: "sw:rope.rebuild",
          targetId: "sw:rwo_record.init",
          kind: "calls",
        }),
        expect.objectContaining({
          sourceId: "sw:rope.rebuild",
          targetId: "sw:electric_network.refresh",
          kind: "calls",
        }),
        expect.objectContaining({
          sourceId: "sw:rope.rebuild",
          targetId: "sw:rope.geom",
          kind: "calls",
        }),
      ]),
    );

    expect(
      result.dependencies.some((edge) => edge.targetId.includes("tmp.ignored")),
    ).toBe(false);
  });

  it("ignores method-like text inside strings", () => {
    const source = `
_method poste_eletrico.ativo?
    write("_self.atualizar!()")
    _self.real_call()
_endmethod
`;
    const result = parseMagikFile("poste.magik", source);
    expect(
      result.dependencies.some((edge) => edge.targetId.endsWith(".atualizar!")),
    ).toBe(false);
    expect(
      result.dependencies.some((edge) => edge.targetId.endsWith(".real_call")),
    ).toBe(true);
  });

  it("parses a large Smallworld-style file without dropping methods", () => {
    const methods = Array.from({ length: 400 }, (_, index) => {
      return [
        `_pragma(classify_level=basic, topic={lote})`,
        `_method lote_grande.op_${index}()`,
        `    _self.op_${(index + 1) % 400}()`,
        `    # _self.fake_${index}()`,
        `_endmethod`,
        `$`,
      ].join("\n");
    });

    const source = [
      "_package user",
      "def_slotted_exemplar(:lote_grande, {}, {})",
      ...methods,
    ].join("\n");

    const result = parseMagikFile("lote_grande.magik", source);
    const methodSymbols = result.symbols.filter((symbol) => symbol.kind === "method");
    expect(methodSymbols).toHaveLength(400);
    expect(result.dependencies.filter((edge) => edge.kind === "defines_method")).toHaveLength(400);
    expect(result.dependencies.some((edge) => edge.targetId.includes("fake_"))).toBe(false);
    expect(methodSymbols[0]?.pragma?.topics).toEqual(["lote"]);
  });
});

describe("parseModuleDef", () => {
  it("extracts the module name and requires entries, ignoring comments", () => {
    const source = `
# custom GIS module
rede_eletrica 1
description
    Rede eletrica
language
    magik
requires
    sw_core
    sw_geometry
    # ignored_module
    rede_comum
end
`;
    const result = parseModuleDef("modules/rede_eletrica/module.def", source);
    expect(result.symbols).toEqual([
      expect.objectContaining({
        id: "module:rede_eletrica",
        name: "rede_eletrica",
        kind: "module",
      }),
    ]);
    expect(result.dependencies.map((edge) => edge.targetId)).toEqual([
      "module:sw_core",
      "module:sw_geometry",
      "module:rede_comum",
    ]);
    expect(result.dependencies.every((edge) => edge.kind === "requires_module")).toBe(true);
  });

  it("reads product.def module lists", () => {
    const source = `
gis_product 3
modules
    sw_core
    rede_eletrica
end
`;
    const result = parseModuleDef("products/gis/product.def", source);
    expect(result.symbols[0]?.id).toBe("module:gis_product");
    expect(result.dependencies.map((edge) => edge.targetId)).toEqual([
      "module:sw_core",
      "module:rede_eletrica",
    ]);
  });
});

describe("createMagikPlugin", () => {
  it("maps Magik parse results onto the CodeGraphy IPlugin contract", async () => {
    const plugin = createMagikPlugin({ defaultPackage: "user" });
    expect(plugin.id).toBe("codegraphy.magik");
    expect(plugin.apiVersion).toBe("^4.0.0");
    expect(plugin.supportedExtensions).toEqual([".magik", ".def", ".txt"]);

    const analysis = await plugin.analyzeFile!(
      "/workspace/src/poste_eletrico.magik",
      EXEMPLAR_SOURCE,
      "/workspace",
    );

    expect(analysis.filePath).toBe("/workspace/src/poste_eletrico.magik");
    expect(analysis.symbols?.some((symbol) => symbol.id === "magik:user:poste_eletrico")).toBe(true);
    expect(analysis.relations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "inherit",
          sourceId: "inherits",
          fromSymbolId: "magik:user:poste_eletrico",
          toSymbolId: "magik:user:rwo_record",
          toFilePath: null,
        }),
      ]),
    );
  });

  it("analyzes module.def files and ignores unrelated .def files", async () => {
    const plugin = createMagikPlugin();
    const moduleResult = await plugin.analyzeFile!(
      "/workspace/modules/rede/module.def",
      "rede 1\nrequires\n  sw_core\nend\n",
      "/workspace",
    );
    expect(moduleResult.symbols?.[0]?.id).toBe("magik:module:rede");
    expect(moduleResult.relations?.[0]).toMatchObject({
      kind: "magik:requires_module",
      toSymbolId: "magik:module:sw_core",
    });

    const ignored = await plugin.analyzeFile!(
      "/workspace/modules/rede/load_list.def",
      "poste_eletrico.magik\n",
      "/workspace",
    );
    expect(ignored.symbols).toEqual([]);
    expect(ignored.relations).toEqual([]);
  });
});

describe("ranges, docs, and Smallworld constructs", () => {
  it("captures ## doc comments and startLine/endLine slices", () => {
    const source = [
      "_package user",
      "## Electric pole exemplar used by the GIS network.",
      "_pragma(classify_level=basic, topic={rede})",
      "def_slotted_exemplar(:poste_eletrico, {{:id, _unset}}, {:rwo_record})",
      "$",
      "## Returns true when the pole is active.",
      "_private _method poste_eletrico.ativo?",
      "    _return _true",
      "_endmethod",
    ].join("\n");

    const result = parseMagikFile("poste_eletrico.magik", source);
    const exemplar = result.symbols.find((symbol) => symbol.kind === "exemplar");
    const method = result.symbols.find((symbol) => symbol.kind === "method");

    expect(exemplar?.docComment).toContain("Electric pole exemplar");
    expect(exemplar?.startLine).toBe(4);
    expect(exemplar?.endLine).toBe(4);
    expect(method?.docComment).toContain("Returns true when the pole is active.");
    expect(method?.startLine).toBe(7);
    expect(method?.endLine).toBe(9);
    expect(method?.signature).toContain("_method poste_eletrico.ativo?");
    expect(method?.visibility).toBe("private");
    expect(method?.containerId).toBe("user:poste_eletrico");
  });

  it("maps define_slot_access and ^<< assignment methods", () => {
    const source = `
_package user
$
poste_eletrico.define_slot_access(:id, :readable, :writable)
$
_method poste_eletrico.id ^<< val
    .id << val
_endmethod
$
`;
    const result = parseMagikFile("poste.magik", source);
    expect(result.symbols).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "user:poste_eletrico.id",
          kind: "slot_access",
        }),
        expect.objectContaining({
          id: "user:poste_eletrico.id^<<",
          kind: "method",
        }),
      ]),
    );
  });

  it("detects literal and dynamic perform() dispatch", () => {
    const source = `
_method poste_eletrico.dispatch(name)
    _self.perform(:atualizar!)
    _self.perform(name)
    sys!perform(:reset)
_endmethod
`;
    const result = parseMagikFile("poste.magik", source);
    expect(result.confidence.metrics.dynamicDispatchCount).toBeGreaterThanOrEqual(2);
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: "user:poste_eletrico.dispatch",
          targetId: "user:poste_eletrico.atualizar!",
          kind: "calls",
          variant: "dynamic",
        }),
      ]),
    );
  });

  it("reads load_list.txt entries for a module", () => {
    const result = parseLoadList(
      "/repo/modules/rede_eletrica/load_list.txt",
      "# loads\nposte_eletrico.magik\nrede_methods.magik\n",
    );
    expect(result.symbols[0]?.kind).toBe("load_list");
    expect(result.dependencies.map((edge) => edge.targetId)).toEqual([
      "poste_eletrico.magik",
      "rede_methods.magik",
    ]);
  });
});

describe("mapping confidence", () => {
  it("scores a clean mapped file as high", () => {
    const result = parseMagikFile("clean.magik", METHOD_SOURCE);
    expect(result.confidence.level).toBe("high");
    expect(result.confidence.recommendedStrategy).toBe("use-graph");
    expect(result.confidence.score).toBeGreaterThanOrEqual(80);
  });

  it("scores dynamic dispatch as medium or lower", () => {
    const source = `
_method poste_eletrico.dispatch(name)
    _self.perform(name)
    other.perform(name)
    unknown.perform(name)
    missing.perform(name)
_endmethod
`;
    const result = parseMagikFile("dynamic.magik", source);
    expect(result.confidence.metrics.dynamicDispatchCount).toBeGreaterThanOrEqual(3);
    expect(["medium", "low"]).toContain(result.confidence.level);
    expect(result.confidence.reasons.some((reason) => reason.includes("perform()"))).toBe(true);
  });

  it("scores an unclosed method as low", () => {
    const result = parseMagikFile(
      "broken.magik",
      "_method poste_eletrico.ativo?\n    _return _true\n",
    );
    expect(result.confidence.metrics.unclosedBlocks).toBeGreaterThan(0);
    expect(result.confidence.level).toBe("low");
    expect(result.confidence.recommendedStrategy).toBe("read-source-directly");
    expect(result.confidence.reasons.some((reason) => reason.includes("Unmatched"))).toBe(true);
  });

  it("summarizes confidence across a directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "magik-audit-"));
    await mkdir(join(root, "source"), { recursive: true });
    await writeFile(join(root, "source", "clean.magik"), METHOD_SOURCE, "utf8");
    await writeFile(
      join(root, "source", "broken.magik"),
      "_method poste_eletrico.ativo?\n    _return _true\n",
      "utf8",
    );

    const report = await analyzeDirectoryConfidence(root);
    expect(report.results).toHaveLength(2);
    expect(report.summary.metrics.unclosedBlocks).toBeGreaterThan(0);
    expect(report.text).toContain("Magik mapping confidence");
    expect(summarizeMappingConfidence(report.results).score).toBe(report.summary.score);
  });
});

describe("CodeGraphy adapter upgrades", () => {
  it("emits ranges, signatures, doc comments, and file confidence metadata", async () => {
    const plugin = createMagikPlugin();
    const source = [
      "## Pole activity predicate.",
      "_pragma(classify_level=basic, topic={rede})",
      "_method poste_eletrico.ativo?",
      "    _return _true",
      "_endmethod",
    ].join("\n");

    const analysis = await plugin.analyzeFile!(
      "/workspace/src/poste_eletrico.magik",
      source,
      "/workspace",
    );
    const method = analysis.symbols?.find((symbol) => symbol.name === "poste_eletrico.ativo?");
    expect(method?.range).toMatchObject({ startLine: 3, endLine: 5 });
    expect(method?.signature).toContain("poste_eletrico.ativo?");
    expect(method?.metadata?.docComment).toContain("Pole activity predicate.");
    expect(method?.metadata?.qualifiedName).toBe("user:poste_eletrico.ativo?");
    expect(analysis.nodes?.[0]?.metadata?.confidenceLevel).toBe("high");
    expect(analysis.nodes?.[0]?.metadata?.recommendedStrategy).toBe("use-graph");
  });
});

describe("huge-file performance", () => {
  it("parses thousands of methods in a single linear pass", () => {
    const methods = Array.from({ length: 2500 }, (_, index) => {
      return [
        `## Method ${index}`,
        `_method lote_grande.op_${index}()`,
        `    _self.op_${(index + 1) % 2500}()`,
        `_endmethod`,
      ].join("\n");
    });
    const source = ["_package user", "def_slotted_exemplar(:lote_grande, {}, {})", ...methods].join("\n");
    const started = Date.now();
    const result = parseMagikFile("lote_grande.magik", source);
    const elapsed = Date.now() - started;
    expect(result.symbols.filter((symbol) => symbol.kind === "method")).toHaveLength(2500);
    expect(result.symbols.find((symbol) => symbol.name === "lote_grande.op_0")?.endLine).toBeGreaterThan(
      result.symbols.find((symbol) => symbol.name === "lote_grande.op_0")?.startLine ?? 0,
    );
    expect(elapsed).toBeLessThan(4000);
  });
});
