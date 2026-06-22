import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import type { PaperState } from "./types.js";

const logger = pino({ name: "paper-state" });

export function loadState(stateFile: string): PaperState | null {
  const filePath = path.resolve(stateFile);
  if (!fs.existsSync(filePath)) {
    logger.info({ stateFile: filePath }, "No existing state found");
    return null;
  }
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const state = JSON.parse(raw) as PaperState;
    logger.info({ stateFile: filePath, lastUpdate: new Date(state.lastUpdate).toISOString() }, "State loaded");
    return state;
  } catch (err) {
    logger.error({ err }, "Failed to load state");
    return null;
  }
}

export function saveState(state: PaperState, stateFile: string): void {
  const filePath = path.resolve(stateFile);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  state.lastUpdate = Date.now();
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2));
  logger.debug({ stateFile: filePath }, "State saved");
}

export function stateFilePath(mode: string, symbol: string): string {
  return `state/paper_${mode}_${symbol}.json`;
}
