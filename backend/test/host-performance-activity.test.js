const test = require("node:test");
const assert = require("node:assert/strict");
const performanceRouter = require("../routes/host-performance");
const RoomActivity = require("../models/RoomActivity");

test("monthly host report accepts valid YYYY-MM periods", () => {
  const result = performanceRouter.monthWindow("2026-12");
  assert.equal(result.key, "2026-12");
  assert.equal(result.from.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(result.to.toISOString(), "2027-01-01T00:00:00.000Z");
});

test("monthly host report rejects malformed periods", () => {
  assert.equal(performanceRouter.monthWindow("2026-13"), null);
  assert.equal(performanceRouter.monthWindow("26-12"), null);
  assert.equal(performanceRouter.monthWindow("2026/12"), null);
});

test("room activity requires room, user, socket, identity and timestamps", () => {
  const invalid = new RoomActivity({});
  const error = invalid.validateSync();
  assert.ok(error);
  for (const field of ["roomCode", "userId", "socketId", "uid", "startedAt", "lastHeartbeatAt"]) {
    assert.ok(error.errors[field], "expected required validation for " + field);
  }
});

test("room activity sessions can be host or non-host and remain open until ended", () => {
  const valid = new RoomActivity({
    roomCode: 123456, userId: "507f1f77bcf86cd799439011",
    socketId: "socket-a", uid: 123456, startedAt: new Date(),
    lastHeartbeatAt: new Date(), isHost: true
  });
  assert.equal(valid.validateSync(), undefined);
  assert.equal(valid.endedAt, null);
});
