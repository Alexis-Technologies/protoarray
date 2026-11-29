// An ES module consumer: the package by its name, through the exports map.
import { Schema, DecodeError, type Snapshot } from '@alexify/protoarray';
import { SchemaRegistry } from '@alexify/protoarray/registry';
import { resolve } from '@alexify/protoarray/resolve';
import { parseLines, stringifyLines } from '@alexify/protoarray/stream';
import { toSource } from '@alexify/protoarray/standalone';
import { compatible, baseline } from '@alexify/protoarray/evolve';
import { toBinary, fromBinary } from '@alexify/protoarray/binary';

declare const snapshot: Snapshot;

const User = new Schema('User', snapshot);
const wire: unknown = User.encode({ id: 1 });
const registry = new SchemaRegistry([User]);
const resolved = resolve(User, User);
const lines: Iterable<string> = stringifyLines(User, [{ id: 1 }]);
const source: string = toSource({ User });
const result = compatible(User, User);
const kept = baseline({ User });
const bytes: Uint8Array = toBinary(User, { id: 1 });

export const checks = [
  wire,
  registry,
  resolved,
  lines,
  parseLines(User, lines),
  source,
  result.ok,
  kept,
  fromBinary(User, bytes),
  new DecodeError('x').code,
];
