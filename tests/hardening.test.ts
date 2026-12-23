import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyzeDirectoryConfidence,
  parseMagikFile,
  parseModuleDef,
  summarizeMappingConfidence,
} from "../src/index.js";

describe("Magik block matching", () => {
  it("does not treat _handling/_with/_proc as an unclosed block", () => {
    const source = `
_method network_asset.load()
    _handling error
    _with _proc @handler(cond)
        _return _unset
    _endproc
    _handling warning, error
    _with _default
    _self.open()
_endmethod
`;
    const result = parseMagikFile("handling.magik", source);
    expect(result.confidence.metrics.unclosedBlocks).toBe(0);
    expect(result.confidence.level).toBe("high");
    expect(result.symbols[0]?.endLine).toBeGreaterThan(result.symbols[0]?.startLine ?? 0);
  });

  it("matches _protect/_lock/_try/_catch/_loop/_if without requiring _endhandling", () => {
    const source = `
_method network_asset.sync(store)
    _protect
        _lock store
            _try _with cond
                _for item _over store.elements()
                _loop
                    _if item.ready?
                    _then
                        item.commit()
                    _endif
                _finally
                    item.close()
                _endloop
            _when error
                cond.report_string()
            _endtry
        _endlock
    _protection
        store.release()
    _endprotect
    _catch error
        _self.recover()
    _endcatch
_endmethod
`;
    const result = parseMagikFile("blocks.magik", source);
    expect(result.confidence.metrics.unclosedBlocks).toBe(0);
    expect(result.confidence.metrics.syntaxAnomalies).toBe(0);
    expect(result.confidence.level).toBe("high");
  });

  it("still penalises genuinely unclosed blocks", () => {
    const result = parseMagikFile(
      "unclosed.magik",
      "_method network_asset.walk()\n    _if _true\n    _then\n        _self.step()\n_endmethod\n",
    );
    expect(result.confidence.metrics.unclosedBlocks).toBeGreaterThan(0);
    expect(result.confidence.level).not.toBe("high");
    expect(result.confidence.recommendedStrategy).not.toBe("use-graph");
  });
});

