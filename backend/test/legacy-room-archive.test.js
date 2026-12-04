"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { deleteLegacyRooms } = require("../utils/archive-legacy-rooms");

function fakeRoom(rows) {
  return {
    async deleteMany(filter) {
      assert.deepEqual(filter, { systemVersion: { $ne: 2 } });
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].systemVersion !== 2) rows.splice(i, 1);
      }
      return { deletedCount: before - rows.length };
    }
  };
}

test("legacy room deletion removes only non-v2 rooms and is idempotent", async () => {
  const rows = [
    { _id: "legacy-with-version-1", roomCode: -8, systemVersion: 1, legacyRoomCode: 200099 },
    { _id: "legacy-without-version", roomCode: 200123 },
    { _id: "personal-a", roomCode: 77, systemVersion: 2 },
    { _id: "personal-b", roomCode: 88, systemVersion: 2 }
  ];
  const Room = fakeRoom(rows);

  assert.deepEqual(await deleteLegacyRooms(Room), { deleted: 2 });
  assert.deepEqual(rows.map(row => row._id), ["personal-a", "personal-b"]);
  const snapshot = rows.map(row => ({ ...row }));

  assert.deepEqual(await deleteLegacyRooms(Room), { deleted: 0 });
  assert.deepEqual(rows, snapshot);
});
