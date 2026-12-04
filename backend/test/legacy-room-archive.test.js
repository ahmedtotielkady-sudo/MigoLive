"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { deleteLegacyRooms } = require("../utils/archive-legacy-rooms");

function fakeRoom(rows) {
  return {
    async deleteMany(filter) {
      assert.deepEqual(filter, { roomCode: { $in: [200001, 200002, 200003, 200004] } });
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if ([200001, 200002, 200003, 200004].includes(rows[i].roomCode)) rows.splice(i, 1);
      }
      return { deletedCount: before - rows.length };
    }
  };
}

test("legacy room deletion removes only non-v2 rooms and is idempotent", async () => {
  const rows = [
    { _id: "legacy-a", roomCode: 200001, systemVersion: 1 },
    { _id: "legacy-b", roomCode: 200002 },
    { _id: "legacy-c", roomCode: 200003, systemVersion: 1 },
    { _id: "legacy-d", roomCode: 200004 },
    { _id: "unselected-legacy", roomCode: 200123 },
    { _id: "personal-a", roomCode: 77, systemVersion: 2 },
    { _id: "personal-b", roomCode: 88, systemVersion: 2 }
  ];
  const Room = fakeRoom(rows);

  assert.deepEqual(await deleteLegacyRooms(Room), { deleted: 4 });
  assert.deepEqual(rows.map(row => row._id), ["unselected-legacy", "personal-a", "personal-b"]);
  const snapshot = rows.map(row => ({ ...row }));

  assert.deepEqual(await deleteLegacyRooms(Room), { deleted: 0 });
  assert.deepEqual(rows, snapshot);
});