describe("definitions, ranges, and globals", () => {
  it("maps define_* calls whose argument lists start with ## doc comments", () => {
    const source = `
my_exemplar.define_pseudo_slot(
  ## Doc comment describing the slot
  :my_slot,
  _unset,
  :public
)
my_exemplar.define_shared_constant(
  ## Default status
  :default_status,
  :planned,
  :public
)
my_exemplar.define_shared_variable(
  ## Cache
  :asset_cache,
  _unset,
  :private
)
my_exemplar.define_slot_access(
  ## Identifier
  :id,
  :readable,
  :writable
)
`;
    const result = parseMagikFile("docs.magik", source);
    expect(result.symbols.map((symbol) => symbol.id)).toEqual(
      expect.arrayContaining([
        "user:my_exemplar.my_slot",
        "user:my_exemplar.default_status",
        "user:my_exemplar.asset_cache",
        "user:my_exemplar.id",
      ]),
    );
    expect(result.symbols.find((symbol) => symbol.id === "user:my_exemplar.my_slot")?.docComment).toContain(
      "Doc comment describing the slot",
    );
    expect(result.confidence.metrics.syntaxAnomalies).toBe(0);
    expect(result.confidence.metrics.mappedDefinitions).toBe(4);
  });

  it("maps define_pseudo_slot including multi-line calls", () => {
    const source = `
network_asset.define_pseudo_slot(:inspection_note, _unset, :public)
network_asset.define_pseudo_slot(
    :crew_label,
    :unassigned,
    :private)
`;
    const result = parseMagikFile("pseudo.magik", source);
    expect(result.symbols).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "user:network_asset.inspection_note",
          kind: "pseudo_slot",
          startLine: 2,
          endLine: 2,
          visibility: "public",
        }),
        expect.objectContaining({
          id: "user:network_asset.crew_label",
          kind: "pseudo_slot",
          startLine: 3,
          endLine: 6,
          visibility: "private",
        }),
      ]),
    );
    expect(result.confidence.level).toBe("high");
  });

  it("never scores a non-empty unmapped file as 100/high", () => {
    const result = parseMagikFile("script.magik", '_package user\n$\nwrite("hello")\nfoo.bar()\n$\n');
    expect(result.symbols).toHaveLength(0);
    expect(result.confidence.score).toBeLessThan(80);
    expect(result.confidence.recommendedStrategy).not.toBe("use-graph");
    expect(result.confidence.reasons.some((reason) => reason.includes("no mapped symbols"))).toBe(true);
  });

  it("treats _global << _proc as a callable scope with body calls", () => {
    const source = `
_global normalise_asset_id << _proc(raw_id, prefix)
    raw_id.as_text()
    network_asset.lookup(raw_id)
    _return prefix
_endproc
`;
    const result = parseMagikFile("global.magik", source);
    const globalProc = result.symbols.find((symbol) => symbol.id === "user:normalise_asset_id");
    expect(globalProc).toMatchObject({
      kind: "global",
      startLine: 2,
      endLine: 6,
    });
    expect(globalProc?.signature).toContain("_proc(raw_id,prefix)");
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: "user:normalise_asset_id",
          targetId: "var:raw_id.as_text",
          variant: "variable",
        }),
        expect.objectContaining({
          sourceId: "user:normalise_asset_id",
          targetId: "user:network_asset.lookup",
        }),
      ]),
    );
  });

  it("extends multi-line definition ranges to the closing parenthesis", () => {
    const source = `
def_slotted_exemplar(:network_asset,
    {
        {:id, _unset}
    },
    {:rwo_record})
$
network_asset.define_shared_constant(:default_status,
    :planned,
    :public)
$
network_asset.define_shared_variable(:asset_cache,
    _unset,
    :private)
$
network_asset.define_slot_access(:id,
    :readable,
    :writable)
$
_global asset_registry << _unset
$
`;
    const result = parseMagikFile("ranges.magik", source);
    const byId = Object.fromEntries(result.symbols.map((symbol) => [symbol.id, symbol]));
    expect(byId["user:network_asset"]?.endLine).toBe(6);
    expect(byId["user:network_asset.default_status"]?.endLine).toBe(10);
    expect(byId["user:network_asset.asset_cache"]?.endLine).toBe(14);
    expect(byId["user:network_asset.id"]?.endLine).toBe(18);
    expect(byId["user:asset_registry"]?.endLine).toBe(20);
  });
});

describe("module.def duplicates", () => {
  it("does not penalise duplicate requires entries", () => {
    const requires = [
      ...Array.from({ length: 123 }, (_, index) => `    dep_${index}`),
      "    dep_0",
      "    dep_1",
      "    dep_2",
    ];
    const source = ["network_assets 1", "requires", ...requires, "end", ""].join("\n");
    const result = parseModuleDef("module.def", source);
    expect(result.dependencies).toHaveLength(123);
    expect(result.confidence.metrics.mappedDefinitions).toBe(result.confidence.metrics.totalDefinitions);
    expect(result.confidence.score).toBe(100);
    expect(result.confidence.level).toBe("high");
  });
});

