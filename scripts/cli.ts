import * as Command from '@effect/platform/Command';
import * as NodeContext from '@effect/platform-node/NodeContext';
import * as NodeRuntime from '@effect/platform-node/NodeRuntime';
import { Effect, type Scope } from 'effect';

export const runMain = <A, E>(
  program: Effect.Effect<A, E, NodeContext.NodeContext | Scope.Scope>,
) =>
  NodeRuntime.runMain(
    Effect.scoped(program).pipe(Effect.provide(NodeContext.layer)),
  );

export const runCommand = (command: Command.Command) =>
  Effect.gen(function* () {
    const code = yield* command.pipe(
      Command.stdout('inherit'),
      Command.stderr('inherit'),
      Command.exitCode,
    );
    if (code !== 0) {
      const name = Command.flatten(command)[0].command;
      return yield* Effect.fail(new Error(`${name} exited with code ${code}`));
    }
  });
