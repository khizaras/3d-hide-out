/** Server-owned round state machine. Pure transition table + guards. */

export type Phase =
  | "WAITING_FOR_PLAYERS"
  | "COUNTDOWN"
  | "MAP_LOADING"
  | "PROP_HIDE"
  | "HUNT_ACTIVE"
  | "OVERTIME"
  | "ROUND_RESULTS"
  | "INTERMISSION";

export const PHASES: Phase[] = [
  "WAITING_FOR_PLAYERS",
  "COUNTDOWN",
  "MAP_LOADING",
  "PROP_HIDE",
  "HUNT_ACTIVE",
  "OVERTIME",
  "ROUND_RESULTS",
  "INTERMISSION",
];

const TRANSITIONS: Record<Phase, readonly Phase[]> = {
  WAITING_FOR_PLAYERS: ["COUNTDOWN"],
  COUNTDOWN: ["MAP_LOADING"],
  MAP_LOADING: ["PROP_HIDE"],
  PROP_HIDE: ["HUNT_ACTIVE"],
  HUNT_ACTIVE: ["OVERTIME", "ROUND_RESULTS"],
  OVERTIME: ["ROUND_RESULTS"],
  ROUND_RESULTS: ["INTERMISSION"],
  INTERMISSION: ["WAITING_FOR_PLAYERS"],
};

export function canTransition(from: Phase, to: Phase): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: Phase, to: Phase): void {
  if (!canTransition(from, to)) {
    throw new Error(`Illegal phase transition: ${from} -> ${to}`);
  }
}

/** Duration (seconds) for timed phases; 0 for untimed (WAITING). */
export function phaseDuration(phase: Phase, rules: {
  countdownSeconds: number;
  hideSeconds: number;
  huntSeconds: number;
  overtimeSeconds: number;
  resultsSeconds: number;
  intermissionSeconds: number;
}): number {
  switch (phase) {
    case "COUNTDOWN": return rules.countdownSeconds;
    case "PROP_HIDE": return rules.hideSeconds;
    case "HUNT_ACTIVE": return rules.huntSeconds;
    case "OVERTIME": return rules.overtimeSeconds;
    case "ROUND_RESULTS": return rules.resultsSeconds;
    case "INTERMISSION": return rules.intermissionSeconds;
    default: return 0;
  }
}

export type Winner = "hunters" | "props" | null;

export function resolveHuntEnd(
  propsRemaining: number,
  phase: Phase,
): { winner: Winner; nextPhase: Phase } {
  if (propsRemaining <= 0) return { winner: "hunters", nextPhase: "ROUND_RESULTS" };
  if (phase === "HUNT_ACTIVE" && propsRemaining === 1) {
    // Last-prop stand: grant overtime rather than ending instantly.
    return { winner: null, nextPhase: "OVERTIME" };
  }
  return { winner: "props", nextPhase: "ROUND_RESULTS" };
}

export function isHuntPhase(phase: Phase): boolean {
  return phase === "HUNT_ACTIVE" || phase === "OVERTIME";
}

export function isLobbyPhase(phase: Phase): boolean {
  return phase === "WAITING_FOR_PLAYERS" || phase === "COUNTDOWN" || phase === "MAP_LOADING";
}