describe("calls, dispatch, and receivers", () => {
  it("emits unresolved dynamic edges for variable and concatenated perform() names", () => {
    const source = `
_method network_asset.dispatch(msg_name, suffix, target)
    _self.perform(:activate!)
    _self.perform(msg_name)
    _self.perform(:build_ + suffix)
    _self.perform("build_" + suffix)
    target.perform(msg_name, _self.id)
_endmethod
`;
    const result = parseMagikFile("dispatch.magik", source);
    expect(result.confidence.metrics.dynamicDispatchCount).toBe(5);
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          targetId: "user:network_asset.activate!",
          variant: "dynamic",
        }),
        expect.objectContaining({
          targetId: "dynamic:msg_name",
          variant: "dynamic-unresolved",
        }),
        expect.objectContaining({
          targetId: "dynamic:build_+",
          variant: "dynamic-unresolved",
        }),
        expect.objectContaining({
          targetId: "dynamic:computed",
          variant: "dynamic-unresolved",
        }),
      ]),
    );
    expect(result.dependencies.some((edge) => edge.targetId.includes("build_@"))).toBe(false);
    expect(result.dependencies.some((edge) => edge.targetId === "user:network_asset.build_")).toBe(false);
  });

  it("resolves inferred locals and labels remaining variable receivers", () => {
    const source = `
_method network_asset.apply_status(a_stream, l_order)
    _local current << network_asset.new(l_order.id)
    a_stream.get_line()
    l_order.id()
    current.active?
    current.touch()
    _for item _over items.elements()
    _loop
        item.close()
    _endloop
_endmethod
`;
    const result = parseMagikFile("receivers.magik", source);
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetId: "var:a_stream.get_line", variant: "variable" }),
        expect.objectContaining({ targetId: "var:l_order.id", variant: "variable" }),
        expect.objectContaining({ targetId: "user:network_asset.touch" }),
        expect.objectContaining({ targetId: "var:item.close", variant: "variable" }),
      ]),
    );
    expect(result.dependencies.some((edge) => edge.targetId === "user:a_stream.get_line")).toBe(false);
    expect(result.confidence.score).toBeGreaterThanOrEqual(80);
  });

  it("keeps scanning calls and perform() on assignment right-hand sides", () => {
    const source = `
_method network_asset.update(obj, other, coord_symbol)
    _self.slot << _self.helper()
    obj.slot << other.perform(:msg)
    obj.slot << other.perform(coord_symbol)
_endmethod
`;
    const result = parseMagikFile("rhs.magik", source);
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          targetId: "user:network_asset.slot<<",
          variant: "assignment",
        }),
        expect.objectContaining({
          targetId: "user:network_asset.helper",
        }),
        expect.objectContaining({
          targetId: "var:other.msg",
          variant: "dynamic",
        }),
        expect.objectContaining({
          targetId: "dynamic:coord_symbol",
          variant: "dynamic-unresolved",
        }),
      ]),
    );
  });

  it("treats implicitly assigned variables and _for binders as var receivers", () => {
    const source = `
_method network_asset.load()
    a_stream << input_stream.new()
    a_stream.get()
    l_cursor << cursor.new()
    l_cursor.get()
    in << a_stream
    in.get_line()
    scratch << _unset
    scratch.close()
    _for item _over items.elements()
    _loop
        item.close()
    _endloop
    _for k, v _over table.fast_keys_and_elements()
    _loop
        v.touch()
        k.as_text()
    _endloop
_endmethod
`;
    const result = parseMagikFile("implicit.magik", source);
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetId: "user:input_stream.get" }),
        expect.objectContaining({ targetId: "user:cursor.get" }),
        expect.objectContaining({ targetId: "user:input_stream.get_line" }),
        expect.objectContaining({ targetId: "var:scratch.close", variant: "variable" }),
        expect.objectContaining({ targetId: "var:item.close", variant: "variable" }),
        expect.objectContaining({ targetId: "var:v.touch", variant: "variable" }),
        expect.objectContaining({ targetId: "var:k.as_text", variant: "variable" }),
      ]),
    );
    expect(result.dependencies.some((edge) => edge.targetId === "user:a_stream.get")).toBe(false);
    expect(result.dependencies.some((edge) => edge.targetId === "user:l_cursor.get")).toBe(false);
    expect(result.dependencies.some((edge) => edge.targetId === "user:in.get_line")).toBe(false);
  });

  it("does not infer the enclosing exemplar from _self.method() assignments", () => {
    const source = `
_method my_exemplar.load()
    v << _self.get_data()
    v.empty?
    v.empty?()
    l_me << _self
    l_me.empty?()
    cloned << _clone
    cloned.empty?()
_endmethod
`;
    const result = parseMagikFile("infer-self.magik", source);
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetId: "user:my_exemplar.get_data" }),
        expect.objectContaining({ targetId: "var:v.empty?", variant: "variable" }),
        expect.objectContaining({ targetId: "user:my_exemplar.empty?" }),
      ]),
    );
    expect(
      result.dependencies.filter((edge) => edge.targetId === "user:my_exemplar.empty?").length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("binds consecutive leading .slot assignments to _self", () => {
    const source = `
_method my_exemplar.init(a_parent, a_view)
    .task << a_parent
    .elec_view << a_view
_endmethod
`;
    const result = parseMagikFile("leading-dot.magik", source);
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          targetId: "user:my_exemplar.task<<",
          variant: "assignment",
        }),
        expect.objectContaining({
          targetId: "user:my_exemplar.elec_view<<",
          variant: "assignment",
        }),
      ]),
    );
    expect(result.dependencies.some((edge) => edge.targetId.includes("a_parent.elec_view"))).toBe(false);
  });

  it("recognizes chained perform() and keeps distinct call sites", () => {
    const source = `
_method my_exemplar.dispatch(a_geo)
    a_geo.rwo.perform(:alias)
    x.substitute_string()
    y.substitute_string()
    x.substitute_string()
    y.substitute_string()
    _self.perform(:one)
    _self.perform(:two)
_endmethod
`;
    const result = parseMagikFile("chain.magik", source);
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          targetId: "var:rwo.alias",
          variant: "dynamic",
        }),
        expect.objectContaining({ targetId: "user:my_exemplar.one", variant: "dynamic" }),
        expect.objectContaining({ targetId: "user:my_exemplar.two", variant: "dynamic" }),
      ]),
    );
    expect(result.dependencies.some((edge) => edge.targetId === "var:rwo.perform")).toBe(false);
    expect(result.dependencies.filter((edge) => edge.targetId === "user:x.substitute_string")).toHaveLength(2);
    expect(result.dependencies.filter((edge) => edge.targetId === "user:y.substitute_string")).toHaveLength(2);
    expect(result.confidence.metrics.dynamicDispatchCount).toBeGreaterThanOrEqual(3);
  });

  it("does not attribute chained calls after closers or literals to _self", () => {
    const source = `
_method my_exemplar.run(arr)
    fn().an_element()
    arr[1].as_number()
    "".concatenation("x")
    6.min(3)
    {}.new()
    .task.debug("hi")
_endmethod
`;
    const result = parseMagikFile("chained-receivers.magik", source);
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ targetId: "var:chain.an_element", variant: "variable" }),
        expect.objectContaining({ targetId: "var:chain.as_number", variant: "variable" }),
        expect.objectContaining({ targetId: "var:chain.concatenation", variant: "variable" }),
        expect.objectContaining({ targetId: "var:chain.min", variant: "variable" }),
        expect.objectContaining({ targetId: "var:chain.new", variant: "variable" }),
        expect.objectContaining({ targetId: "var:task.debug", variant: "variable" }),
      ]),
    );
    expect(result.dependencies.some((edge) => edge.targetId === "user:my_exemplar.an_element")).toBe(false);
    expect(result.dependencies.some((edge) => edge.targetId === "user:my_exemplar.as_number")).toBe(false);
    expect(result.dependencies.some((edge) => edge.targetId === "user:my_exemplar.concatenation")).toBe(false);
    expect(result.dependencies.some((edge) => edge.targetId === "user:my_exemplar.min")).toBe(false);
    expect(result.dependencies.some((edge) => edge.targetId === "user:my_exemplar.new")).toBe(false);
    expect(result.dependencies.some((edge) => edge.targetId === "user:task.debug")).toBe(false);
  });

  it("classifies slot assignments separately from calls", () => {
    const source = `
_method network_asset.init(id)
    .id << id
    _self.status << :planned
    _return _self
_endmethod
`;
    const result = parseMagikFile("assign.magik", source);
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          targetId: "user:network_asset.id<<",
          variant: "assignment",
        }),
        expect.objectContaining({
          targetId: "user:network_asset.status<<",
          variant: "assignment",
        }),
      ]),
    );
    expect(result.confidence.metrics.unresolvedReceivers).toBe(0);
  });
});

