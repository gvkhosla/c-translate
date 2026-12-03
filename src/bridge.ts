import type { SessionEvent } from './session.js';
import type { Provider } from './sketch.js';
export interface StudioConfig {
  model: string;
  provider: Provider | null;
  ready: boolean;
  problem: string;
}
/** Promise-only boundary exposed to a sandboxed renderer, not the domain API. */
export interface StudioBridge {
  config(): Promise<StudioConfig>;
  chooseModel(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  discard(): Promise<void>;
  push(pcm: Int16Array, start: number, shareable: boolean): Promise<void>;
  setSketch(on: boolean): Promise<void>;
  exportText(text: string): Promise<boolean>;
  onEvent(cb: (event: SessionEvent) => void): () => void;
}
declare global {
  interface Window {
    studio?: StudioBridge;
  }
}
