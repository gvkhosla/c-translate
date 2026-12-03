import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import * as NodeCommandExecutor from '@effect/platform-node/NodeCommandExecutor';
import * as FetchHttpClient from '@effect/platform/FetchHttpClient';
import { Layer } from 'effect';

// Import only production implementations we need; a desktop never needs NodeTerminal or a worker pool.
export const DesktopPlatform = Layer.merge(
  NodeCommandExecutor.layer.pipe(Layer.provideMerge(NodeFileSystem.layer)),
  FetchHttpClient.layer,
);
export type DesktopPlatform = Layer.Layer.Success<typeof DesktopPlatform>;