describe("large enterprise-style files", () => {
  it("keeps high confidence on a 3,000-line file that uses _handling", () => {
    const methods = Array.from({ length: 420 }, (_, index) => {
      return [
        `_pragma(classify_level=basic, topic={lote})`,
        `_method lote_grande.op_${index}(store)`,
        `    _handling error _with _default`,
        `    _local current << lote_grande.new()`,
        `    current.op_${(index + 1) % 420}()`,
        `    store.lookup(current)`,
        `    _self.op_${(index + 1) % 420}()`,
        `_endmethod`,
        `$`,
      ].join("\n");
    });
    const source = [
      "_package user",
      "def_slotted_exemplar(:lote_grande, {}, {})",
      ...methods,
    ].join("\n");
    expect(source.split("\n").length).toBeGreaterThan(3200);
    const result = parseMagikFile("lote_grande.magik", source);
    expect(result.symbols.filter((symbol) => symbol.kind === "method")).toHaveLength(420);
    expect(result.confidence.metrics.unclosedBlocks).toBe(0);
    expect(result.confidence.level).toBe("high");
    expect(result.confidence.recommendedStrategy).toBe("use-graph");
  });
});

describe("syntax-error resilience", () => {
  it("recovers a later valid method after a missing _endmethod", () => {
    const source = `
_method survey_crew.broken()
    _self.id
$
_method survey_crew.ok()
    _self.reset()
_endmethod
`;
    const result = parseMagikFile("missing.magik", source);
    const broken = result.symbols.find((symbol) => symbol.name === "survey_crew.broken");
    const ok = result.symbols.find((symbol) => symbol.name === "survey_crew.ok");
    expect(broken?.endLine).toBeLessThan(ok?.startLine ?? 0);
    expect(ok).toMatchObject({ startLine: 5, endLine: 7 });
    expect(result.dependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: "user:survey_crew.ok",
          targetId: "user:survey_crew.reset",
        }),
      ]),
    );
    expect(result.confidence.metrics.unclosedBlocks).toBeGreaterThan(0);
    expect(result.confidence.recommendedStrategy).not.toBe("use-graph");
  });

  it("reports truncated definitions without crashing", () => {
    const result = parseMagikFile(
      "truncated.magik",
      "def_slotted_exemplar(:broken_asset,\n    {\n        {:id, _unset}\n",
    );
    expect(result.symbols[0]?.kind).toBe("exemplar");
    expect(result.confidence.metrics.syntaxAnomalies).toBeGreaterThan(0);
    expect(result.confidence.level).not.toBe("high");
    expect(["verify-flagged-in-source", "read-source-directly"]).toContain(
      result.confidence.recommendedStrategy,
    );
  });

  it("keeps valid symbols around a stray closer and mid-file corruption", () => {
    const source = `
def_slotted_exemplar(:survey_crew, {{:id, _unset}}, {})
$
_method survey_crew.before()
    _self.ok()
_endmethod
$
_endloop
survey_crew.define_shared_constant(
$
_method survey_crew.ok()
    _return _self
_endmethod
`;
    const result = parseMagikFile("corrupt.magik", source);
    expect(result.symbols.map((symbol) => symbol.name)).toEqual(
      expect.arrayContaining(["survey_crew", "survey_crew.before", "survey_crew.ok"]),
    );
    expect(result.confidence.metrics.syntaxAnomalies + result.confidence.metrics.unclosedBlocks).toBeGreaterThan(
      0,
    );
    expect(result.confidence.recommendedStrategy).not.toBe("use-graph");
  });
});

