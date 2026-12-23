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

function emptyMetrics(): MagikConfidenceMetrics {
  return {
    totalDefinitions: 0,
    mappedDefinitions: 0,
    dynamicDispatchCount: 0,
    unresolvedReceivers: 0,
    unclosedBlocks: 0,
    pragmaCoverage: 1,
    syntaxAnomalies: 0,
    callCount: 0,
    unmappedExecutable: 0,
  };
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
        ? "Unmatched Magik block"
        : `Unmatched ${metrics.unclosedBlocks} Magik block(s)`,
    );
  }

  if (metrics.syntaxAnomalies > 0) {
    score -= Math.min(40, metrics.syntaxAnomalies * 15);
    reasons.push(
      metrics.syntaxAnomalies === 1
        ? "Detected 1 Magik syntax anomaly"
        : `Detected ${metrics.syntaxAnomalies} Magik syntax anomalies`,
    );
  }

  if (metrics.dynamicDispatchCount > 0) {
    const dynamicRatio =
      metrics.callCount === 0 ? 1 : metrics.dynamicDispatchCount / Math.max(metrics.callCount, 1);
    const penalty =
      dynamicRatio >= 0.5
        ? Math.min(36, metrics.dynamicDispatchCount * 6)
        : Math.min(18, metrics.dynamicDispatchCount * 3);
    score -= penalty;
    reasons.push(
      `Detected ${metrics.dynamicDispatchCount} dynamic perform() dispatch${
        metrics.dynamicDispatchCount === 1 ? "" : "es"
      }`,
    );
  }

  if (metrics.unresolvedReceivers > 0) {
    const denominator = Math.max(metrics.callCount, metrics.unresolvedReceivers, 1);
    const unresolvedRatio = metrics.unresolvedReceivers / denominator;
    if (unresolvedRatio >= 0.35) {
      score -= Math.min(25, Math.round(unresolvedRatio * 25));
      reasons.push("High ratio of unresolved receiver calls");
    } else if (unresolvedRatio >= 0.15) {
      score -= 8;
      reasons.push(
        `Detected ${metrics.unresolvedReceivers} unresolved receiver call${
          metrics.unresolvedReceivers === 1 ? "" : "s"
        }`,
      );
    } else {
      reasons.push(
        `Detected ${metrics.unresolvedReceivers} unresolved receiver call${
          metrics.unresolvedReceivers === 1 ? "" : "s"
        }`,
      );
    }
  }

  if (metrics.mappedDefinitions >= 4 && metrics.pragmaCoverage < 0.25) {
    score -= 8;
    reasons.push("Low _pragma coverage on mapped definitions");
  }

  if (metrics.unmappedExecutable > 0 && metrics.mappedDefinitions === 0) {
    score = Math.min(score, 49);
    reasons.push("Non-empty Magik source produced no mapped symbols");
  }

  if (
    (metrics.unclosedBlocks > 0 || metrics.syntaxAnomalies > 0) &&
    score >= (thresholds?.high ?? DEFAULT_HIGH)
  ) {
    score = (thresholds?.high ?? DEFAULT_HIGH) - 1;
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
  return estimateMagikMappingConfidence(emptyMetrics(), thresholds);
}

function fileWeight(result: MagikParseResult): number {
  return Math.max(result.confidence.metrics.mappedDefinitions, 1);
}

export function summarizeMappingConfidence(
  results: readonly MagikParseResult[],
  thresholds?: MagikConfidenceThresholds,
): MagikMappingConfidence {
  const metrics = emptyMetrics();
  metrics.pragmaCoverage = 0;

  let pragmaWeight = 0;
  let scoreWeight = 0;
  let weightedScore = 0;
  for (const result of results) {
    const current = result.confidence.metrics;
    const weight = fileWeight(result);
    metrics.totalDefinitions += current.totalDefinitions;
    metrics.mappedDefinitions += current.mappedDefinitions;
    metrics.dynamicDispatchCount += current.dynamicDispatchCount;
    metrics.unresolvedReceivers += current.unresolvedReceivers;
    metrics.unclosedBlocks += current.unclosedBlocks;
    metrics.syntaxAnomalies += current.syntaxAnomalies ?? 0;
    metrics.callCount += current.callCount ?? 0;
    metrics.unmappedExecutable += current.unmappedExecutable ?? 0;
    pragmaWeight += current.pragmaCoverage * weight;
    scoreWeight += weight;
    weightedScore += result.confidence.score * weight;
  }

  metrics.pragmaCoverage = scoreWeight === 0 ? 1 : Number((pragmaWeight / scoreWeight).toFixed(2));

  const reasons: string[] = [];
  const average = scoreWeight === 0 ? 100 : weightedScore / scoreWeight;
  reasons.push(
    `Directory score is the definition-weighted average of ${results.length} file score${
      results.length === 1 ? "" : "s"
    } (${average.toFixed(1)})`,
  );

  const lowFiles = results.filter((result) => result.confidence.level === "low").length;
  const mediumFiles = results.filter((result) => result.confidence.level === "medium").length;
  const lowPenalty = Math.min(12, lowFiles * 4);
  const mediumPenalty = Math.min(6, mediumFiles * 2);
  if (lowPenalty > 0) {
    reasons.push(
      `Subtracted ${lowPenalty} point(s) for ${lowFiles} low-confidence file${lowFiles === 1 ? "" : "s"}`,
    );
  }
  if (mediumPenalty > 0) {
    reasons.push(
      `Subtracted ${mediumPenalty} point(s) for ${mediumFiles} medium-confidence file${
        mediumFiles === 1 ? "" : "s"
      }`,
    );
  }
  if (metrics.unclosedBlocks > 0) {
    reasons.push(
      metrics.unclosedBlocks === 1
        ? "Directory contains an unmatched Magik block"
        : `Directory contains ${metrics.unclosedBlocks} unmatched Magik block(s)`,
    );
  }
  if (metrics.syntaxAnomalies > 0) {
    reasons.push(
      metrics.syntaxAnomalies === 1
        ? "Directory contains 1 Magik syntax anomaly"
        : `Directory contains ${metrics.syntaxAnomalies} Magik syntax anomalies`,
    );
  }

  let score = clampScore(average - lowPenalty - mediumPenalty);
  if ((metrics.unclosedBlocks > 0 || metrics.syntaxAnomalies > 0 || lowFiles > 0) && score >= (thresholds?.high ?? DEFAULT_HIGH)) {
    score = (thresholds?.high ?? DEFAULT_HIGH) - 1;
    reasons.push("Directory score capped below high because at least one file needs source verification");
  }

  const level = levelFor(score, thresholds);
  return {
    score,
    ratio: Number((score / 100).toFixed(2)),
    level,
    recommendedStrategy: strategyFor(level),
    metrics,
    reasons,
  };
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
    `syntaxAnomalies: ${summary.metrics.syntaxAnomalies}`,
    `pragmaCoverage: ${summary.metrics.pragmaCoverage}`,
    "aggregation: definition-weighted average of file scores, minus 4 points per low file (max 12) and 2 points per medium file (max 6)",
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
