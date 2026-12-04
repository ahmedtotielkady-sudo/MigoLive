"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { archiveLegacyRooms } = require("../utils/archive-legacy-rooms");

function matchesLegacy(row, filter) {
  return row.systemVersion !== 2 &&
    (row.legacyRoomCode == null) &&
    String(row._id) === String(filter._id);
}

function fakeRoom(rows) {
  return {
    find(filter) {
      return {
        select() { return this; },
        sort() { return this; },
        async lean() {
          return rows.filter(row => row.systemVersion !== 2 && row.legacyRoomCode == null)
            .map(row => ({ _id: row._id, roomCode: row.roomCode }));
        }
      };
    },
    findOne(filter) {
      return {
        select() { return this; },
        sort() { return this; },
        async lean() {
          const found = rows.filter(row => row.roomCode < 0).sort((a, b) => a.roomCode - b.roomCode)[0];
          return found ? { roomCode: found.roomCode } : null;
        }
      };
    },
    async updateOne(filter, update) {
      const row = rows.find(item => matchesLegacy(item, filter));
      if (!row) return { modifiedCount: 0 };
      Object.assign(row, update.$set);
      return { modifiedCount: 1 };
    }
  };
}

test("legacy room archival is idempotent and preserves the original code", async () => {
  const rows = [
    { _id: "legacy-a", roomCode: 200123 },
    { _id: "legacy-b", roomCode: 200124 },
    { _id: "already-archived", roomCode: -8, legacyRoomCode: 200099, systemVersion: 1 },
    { _id: "personal", roomCode: 77, systemVersion: 2, legacyRoomCode: null }
  ];
  const Room = fakeRoom(rows);

  const first = await archiveLegacyRooms(Room);
  assert.deepEqual(first, { archived: 2 });
  assert.equal(rows[0].legacyRoomCode, 200123);
  assert.equal(rows[1].legacyRoomCode, 200124);
  assert.equal(rows[0].status, "closed");
  assert.equal(rows[0].systemVersion, 1);
  assert.notEqual(rows[0].roomCode, 200123);
  assert.equal(rows[2].roomCode, -8);
  assert.equal(rows[2].legacyRoomCode, 200099);
  assert.equal(rows[3].roomCode, 77);

  const snapshot = rows.map(row => ({ ...row }));
  const second = await archiveLegacyRooms(Room);
  assert.deepEqual(second, { archived: 0 });
  assert.deepEqual(rows, snapshot);
});