describe("directory confidence aggregation", () => {
  it("averages file scores instead of pooling penalties across the directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "magik-dir-"));
    await mkdir(join(root, "source"), { recursive: true });
    const clean = `
_pragma(classify_level=basic, topic={network})
_method network_asset.ok()
    _self.touch()
_endmethod
`;
    await writeFile(join(root, "source", "a.magik"), clean, "utf8");
    await writeFile(join(root, "source", "b.magik"), clean, "utf8");
    await writeFile(join(root, "source", "c.magik"), clean, "utf8");
    await writeFile(
      join(root, "source", "dynamic.magik"),
      `
_method network_asset.dispatch(name)
    _self.perform(name)
    other.perform(name)
    unknown.perform(name)
    missing.perform(name)
_endmethod
`,
      "utf8",
    );

    const report = await analyzeDirectoryConfidence(root);
    const average =
      report.results.reduce((sum, result) => sum + result.confidence.score, 0) / report.results.length;
    expect(report.results).toHaveLength(4);
    expect(Math.abs(report.summary.score - average)).toBeLessThan(12);
    expect(report.summary.score).toBeGreaterThan(60);
    expect(report.summary.reasons.some((reason) => reason.includes("definition-weighted average"))).toBe(
      true,
    );
    expect(summarizeMappingConfidence(report.results).score).toBe(report.summary.score);
  });
});
