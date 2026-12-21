import { test } from "node:test";
import assert from "node:assert/strict";
import { releaseLimit, roomProblem } from "../server/documents/release-copies.js";

const GB = 1024 ** 3, MB = 1024 ** 2;

test("emptying stops when too little disk would be left or the logbook copy is failing", () => {
  // 18 Dec: 1 GB disk, about 0.82 GB database: far below 1 GB free, so it would refuse to start.
  assert.match(roomProblem({ database: 820 * MB, wal: 0, archiveFailing: false }, 1 * GB, 1 * GB) ?? "", /Not enough free disk/);
  // After the raise to 5 GB the same database leaves plenty of room.
  assert.equal(roomProblem({ database: 820 * MB, wal: 100 * MB, archiveFailing: false }, 5 * GB, 1 * GB), undefined);
  // The logbook (WAL) counts too.
  assert.match(roomProblem({ database: 2 * GB, wal: 2.1 * GB, archiveFailing: false }, 5 * GB, 1 * GB) ?? "", /Not enough free disk/);
  // Render cannot copy the logbook away: stop, whatever the sizes say.
  assert.match(roomProblem({ database: 820 * MB, wal: 0, archiveFailing: true }, 5 * GB, 1 * GB) ?? "", /archiv/i);
});

test("a run empties 200 files unless told otherwise, and never more than 500", () => {
  assert.equal(releaseLimit(undefined), 200);
  assert.equal(releaseLimit("50"), 50);
  assert.equal(releaseLimit("500"), 500);
  assert.throws(() => releaseLimit("501"), /at most 500/);
  assert.throws(() => releaseLimit("0"), /positive/);
  assert.throws(() => releaseLimit("all"), /positive/);
});
