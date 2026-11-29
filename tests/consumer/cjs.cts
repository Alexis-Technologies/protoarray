// A CommonJS consumer: the package by its name, through the exports map.
import protoarray = require('@alexify/protoarray');
import binary = require('@alexify/protoarray/binary');
import evolve = require('@alexify/protoarray/evolve');
import registry = require('@alexify/protoarray/registry');
import resolve = require('@alexify/protoarray/resolve');
import standalone = require('@alexify/protoarray/standalone');
import stream = require('@alexify/protoarray/stream');

declare const snapshot: protoarray.Snapshot;

const User = new protoarray.Schema('User', snapshot);

export const checks = [
  User.decode([1]),
  binary.toBinary(User, { id: 1 }),
  evolve.compatible(User, User).ok,
  new registry.SchemaRegistry([User]),
  resolve.resolve(User, User),
  standalone.toSource({ User }),
  stream.stringifyLines(User, [{ id: 1 }]),
];
