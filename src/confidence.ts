import type {
  MagikConfidenceLevel,
  MagikConfidenceMetrics,
  MagikConfidenceThresholds,
  MagikMappingConfidence,
  MagikParseResult,
  MagikRecommendedStrategy,
} from "./types.js";

const DEFAULT_HIGH = 80;
const DEFAULT_MEDIUM = 55;

function clampScore(value: number): number {
  if (value < 0) {
    return 0;
  }
  if (value > 100) {
    return 100;
  }
  return Math.round(value);
}

function levelFor(
  score: number,
  thresholds: MagikConfidenceThresholds | undefined,
): MagikConfidenceLevel {
  const high = thresholds?.high ?? DEFAULT_HIGH;
  const medium = thresholds?.medium ?? DEFAULT_MEDIUM;
  if (score >= high) {
    return "high";
  }
  if (score >= medium) {
    return "medium";
  }
  return "low";
}

function strategyFor(level: MagikConfidenceLevel): MagikRecommendedStrategy {
  if (level === "high") {
    return "use-graph";
  }
  if (level === "medium") {
    return "verify-flagged-in-source";
  }
  return "read-source-directly";
}

export function estimateMagikMappingConfidence(
  metrics: MagikConfidenceMetrics,
  thresholds?: MagikConfidenceThresholds,
): MagikMappingConfidence {
  const reasons: string[] = [];
  let score = 100;

  const mappedRatio =
    metrics.totalDefinitions === 0
      ? 1
      : metrics.mappedDefinitions / metrics.totalDefinitions;

  if (metrics.totalDefinitions > 0 && mappedRatio < 1) {
    const missed = metrics.totalDefinitions - metrics.mappedDefinitions;
    score -= Math.min(40, missed * 8);
    reasons.push(
      `Mapped ${metrics.mappedDefinitions} of ${metrics.totalDefinitions} detected definitions`,
    );
  }

  if (metrics.unclosedBlocks > 0) {
    score -= Math.min(60, metrics.unclosedBlocks * 50);
    reasons.push(
      metrics.unclosedBlocks === 1
        ? "Unmatched _method/_endmethod block"
        : `Unmatched ${metrics.unclosedBlocks} Magik block(s)`,
    );
  }

  if (metrics.dynamicDispatchCount > 0) {
    score -= Math.min(36, metrics.dynamicDispatchCount * 6);
    reasons.push(
      `Detected ${metrics.dynamicDispatchCount} dynamic perform() dispatch${
        metrics.dynamicDispatchCount === 1 ? "" : "es"
      }`,
    );
  }

  if (metrics.unresolvedReceivers > 0) {
    const unresolvedRatio =
      metrics.mappedDefinitions === 0
        ? 1
        : metrics.unresolvedReceivers / Math.max(metrics.mappedDefinitions, 1);
    score -= Math.min(35, Math.round(unresolvedRatio * 35) + metrics.unresolvedReceivers);
    reasons.push(
      unresolvedRatio >= 0.35
        ? "High ratio of unresolved receiver calls"
        : `Detected ${metrics.unresolvedReceivers} unresolved receiver call${
            metrics.unresolvedReceivers === 1 ? "" : "s"
          }`,
    );
  }

  if (metrics.mappedDefinitions >= 4 && metrics.pragmaCoverage < 0.25) {
    score -= 8;
    reasons.push("Low _pragma coverage on mapped definitions");
  }

  const finalScore = clampScore(score);
  const level = levelFor(finalScore, thresholds);
  if (reasons.length === 0) {
    reasons.push("All detected Magik definitions were mapped with static call targets");
  }

  return {
    score: finalScore,
    ratio: Number((finalScore / 100).toFixed(2)),
    level,
    recommendedStrategy: strategyFor(level),
    metrics,
    reasons,
  };
}

export function emptyConfidence(
  thresholds?: MagikConfidenceThresholds,
): MagikMappingConfidence {
  return estimateMagikMappingConfidence(
    {
      totalDefinitions: 0,
      mappedDefinitions: 0,
      dynamicDispatchCount: 0,
      unresolvedReceivers: 0,
      unclosedBlocks: 0,
      pragmaCoverage: 1,
    },
    thresholds,
  );
}

export function summarizeMappingConfidence(
  results: readonly MagikParseResult[],
  thresholds?: MagikConfidenceThresholds,
): MagikMappingConfidence {
  const metrics: MagikConfidenceMetrics = {
    totalDefinitions: 0,
    mappedDefinitions: 0,
    dynamicDispatchCount: 0,
    unresolvedReceivers: 0,
    unclosedBlocks: 0,
    pragmaCoverage: 0,
  };

  let pragmaWeight = 0;
  for (const result of results) {
    const current = result.confidence.metrics;
    metrics.totalDefinitions += current.totalDefinitions;
    metrics.mappedDefinitions += current.mappedDefinitions;
    metrics.dynamicDispatchCount += current.dynamicDispatchCount;
    metrics.unresolvedReceivers += current.unresolvedReceivers;
    metrics.unclosedBlocks += current.unclosedBlocks;
    pragmaWeight += current.pragmaCoverage * Math.max(current.mappedDefinitions, 1);
  }

  const weight = results.reduce(
    (sum, result) => sum + Math.max(result.confidence.metrics.mappedDefinitions, 1),
    0,
  );
  metrics.pragmaCoverage = weight === 0 ? 1 : Number((pragmaWeight / weight).toFixed(2));

  const summary = estimateMagikMappingConfidence(metrics, thresholds);
  if (results.length > 0) {
    const lowFiles = results.filter((result) => result.confidence.level === "low").length;
    const mediumFiles = results.filter((result) => result.confidence.level === "medium").length;
    if (lowFiles > 0) {
      summary.reasons.push(`${lowFiles} file(s) scored low mapping confidence`);
    }
    if (mediumFiles > 0) {
      summary.reasons.push(`${mediumFiles} file(s) scored medium mapping confidence`);
    }
  }
  return summary;
}

export function formatMappingConfidenceReport(
  results: readonly MagikParseResult[],
  summary: MagikMappingConfidence = summarizeMappingConfidence(results),
): string {
  const lines = [
    "Magik mapping confidence",
    `score: ${summary.score} (${summary.ratio})`,
    `level: ${summary.level}`,
    `recommendedStrategy: ${summary.recommendedStrategy}`,
    `files: ${results.length}`,
    `definitions: ${summary.metrics.mappedDefinitions}/${summary.metrics.totalDefinitions}`,
    `dynamicDispatchCount: ${summary.metrics.dynamicDispatchCount}`,
    `unresolvedReceivers: ${summary.metrics.unresolvedReceivers}`,
    `unclosedBlocks: ${summary.metrics.unclosedBlocks}`,
    `pragmaCoverage: ${summary.metrics.pragmaCoverage}`,
    "reasons:",
    ...summary.reasons.map((reason) => `- ${reason}`),
  ];

  const flagged = results.filter((result) => result.confidence.level !== "high");
  if (flagged.length > 0) {
    lines.push("flagged files:");
    for (const result of flagged) {
      lines.push(
        `- ${result.filePath}: ${result.confidence.level} ${result.confidence.score} (${result.confidence.recommendedStrategy})`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
